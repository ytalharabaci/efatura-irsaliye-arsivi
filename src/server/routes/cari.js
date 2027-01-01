'use strict';

// Firma bazında borç/alacak, vade ve dönem dökümü. Faturalar arşivden gelir;
// ödeme, tahsilat ve devreden bakiye panelden girilir.

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { ayarlariOku, cariListesi, cariEkstre, HAREKET_YONU } = require('../muhasebe');
const { clampInt, tarihAraligi, listeSirala, metinIcerir } = require('../sorguYardimci');
const { sayiVeyaNull, tamsayiVeyaNull, metinVeyaNull, kumeden, isoTarihVeyaNull, dogrula } = require('../girdiDenetimi');
const { xlsxGonder } = require('../xlsx');

const SIRALAMA = {
  unvan: (s) => s.unvan,
  bakiye: (s) => s.bakiye,
  geciken: (s) => s.geciken,
  vade: (s) => s.en_eski_vade,
  son: (s) => s.son_hareket,
};
const DURUM = {
  borc: (s) => s.bakiye > 0,
  alacak: (s) => s.bakiye < 0,
  geciken: (s) => s.geciken > 0,
  acik: (s) => s.bakiye !== 0,
};
const HAREKET_ADI = {
  ALIS: 'Alış faturası', SATIS: 'Satış faturası', ALIS_IADE: 'Alıştan iade', SATIS_IADE: 'Satıştan iade',
  ODEME: 'Ödeme', TAHSILAT: 'Tahsilat', DEVIR_BORC: 'Devreden borç', DEVIR_ALACAK: 'Devreden alacak',
};

function listele(db, ayar, sorgu) {
  const { satirlar, toplam, sayilmayan } = cariListesi(db, ayar);
  const q = String(sorgu.q || '').trim();
  let l = q ? satirlar.filter((s) => metinIcerir(s.unvan, q) || String(s.vkn_tckn || '').includes(q)) : satirlar;
  if (Object.hasOwn(DURUM, String(sorgu.durum))) l = l.filter(DURUM[sorgu.durum]);
  // Varsayılan: vadesi en çok geçen, sonra en büyük borç önce
  l = [...l].sort((a, b) => b.geciken - a.geciken || Math.abs(b.bakiye) - Math.abs(a.bakiye) || a.id - b.id);
  return { satirlar: listeSirala(l, SIRALAMA, sorgu), toplam, sayilmayan };
}

const firmaYok = (res) => res.status(400).json({ error: 'Önce firmanızın VKN\'sini girin' });

function tarafBul(db, req, res) {
  const id = Number(req.params.id);
  const t = Number.isInteger(id) && id > 0 && db.prepare('SELECT id, unvan, vkn_tckn, vade_gunu FROM taraflar WHERE id = ?').get(id);
  if (!t) { res.status(404).json({ error: 'Firma bulunamadı' }); return null; }
  return t;
}

// GET /api/cari?q=&durum=acik|borc|alacak|geciken&sirala=&yon=&limit=&offset=
router.get('/', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return res.json({ firma_gerekli: true });
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  const { satirlar, toplam, sayilmayan } = listele(db, ayar, req.query);
  res.json({
    total: satirlar.length, limit, offset, toplam, data: satirlar.slice(offset, offset + limit),
    cari_baslangic: ayar.cari_baslangic, varsayilan_vade: ayar.varsayilan_vade,
    sayilmayan_sayisi: sayilmayan.length, sayilmayan: sayilmayan.slice(0, 200),
  });
});

router.get('/disa-aktar.xlsx', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return firmaYok(res);
  xlsxGonder(res, 'cari', 'Cari', [
    { baslik: 'Firma', genislik: 50, deger: (s) => s.unvan },
    { baslik: 'VKN/TCKN', genislik: 14, deger: (s) => s.vkn_tckn },
    { baslik: 'Borcumuz', tip: 'para', genislik: 16, deger: (s) => (s.bakiye > 0 ? s.bakiye : null) },
    { baslik: 'Alacağımız', tip: 'para', genislik: 16, deger: (s) => (s.bakiye < 0 ? -s.bakiye : null) },
    { baslik: 'Vadesi Geçen', tip: 'para', genislik: 16, deger: (s) => s.geciken },
    { baslik: 'En Eski Açık Vade', tip: 'tarih', genislik: 18, deger: (s) => s.en_eski_vade },
    { baslik: 'Son Hareket', tip: 'tarih', deger: (s) => s.son_hareket },
    { baslik: 'Sayılmayan Belge', tip: 'sayi', genislik: 17, deger: (s) => s.sayilmayan || null },
  ], listele(db, ayar, req.query).satirlar);
});

