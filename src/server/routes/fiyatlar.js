'use strict';

// GET /api/fiyatlar?q=&esik=5&degisen=1&sirala=&yon=&limit=&offset=
// Ürün bazında alış fiyatı takibi. Yalnız BAŞARILI faturalar kullanılır:
// yanlış okunmuş bir fiyat "zam" gibi görünmesin.

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { clampInt, karOrani, listeSirala, metinIcerir } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');
const { fiyatOzeti } = require('../../ingest/fiyatTakibi');
const { ayarlariOku, firmaSql, iadeMi, dovizMi } = require('../muhasebe');

const SIRALAMA = {
  urun: (o) => o.aciklama,
  satici: (o) => o.son.satici,
  alis: (o) => o.alis_sayisi,
  onceki: (o) => o.onceki && o.onceki.fiyat,
  son: (o) => o.son.fiyat,
  degisim: (o) => o.degisim_yuzde,
  en_dusuk: (o) => o.en_dusuk.fiyat,
};

/** Süzme ve sıralama; liste ve Excel aynı sonucu kullanır. */
function fiyatlariGetir(req) {
  const esik = clampInt(req.query.esik, { def: 5, min: 0, max: 1000 });

  const db = getDb();
  // Kendi kestiğiniz satış faturaları alış fiyatı değildir.
  const { firma_vkn } = ayarlariOku(db);
  const satici = firmaSql('s.vkn_tckn', firma_vkn);
  const kalemler = db.prepare(`
    SELECT i.id, i.aciklama, i.miktar, i.birim, i.net_satir_tutari, i.mal_hizmet_tutari, i.kdv_orani,
           d.id as document_id, d.belge_no, d.duzenleme_tarihi, d.fatura_tipi, d.para_birimi, d.doviz_kuru, s.unvan as satici_unvan
    FROM items i
    JOIN documents d ON d.id = i.document_id
    LEFT JOIN taraflar s ON s.id = d.satici_id
    WHERE d.belge_tipi = 'FATURA' AND d.parse_durumu = 'BASARILI' AND d.iptal = 0
      AND COALESCE(d.parse_notu, '') NOT LIKE '%Proforma%' AND NOT ${satici.sql}
  `).all(...satici.params)
    // İade alış değildir; kuru bilinmeyen döviz TL fiyatla karşılaştırılamaz.
    .filter((k) => !iadeMi(k.fatura_tipi) && (!dovizMi(k.para_birimi) || k.doviz_kuru > 0))
    .map((k) => ({ ...k, kur: dovizMi(k.para_birimi) ? k.doviz_kuru : 1 }));
  const eslesme = new Map(db.prepare(`
    SELECT e.anahtar, e.urun_id, e.katsayi, u.ad, u.birim FROM urun_eslesme e JOIN urunler u ON u.id = e.urun_id
  `).all().map((e) => [e.anahtar, e]));

  let ozet = fiyatOzeti(kalemler, { esik, eslesme });
  // Arama gruplamadan sonra: satıcıyla arayınca da ürünün bütün alışları görünür.
  const q = String(req.query.q || '').trim();
  if (q) {
    ozet = ozet.filter((o) => metinIcerir(o.aciklama, q) || o.uyeler.some((u) => metinIcerir(u.aciklama, q)) || o.gecmis.some((g) => metinIcerir(g.satici, q)));
  }
  const uyari_sayisi = ozet.filter((o) => o.uyari).length;
  if (req.query.degisen === '1') ozet = ozet.filter((o) => o.uyari);
  return { esik, uyari_sayisi, ozet: listeSirala(ozet, SIRALAMA, req.query) };
}

router.get('/', (req, res) => {
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  const { esik, uyari_sayisi, ozet } = fiyatlariGetir(req);
  res.json({ total: ozet.length, uyari_sayisi, limit, offset, esik, data: ozet.slice(offset, offset + limit) });
});

// GET /api/fiyatlar/disa-aktar.xlsx — aynı süzgeçle tüm ürünler; kar: kâr oranı (%)
router.get('/disa-aktar.xlsx', (req, res) => {
  const kar = karOrani(req.query.kar);
  xlsxGonder(res, 'fiyatlar', 'Fiyat Takibi', [
    { baslik: 'Ürün', genislik: 50, deger: (o) => o.aciklama },
    { baslik: 'Birim', genislik: 10, deger: (o) => o.birim },
    { baslik: 'Son Satıcı', genislik: 45, deger: (o) => o.son.satici },
    { baslik: 'Alış Sayısı', tip: 'sayi', genislik: 12, deger: (o) => o.alis_sayisi },
    { baslik: 'Önceki Fiyat', tip: 'para', deger: (o) => o.onceki && o.onceki.fiyat },
    { baslik: 'Önceki Tarih', tip: 'tarih', deger: (o) => o.onceki && o.onceki.tarih },
    { baslik: 'Son Fiyat', tip: 'para', deger: (o) => o.son.fiyat },
    { baslik: 'Son Tarih', tip: 'tarih', deger: (o) => o.son.tarih },
    { baslik: 'Değişim %', tip: 'para', deger: (o) => o.degisim_yuzde },
    { baslik: 'En Düşük Fiyat', tip: 'para', genislik: 16, deger: (o) => o.en_dusuk.fiyat },
    { baslik: 'En Düşük Satıcı', genislik: 45, deger: (o) => o.en_dusuk.satici },
    { baslik: 'KDV %', tip: 'sayi', genislik: 8, deger: (o) => o.kdv_orani },
    { baslik: `Satış Fiyatı (KDV Dahil, %${String(kar).replace('.', ',')} kâr)`, tip: 'para', genislik: 34, deger: (o) => o.son.fiyat * (1 + kar / 100) * (1 + (o.kdv_orani || 0) / 100) },
  ], fiyatlariGetir(req).ozet);
});

module.exports = router;
