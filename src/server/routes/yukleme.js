'use strict';

// POST /api/upload?filename=fatura.pdf[&uzerine_yaz=1] — panelden PDF ya da
// fiş fotoğrafı (JPG, PNG, WebP) yükleme. Tür dosyanın içeriğinden anlaşılır.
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
const { ingestPdf, ingestFotograf } = require('../../ingest/belgeAktar');
const { resimTuru } = require('../../ingest/fisOku');
const { UPLOAD_DIR, sahipsizPdfiTasi } = require('../kaynakPdf');

const PROJECT_ROOT = path.join(__dirname, '..', '..', '..');

const hamDosya = express.raw({
  type: ['application/pdf', 'application/octet-stream', 'image/*'],
  limit: '25mb',
});

router.post('/', hamDosya, async (req, res, next) => {
  try {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return res.status(400).json({ error: 'Dosya boş — PDF\'i Content-Type: application/pdf, fotoğrafı image/jpeg ile gönderin' });
    }
    // Magic byte kontrolü: PDF dosyaları "%PDF-" ile başlar
    const resim = resimTuru(body);
    if (!resim && body.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return res.status(400).json({ error: 'Geçerli bir PDF, JPG, PNG ya da WebP dosyası değil' });
    }
    const uzanti = resim ? resim.uzanti : '.pdf';

    // Dosya adı temizliği: path bileşenlerini at, tehlikeli karakterleri değiştir.
    // path.win32.basename hem '/' hem '\' ayraçlarını işler — POSIX'te de
    // Windows istemciden gelen 'a\..\b.pdf' benzeri adlar güvenle kırpılır.
    const ham = String(req.query.filename || 'belge.pdf');
    let ad = path.win32.basename(ham)
      .replace(/[^\w.\- çğıöşüÇĞİÖŞÜ]/g, '_')
      .replace(/^\.+/, '')
      .trim();
    ad = `${ad.replace(/\.(?:pdf|jpe?g|png|webp)$/i, '') || 'belge'}${uzanti}`;

    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    let hedef = path.join(UPLOAD_DIR, ad);
    if (fs.existsSync(hedef)) {
      // Aynı adla ikinci yükleme: üzerine yazma, zaman damgasıyla ayrıştır
      hedef = path.join(UPLOAD_DIR, `${ad.slice(0, -uzanti.length)}-${Date.now()}${uzanti}`);
    }
    fs.writeFileSync(hedef, body);

    const kaynak_dosya = path.relative(PROJECT_ROOT, hedef);
    const db = getDb();
    const kaynaklar = () => db.prepare('SELECT DISTINCT kaynak_dosya FROM documents').all().map((d) => d.kaynak_dosya);
    const oncekiler = kaynaklar();
    const sonuc = await (resim ? ingestFotograf : ingestPdf)(db, hedef, kaynak_dosya, {
      elleDuzeltileniEz: req.query.uzerine_yaz === '1',
    });
    // Hiçbir kayıt bu kopyaya bağlanmadıysa az önce yazılan dosya artık gereksiz.
    if (sonuc.durum === 'KORUNDU' && sonuc.belgeler.every((b) => b.durum === 'KORUNDU')) fs.unlinkSync(hedef);

    // Aynı fatura yeniden yüklendiyse eski kopyanın PDF'i sahipsiz kalır.
    const kalan = new Set(kaynaklar());
    for (const k of oncekiler) if (!kalan.has(k)) sahipsizPdfiTasi(db, k);

    res.status(['HATALI', 'TANINMAYAN'].includes(sonuc.durum) ? 422 : 200).json({
      dosya: path.basename(hedef),
      ...sonuc,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
