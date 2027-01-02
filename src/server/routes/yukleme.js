'use strict';

// POST /api/upload?filename=fatura.pdf[&uzerine_yaz=1] — panelden PDF ya da
// fiş fotoğrafı (JPG, PNG, WebP), e-Fatura XML'i ya da bunları içeren zip
// yükleme. Tür dosyanın içeriğinden anlaşılır.
// uzerine_yaz=1: panelden elle düzeltilmiş kayıtların da üzerine yazılır;
// verilmezse o belgeler KORUNDU durumuyla döner.
// Gövde: ham dosya (Content-Type: application/pdf ya da image/*).
// Dosya data/uploads/ altına kaydedilir, ardından CLI ingest ile aynı
// hattan geçer: pdftotext → extractor → doğrulama → DB'ye upsert.
// Fotoğraf yapay zekaya okutulur, sonra aynı doğrulamadan geçer.

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { getDb } = require('../../db/db');
const { ingestPdf, ingestXml, ingestFotograf, aggregate, ozetleriTamamla } = require('../../ingest/belgeAktar');
const { xmlMi } = require('../../ingest/gomuluXml');
const { zipMi, zipAc } = require('../../ingest/zipAc');
const { resimTuru } = require('../../ingest/fisOku');
const { UPLOAD_DIR, kaynakPdfYolu, sahipsizPdfiTasi } = require('../kaynakPdf');

const PROJECT_ROOT = path.join(__dirname, '..', '..', '..');

const hamDosya = express.raw({
  type: ['application/pdf', 'application/octet-stream', 'application/zip', 'application/xml', 'text/xml', 'image/*'],
  limit: '100mb',
});

const EN_BUYUK_BELGE = 25 * 1024 * 1024;

/** İçeriğe göre uzantı ve okuyucu; desteklenmeyen dosyada null. */
function dosyaTuru(veri) {
  const resim = resimTuru(veri);
  if (resim) return { uzanti: resim.uzanti, oku: ingestFotograf };
  if (veri.subarray(0, 5).toString('latin1') === '%PDF-') return { uzanti: '.pdf', oku: ingestPdf };
  if (xmlMi(veri)) return { uzanti: '.xml', oku: ingestXml };
  return null;
}

/** Dosyayı data/uploads altına yazıp okur; hiçbir kayıt ona bağlanmadıysa kopyayı siler. */
async function dosyayiAktar(db, hamAd, veri, tur, options) {
  // Dosya adı temizliği: path bileşenlerini at, tehlikeli karakterleri değiştir.
  // path.win32.basename hem '/' hem '\' ayraçlarını işler — POSIX'te de
  // Windows istemciden gelen 'a\..\b.pdf' benzeri adlar güvenle kırpılır.
  const ad = path.win32.basename(hamAd)
    .replace(/[^\w.\- çğıöşüÇĞİÖŞÜ]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .replace(/\.(?:pdf|xml|zip|jpe?g|png|webp)$/i, '')
    .slice(0, 150) || 'belge';

  let hedef = path.join(UPLOAD_DIR, ad + tur.uzanti);
  // Aynı adla ikinci yükleme: üzerine yazma, zaman damgasıyla ayrıştır
  for (let n = 0; fs.existsSync(hedef); n++) hedef = path.join(UPLOAD_DIR, `${ad}-${Date.now()}${n || ''}${tur.uzanti}`);
  fs.writeFileSync(hedef, veri);

  const kaynak_dosya = path.relative(PROJECT_ROOT, hedef);
  let sonuc;
  try {
    sonuc = await tur.oku(db, hedef, kaynak_dosya, options);
  } finally {
    // Hiçbir kayıt bu kopyaya bağlanmadıysa az önce yazılan dosya gereksiz.
    if (!db.prepare('SELECT 1 FROM documents WHERE kaynak_dosya = ?').get(kaynak_dosya)) fs.unlinkSync(hedef);
  }
  return { ...sonuc, dosya: path.basename(hedef) };
}

/** Zip'teki belgeler tek tek aktarılır; birinin okunamaması diğerlerini durdurmaz. */
async function zipiAktar(db, veri, options) {
  const okunacak = [];
  let atlanan = 0;
  for (const d of zipAc(veri)) {
    const tur = d.veri.length <= EN_BUYUK_BELGE ? dosyaTuru(d.veri) : null;
    // Zip'e karışan resimler (logo, mühür) yapay zekaya gönderilmez.
    if (tur && tur.oku !== ingestFotograf && !/\.(?:html?|xslt?)$/i.test(d.ad)) okunacak.push({ ...d, tur });
    else atlanan++;
  }
  if (!okunacak.length) return null;
  const belgeler = [];
  // XML'ler önce: aynı belgenin PDF'i sonra yalnız görüntüsü olarak bağlanır.
  okunacak.sort((a, b) => (b.tur.oku === ingestXml) - (a.tur.oku === ingestXml));
  for (const d of okunacak) {
    let sonuc;
    try { sonuc = await dosyayiAktar(db, d.ad, d.veri, d.tur, options); } catch (err) { sonuc = { durum: 'HATALI', mesaj: err.message, belgeler: [] }; }
    const { belgeler: alt, ...tek } = sonuc;
    belgeler.push(...(alt.length ? alt : [tek]).map((b) => ({ ...b, dosya: d.ad })));
  }
  return { ...aggregate(belgeler), atlanan_dosya: atlanan };
}

router.post('/', hamDosya, async (req, res, next) => {
  try {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return res.status(400).json({ error: 'Dosya boş — PDF\'i Content-Type: application/pdf, fotoğrafı image/jpeg ile gönderin' });
    }
    const zip = zipMi(body);
    const tur = zip ? null : dosyaTuru(body);
    if (!zip && !tur) return res.status(400).json({ error: 'Geçerli bir PDF, XML, zip, JPG, PNG ya da WebP dosyası değil' });
    if (!zip && body.length > EN_BUYUK_BELGE) return res.status(413).json({ error: 'Dosya çok büyük (en çok 25 MB)' });

    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const db = getDb();
    const options = { elleDuzeltileniEz: req.query.uzerine_yaz === '1' };
    ozetleriTamamla(db, kaynakPdfYolu);
    const kaynaklar = () => db.prepare('SELECT DISTINCT kaynak_dosya FROM documents').all().map((d) => d.kaynak_dosya);
    const oncekiler = kaynaklar();

    let sonuc;
    if (zip) {
      try { sonuc = await zipiAktar(db, body, options); } catch (err) { return res.status(400).json({ error: err.message }); }
      if (!sonuc) return res.status(400).json({ error: 'Zip içinde e-Fatura PDF\'i ya da XML\'i yok' });
    } else {
      sonuc = await dosyayiAktar(db, String(req.query.filename || 'belge'), body, tur, options);
    }

    // Aynı fatura yeniden yüklendiyse eski kopyası sahipsiz kalır.
    const kalan = new Set(kaynaklar());
    for (const k of oncekiler) if (!kalan.has(k)) sahipsizPdfiTasi(db, k);

    const basarisiz = (d) => d === 'HATALI' || d === 'TANINMAYAN';
    const hepsiBasarisiz = zip ? sonuc.belgeler.every((b) => basarisiz(b.durum)) : basarisiz(sonuc.durum);
    res.status(hepsiBasarisiz ? 422 : 200).json(sonuc);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
