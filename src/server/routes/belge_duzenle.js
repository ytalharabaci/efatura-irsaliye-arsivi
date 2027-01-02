'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { validateDocument } = require('../../ingest/dogrula');
const { kalemGuncelle } = require('../../ingest/tutarHesap');
const { findOrCreateTaraf } = require('../../ingest/belgeAktar');
const { paraKodu } = require('../../ingest/ekAlanlar');
const { sahipsizPdfiTasi } = require('../kaynakPdf');
const {
  sayiVeyaNull, tamsayiVeyaNull, metinVeyaNull, kumeden, isoTarihVeyaNull, TARAF_SEMASI, dogrula,
} = require('../girdiDenetimi');

// PATCH ile değiştirilebilecek belge alanları (whitelist).
// satici_id/alici_id, kaynak_dosya ve olusturma_tarihi bilinçli olarak dışarıda:
// taraf düzeltmesi /api/taraflar üzerinden yapılır, kaynak dosya ingest'in işidir.
const BELGE_SEMASI = {
  belge_tipi: kumeden(['FATURA', 'IRSALIYE', 'FIS', 'SLIP']),
  belge_no: metinVeyaNull(100),
  ettn: metinVeyaNull(50),
  duzenleme_tarihi: isoTarihVeyaNull,
  duzenleme_zamani: metinVeyaNull(20),
  senaryo: metinVeyaNull(50),
  fatura_tipi: metinVeyaNull(50),
  mal_hizmet_toplam_tutari: sayiVeyaNull,
  toplam_iskonto: sayiVeyaNull,
  kdv_matrahi: sayiVeyaNull,
  hesaplanan_kdv_toplam: sayiVeyaNull,
  vergiler_dahil_toplam_tutar: sayiVeyaNull,
  odenecek_tutar: sayiVeyaNull,
  para_birimi: (v) => {
    const r = metinVeyaNull(10)(v);
    if (!r.ok || r.val === null) return r;
    const kod = paraKodu(r.val);
    return kod ? { ok: true, val: kod } : { ok: false, mesaj: 'TRY, USD, EUR gibi üç harfli kod olmalı' };
  },
  doviz_kuru: (v) => {
    const r = sayiVeyaNull(v);
    return r.ok && r.val !== null && r.val <= 0 ? { ok: false, mesaj: 'sıfırdan büyük olmalı' } : r;
  },
  diger_vergiler: sayiVeyaNull,
  tevkifat_tutari: sayiVeyaNull,
  stopaj_tutari: sayiVeyaNull,
  vade_tarihi: isoTarihVeyaNull,
  irsaliye_nolari: metinVeyaNull(2000),
  notlar: metinVeyaNull(4000),
  parse_durumu: kumeden(['BASARILI', 'SUPHELI', 'HATALI']),
  parse_notu: metinVeyaNull(4000),
};

const KALEM_SEMASI = {
  sira_no: tamsayiVeyaNull,
  aciklama: metinVeyaNull(2000),
  miktar: sayiVeyaNull,
  birim: metinVeyaNull(30),
  birim_fiyat: sayiVeyaNull,
  iskonto_orani: sayiVeyaNull,
  iskonto_tutari: sayiVeyaNull,
  net_satir_tutari: sayiVeyaNull,
  kdv_orani: sayiVeyaNull,
  kdv_tutari: sayiVeyaNull,
  mal_hizmet_tutari: sayiVeyaNull,
};

/** Belgeyi elle düzeltilmiş sayar: yeniden yükleme bu kaydı onaysız ezemez. */
function elleDuzeltildi(db, belgeId) {
  db.prepare('UPDATE documents SET elle_duzeltildi = 1 WHERE id = ?').run(belgeId);
}

function belgeIdAl(req, res) {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id) || id < 1) {
    res.status(400).json({ error: 'Geçersiz id' });
    return null;
  }
  return id;
}