// GET /api/cari/:id?baslangic=&bitis= — firmanın dönem dökümü
router.get('/:id', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return firmaYok(res);
  const taraf = tarafBul(db, req, res);
  if (!taraf) return;
  res.json({ taraf, varsayilan_vade: ayar.varsayilan_vade, cari_baslangic: ayar.cari_baslangic, ...cariEkstre(db, ayar, taraf.id, tarihAraligi(req.query)) });
});

router.get('/:id/disa-aktar.xlsx', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return firmaYok(res);
  const taraf = tarafBul(db, req, res);
  if (!taraf) return;
  const e = cariEkstre(db, ayar, taraf.id, tarihAraligi(req.query));
  xlsxGonder(res, `dokum-${taraf.vkn_tckn || taraf.id}`, 'Dönem Dökümü', [
    { baslik: 'Firma', genislik: 40, deger: () => taraf.unvan },
    { baslik: 'Tarih', tip: 'tarih', genislik: 12, deger: (h) => h.tarih },
    { baslik: 'İşlem', genislik: 18, deger: (h) => HAREKET_ADI[h.tur] || h.tur },
    { baslik: 'Belge No', genislik: 20, deger: (h) => h.belge_no },
    { baslik: 'Açıklama', genislik: 30, deger: (h) => h.aciklama },
    { baslik: 'Vade', tip: 'tarih', genislik: 12, deger: (h) => (h.belge_id ? h.vade : null) },
    { baslik: 'KDV Matrahı', tip: 'para', deger: (h) => h.matrah },
    { baslik: 'KDV', tip: 'para', deger: (h) => h.kdv },
    { baslik: 'Borç', tip: 'para', deger: (h) => h.borc },
    { baslik: 'Alacak', tip: 'para', deger: (h) => h.alacak },
    { baslik: 'Bakiye (Borcumuz +)', tip: 'para', genislik: 20, deger: (h) => h.bakiye },
  ], [{ tur: 'Önceki dönemden devir', bakiye: e.devir }, ...e.hareketler, { tur: 'TOPLAM', borc: e.toplam.borc, alacak: e.toplam.alacak, bakiye: e.bakiye }]);
});

const ODEME_SEMASI = {
  yon: kumeden(Object.keys(HAREKET_YONU)),
  tarih: isoTarihVeyaNull,
  tutar: sayiVeyaNull,
  aciklama: metinVeyaNull(500),
};

// POST /api/cari/:id/odemeler — { yon, tarih, tutar, aciklama }
router.post('/:id/odemeler', (req, res) => {
  const db = getDb();
  const taraf = tarafBul(db, req, res);
  if (!taraf) return;
  const { fields, errors } = dogrula(req.body, ODEME_SEMASI);
  if (!errors.length) {
    if (!fields.yon) errors.push('yon: boş olamaz');
    if (!fields.tarih) errors.push('tarih: boş olamaz');
    if (!(fields.tutar > 0)) errors.push('tutar: sıfırdan büyük olmalı');
  }
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  const r = db.prepare('INSERT INTO odemeler (taraf_id, yon, tarih, tutar, aciklama) VALUES (?, ?, ?, ?, ?)')
    .run(taraf.id, fields.yon, fields.tarih, Math.round(fields.tutar * 100) / 100, fields.aciklama ?? null);
  res.status(201).json(db.prepare('SELECT * FROM odemeler WHERE id = ?').get(Number(r.lastInsertRowid)));
});

router.delete('/odemeler/:id', (req, res) => {
  const r = getDb().prepare('DELETE FROM odemeler WHERE id = ?').run(Number(req.params.id) || 0);
  if (!r.changes) return res.status(404).json({ error: 'Kayıt bulunamadı' });
  res.json({ ok: true });
});

// PUT /api/cari/:id/vade — { vade_gunu } (boş: ayarlardaki varsayılan)
router.put('/:id/vade', (req, res) => {
  const db = getDb();
  const taraf = tarafBul(db, req, res);
  if (!taraf) return;
  const r = tamsayiVeyaNull(req.body?.vade_gunu ?? null);
  if (!r.ok || (r.val !== null && (r.val < 0 || r.val > 365))) {
    return res.status(400).json({ error: 'Doğrulama hatası', detaylar: ['vade_gunu: 0 ile 365 arasında tamsayı olmalı'] });
  }
  db.prepare('UPDATE taraflar SET vade_gunu = ? WHERE id = ?').run(r.val, taraf.id);
  res.json({ ...taraf, vade_gunu: r.val });
});

module.exports = router;
