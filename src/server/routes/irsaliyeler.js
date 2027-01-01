'use strict';

// İrsaliye–fatura takibi: hangi irsaliyenin faturası henüz gelmedi?

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { ayarlariOku, irsaliyeDurumlari } = require('../muhasebe');
const { clampInt, listeSirala, metinIcerir } = require('../sorguYardimci');
const { metinVeyaNull } = require('../girdiDenetimi');
const { xlsxGonder } = require('../xlsx');

const SIRALAMA = {
  belge_no: (i) => i.belge_no,
  tarih: (i) => i.tarih,
  satici: (i) => i.satici,
  alici: (i) => i.alici,
  gun: (i) => i.gecen_gun,
};
const DURUM = {
  bekleyen: (i) => i.durum === 'BEKLIYOR' || i.durum === 'OLASI',
  olasi: (i) => i.durum === 'OLASI',
  faturali: (i) => i.durum === 'FATURALI',
  takip_disi: (i) => i.durum === 'TAKIP_DISI',
};
const DURUM_ADI = { BEKLIYOR: 'Faturası yok', OLASI: 'Olası eşleşme', FATURALI: 'Faturalandı', TAKIP_DISI: 'Takip dışı' };

function listele(sorgu) {
  const db = getDb();
  const tum = irsaliyeDurumlari(db, ayarlariOku(db));
  const sayilar = { bekleyen: 0, geciken: 0, toplam: tum.length };
  for (const i of tum) { if (DURUM.bekleyen(i)) sayilar.bekleyen++; if (i.gecikti) sayilar.geciken++; }
  const q = String(sorgu.q || '').trim();
  let l = sorgu.durum === 'tumu' ? tum : tum.filter(DURUM[Object.hasOwn(DURUM, String(sorgu.durum)) ? sorgu.durum : 'bekleyen']);
  const yon = String(sorgu.taraf || '').toUpperCase();
  if (yon === 'GELEN' || yon === 'GIDEN') l = l.filter((i) => i.yon === yon);
  if (q) l = l.filter((i) => [i.belge_no, i.satici, i.alici, i.fatura_no].some((x) => metinIcerir(x, q)));
  return { sayilar, satirlar: listeSirala(l, SIRALAMA, sorgu) };
}

// GET /api/irsaliyeler?durum=bekleyen (varsayılan)|olasi|faturali|takip_disi|tumu&taraf=gelen|giden&q=&sirala=&yon=&limit=&offset=
router.get('/', (req, res) => {
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  const { sayilar, satirlar } = listele(req.query);
  res.json({ total: satirlar.length, limit, offset, sayilar, data: satirlar.slice(offset, offset + limit) });
});

router.get('/disa-aktar.xlsx', (req, res) => {
  xlsxGonder(res, 'irsaliyeler', 'İrsaliyeler', [
    { baslik: 'İrsaliye No', genislik: 20, deger: (i) => i.belge_no },
    { baslik: 'Tarih', tip: 'tarih', genislik: 12, deger: (i) => i.tarih },
    { baslik: 'Satıcı', genislik: 45, deger: (i) => i.satici },
    { baslik: 'Alıcı', genislik: 45, deger: (i) => i.alici },
    { baslik: 'Durum', genislik: 16, deger: (i) => DURUM_ADI[i.durum] },
    { baslik: 'Geçen Gün', tip: 'sayi', genislik: 11, deger: (i) => i.gecen_gun },
    { baslik: 'Fatura No', genislik: 20, deger: (i) => i.fatura_no },
    { baslik: 'Fatura Tarihi', tip: 'tarih', deger: (i) => i.fatura_tarihi },
  ], listele(req.query).satirlar);
});

// PUT /api/irsaliyeler/:id/fatura — { fatura_no }: elle bağlar; '-' takip dışı; boş: otomatik eşleşmeye döner
router.put('/:id/fatura', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id) || 0;
  if (!db.prepare("SELECT id FROM documents WHERE id = ? AND belge_tipi = 'IRSALIYE'").get(id)) {
    return res.status(404).json({ error: 'İrsaliye bulunamadı' });
  }
  const r = metinVeyaNull(100)(req.body?.fatura_no ?? null);
  if (!r.ok) return res.status(400).json({ error: `Fatura no ${r.mesaj}` });
  db.prepare('UPDATE documents SET fatura_no = ? WHERE id = ?').run(r.val, id);
  res.json(irsaliyeDurumlari(db, ayarlariOku(db), id)[0]);
});

module.exports = router;