// PATCH /api/documents/:id — belge başlığını kısmi güncelle
router.patch('/:id', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const mevcut = db.prepare('SELECT id FROM documents WHERE id = ?').get(id);
  if (!mevcut) return res.status(404).json({ error: 'Belge bulunamadı' });

  const { fields, errors } = dogrula(req.body, BELGE_SEMASI);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  if (!Object.keys(fields).length) return res.status(400).json({ error: 'Güncellenecek alan yok' });

  // parse_durumu HATALI/BASARILI olamaz kısıtı yok; ama belge_tipi NOT NULL
  if ('belge_tipi' in fields && fields.belge_tipi === null) {
    return res.status(400).json({ error: 'belge_tipi boş olamaz' });
  }
  if ('parse_durumu' in fields && fields.parse_durumu === null) {
    return res.status(400).json({ error: 'parse_durumu boş olamaz' });
  }

  const sets = Object.keys(fields).map((k) => `${k} = :${k}`).join(', ');
  try {
    db.prepare(`UPDATE documents SET ${sets}, elle_duzeltildi = 1 WHERE id = :__id`).run({ ...fields, __id: id });
  } catch (err) {
    if (/UNIQUE.*ettn/i.test(err.message)) {
      return res.status(409).json({ error: 'Bu ETTN başka bir belgede zaten kayıtlı' });
    }
    throw err;
  }
  res.json({ ok: true, guncellenen_alanlar: Object.keys(fields) });
});

// PUT /api/documents/:id/iptal — { iptal: true|false }. İptal edilen belge
// arşivde kalır, hesaplara girmez; aynı dosya yeniden gelse de işaret durur.
router.put('/:id/iptal', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  if (typeof req.body?.iptal !== 'boolean') return res.status(400).json({ error: 'iptal true ya da false olmalı' });
  const r = getDb().prepare('UPDATE documents SET iptal = ? WHERE id = ?').run(req.body.iptal ? 1 : 0, id);
  if (!r.changes) return res.status(404).json({ error: 'Belge bulunamadı' });
  res.json({ ok: true, iptal: req.body.iptal });
});

// DELETE /api/documents/:id — belgeyi ve kalemlerini (CASCADE) siler; yüklenmiş
// PDF'i başka belge kullanmıyorsa silinenler klasörüne taşır.
router.delete('/:id', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const belge = db.prepare('SELECT kaynak_dosya FROM documents WHERE id = ?').get(id);
  if (!belge) return res.status(404).json({ error: 'Belge bulunamadı' });
  db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  res.json({ ok: true, pdf_tasindi: sahipsizPdfiTasi(db, belge.kaynak_dosya) });
});

// POST /api/documents/:id/items — belgeye yeni kalem ekle
router.post('/:id/items', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const mevcut = db.prepare('SELECT id FROM documents WHERE id = ?').get(id);
  if (!mevcut) return res.status(404).json({ error: 'Belge bulunamadı' });

  const { fields: girilen, errors } = dogrula(req.body, KALEM_SEMASI);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  const fields = kalemGuncelle({}, girilen);

  if (fields.sira_no == null) {
    const maxRow = db.prepare('SELECT MAX(sira_no) as maxNo FROM items WHERE document_id = ?').get(id);
    fields.sira_no = (maxRow.maxNo || 0) + 1;
  }

  const result = db.prepare(`
    INSERT INTO items (document_id, sira_no, aciklama, miktar, birim, birim_fiyat,
                       iskonto_orani, iskonto_tutari, net_satir_tutari,
                       kdv_orani, kdv_tutari, mal_hizmet_tutari)
    VALUES (:document_id, :sira_no, :aciklama, :miktar, :birim, :birim_fiyat,
            :iskonto_orani, :iskonto_tutari, :net_satir_tutari,
            :kdv_orani, :kdv_tutari, :mal_hizmet_tutari)
  `).run({
    document_id: id,
    sira_no: fields.sira_no ?? null,
    aciklama: fields.aciklama ?? null,
    miktar: fields.miktar ?? null,
    birim: fields.birim ?? null,
    birim_fiyat: fields.birim_fiyat ?? null,
    iskonto_orani: fields.iskonto_orani ?? null,
    iskonto_tutari: fields.iskonto_tutari ?? null,
    net_satir_tutari: fields.net_satir_tutari ?? null,
    kdv_orani: fields.kdv_orani ?? null,
    kdv_tutari: fields.kdv_tutari ?? null,
    mal_hizmet_tutari: fields.mal_hizmet_tutari ?? null,
  });

  elleDuzeltildi(db, id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(result.lastInsertRowid));
  res.status(201).json(item);
});

