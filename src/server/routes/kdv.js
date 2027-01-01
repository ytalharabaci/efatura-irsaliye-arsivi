'use strict';

// GET /api/kdv?yil=2026&ay=3 (ya da baslangic=YYYY-MM-DD&bitis=YYYY-MM-DD) — ay ay KDV özeti

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { ayarlariOku, kdvOzeti } = require('../muhasebe');
const { tarihAraligi } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');

/** ?yil=2026[&ay=3] → tarih aralığı; yoksa ?baslangic=&bitis= */
function donem(sorgu) {
  const yil = Number(sorgu.yil);
  if (!Number.isInteger(yil) || yil < 1990 || yil > 2999) return tarihAraligi(sorgu);
  const ay = Number(sorgu.ay);
  if (!Number.isInteger(ay) || ay < 1 || ay > 12) return { baslangic: `${yil}-01-01`, bitis: `${yil}-12-31` };
  const ayMetni = `${yil}-${String(ay).padStart(2, '0')}`;
  return { baslangic: `${ayMetni}-01`, bitis: `${ayMetni}-31` }; // metin karşılaştırması: 31 her ayı kapsar
}

const TUR_ADI = { satis: 'Satış', alis_iade: 'Alıştan iade', alis: 'Alış', satis_iade: 'Satıştan iade' };

router.get('/', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return res.json({ firma_gerekli: true });
  const { sayilmayan, ...ozet } = kdvOzeti(db, ayar, donem(req.query));
  res.json({ ...ozet, sayilmayan_sayisi: sayilmayan.length, sayilmayan: sayilmayan.slice(0, 200) });
});

// GET /api/kdv/disa-aktar.xlsx — ay satırları, toplam ve oran kırılımı
router.get('/disa-aktar.xlsx', (req, res) => {
  const db = getDb();
  const ayar = ayarlariOku(db);
  if (!ayar.firma_vkn.length) return res.status(400).json({ error: 'Önce firmanızın VKN\'sini girin' });
  const o = kdvOzeti(db, ayar, donem(req.query));
  const para = (baslik, deger) => ({ baslik, tip: 'para', genislik: 17, deger });
  const ayAdi = (ay) => `${ay.slice(5)}.${ay.slice(0, 4)}`;
  const satirlar = [
    ...o.aylar.map((a) => ({ ...a, donem: ayAdi(a.ay) })),
    { ...o.toplam, donem: 'TOPLAM' },
    { donem: '' },
    { donem: 'ORANA GÖRE' },
    ...o.oranlar.map((r) => ({
      donem: `${TUR_ADI[r.tur]} ${r.oran == null ? '(oranı belirsiz)' : `%${String(r.oran).replace('.', ',')}`}`,
      [r.tur]: { matrah: r.matrah, kdv: r.kdv },
    })),
    ...(o.sayilmayan.length ? [{ donem: '' }, { donem: `HESABA KATILMAYAN ${o.sayilmayan.length} BELGE` }] : []),
    ...o.sayilmayan.map((s) => ({ donem: `${s.belge_no || `#${s.id}`}: ${s.neden}` })),
  ];
  xlsxGonder(res, 'kdv-ozeti', 'KDV Özeti', [
    { baslik: 'Dönem', genislik: 34, deger: (s) => s.donem },
    para('Satış Matrahı', (s) => s.satis?.matrah), para('Satış KDV', (s) => s.satis?.kdv), para('Satış Tevkifatı', (s) => s.satis?.tevkifat),
    para('Alıştan İade Matrahı', (s) => s.alis_iade?.matrah), para('Alıştan İade KDV', (s) => s.alis_iade?.kdv),
    para('Alış Matrahı', (s) => s.alis?.matrah), para('Alış KDV', (s) => s.alis?.kdv),
    para('Satıştan İade Matrahı', (s) => s.satis_iade?.matrah), para('Satıştan İade KDV', (s) => s.satis_iade?.kdv),
    para('Hesaplanan KDV', (s) => s.hesaplanan), para('İndirilecek KDV', (s) => s.indirilecek),
    para('Fark (Ödenecek +, Devreden -)', (s) => s.fark), para('2 No\'lu KDV (Alış Tevkifatı)', (s) => s.sorumlu),
  ], satirlar);
});

module.exports = router;