// POST /api/documents/:id/taraf — satıcısı/alıcısı okunamamış belgeye taraf bağlar
// (VKN/TCKN kayıtlıysa mevcut taraf kullanılır). Gövde: { rol, unvan, vkn_tckn, … }
router.post('/:id/taraf', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  const { rol, ...govde } = req.body || {};
  const kolon = { satici: 'satici_id', alici: 'alici_id' }[rol];
  if (!kolon) return res.status(400).json({ error: "rol 'satici' veya 'alici' olmalı" });
  const db = getDb();
  if (!db.prepare('SELECT id FROM documents WHERE id = ?').get(id)) return res.status(404).json({ error: 'Belge bulunamadı' });

  const { fields, errors } = dogrula(govde, TARAF_SEMASI);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  if (!fields.unvan) return res.status(400).json({ error: 'unvan boş olamaz' });

  const tarafId = findOrCreateTaraf(db, fields, { elle: true });
  db.prepare(`UPDATE documents SET ${kolon} = ?, elle_duzeltildi = 1 WHERE id = ?`).run(tarafId, id);
  res.status(201).json(db.prepare('SELECT * FROM taraflar WHERE id = ?').get(tarafId));
});

// Parse notunda veri kaynağını anlatan parçalar (panel rozetleri bunlardan
// üretilir); yeniden doğrulamada korunur.
const KAYNAK_NOTU_RE = /^(?:📄|🤖)|\bQR\b|karekod|^Para birimi|^Proforma|^Belge (?:serbest|müstahsil)/;

// POST /api/documents/:id/revalidate — kalem toplamlarını header ile yeniden
// karşılaştırıp parse_durumu/parse_notu alanlarını günceller. Panelden yapılan
// düzeltmelerden sonra "bu belge artık tutarlı mı?" sorusunun cevabı.
router.post('/:id/revalidate', (req, res) => {
  const id = belgeIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const doc = db.prepare(`
    SELECT d.belge_tipi, d.belge_no, d.ettn, d.duzenleme_tarihi, d.parse_notu,
           d.mal_hizmet_toplam_tutari, d.toplam_iskonto, d.kdv_matrahi, d.hesaplanan_kdv_toplam,
           d.vergiler_dahil_toplam_tutar, d.odenecek_tutar,
           d.para_birimi, d.diger_vergiler, d.tevkifat_tutari, d.stopaj_tutari,
           s.unvan as satici_unvan, s.vkn_tckn as satici_vkn_tckn,
           a.unvan as alici_unvan, a.vkn_tckn as alici_vkn_tckn
    FROM documents d
    LEFT JOIN taraflar s ON s.id = d.satici_id
    LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE d.id = ?
  `).get(id);
  if (!doc) return res.status(404).json({ error: 'Belge bulunamadı' });

  const items = db.prepare('SELECT * FROM items WHERE document_id = ? ORDER BY sira_no, id').all(id);

  if (doc.belge_tipi !== 'SLIP' && doc.mal_hizmet_toplam_tutari == null && items.length === 0) {
    return res.status(400).json({ error: 'Doğrulanacak veri yok: belgede toplam tutar ve kalem bulunmuyor' });
  }

  const { parse_notu: eskiNot, ...header } = doc;
  const validation = validateDocument(header, items);
  const not = [
    ...String(eskiNot || '').split('; ').filter((n) => KAYNAK_NOTU_RE.test(n)
      && !(/^Para birimi/.test(n) && (doc.para_birimi || 'TRY') === 'TRY')),
    ...validation.notlar,
    ...validation.uyarilar.filter((u) => !/kontrol basamağı|Eksik alan/.test(u)).map((u) => `Uyarı: ${u}`),
  ].join('; ');
  db.prepare('UPDATE documents SET parse_durumu = ?, parse_notu = ? WHERE id = ?').run(validation.durum, not || null, id);

  res.json({
    ok: true,
    parse_durumu: validation.durum,
    notlar: validation.notlar,
    uyarilar: validation.uyarilar,
    skor: validation.skor,
  });
});

module.exports = router;
module.exports.KALEM_SEMASI = KALEM_SEMASI;
module.exports.elleDuzeltildi = elleDuzeltildi;
