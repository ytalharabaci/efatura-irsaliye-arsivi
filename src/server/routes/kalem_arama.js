'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { clampInt, likeContains, siralamaSql, karOrani } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');
const { ayarlariOku, firmaSql, iadeMi } = require('../muhasebe');

const TUR_SIRASI = ['ALIS', 'ALIS_IADE', 'SATIS', 'SATIS_IADE', 'FATURA', 'IADE', 'FIS', 'IRSALIYE', 'IPTAL'];

const SIRALAMA = {
  belge_no: 'd.belge_no',
  tarih: 'd.duzenleme_tarihi',
  satici: 'tr_sirala(s.unvan)',
  aciklama: 'tr_sirala(i.aciklama)',
  miktar: 'i.miktar',
  birim_fiyat: 'i.birim_fiyat',
  tutar: 'COALESCE(i.net_satir_tutari, i.mal_hizmet_tutari)',
};

const aramaGecerli = (q) => typeof q === 'string' && q.trim().length >= 2;

/** Arama ve sıralama; liste ve Excel aynı sorguyu kullanır. limit -1: tümü. */
function kalemleriGetir({ limit = -1, offset = 0, ...sorgu }) {
  const db = getDb();
  const { q } = sorgu;

  // tr_lower: Türkçe harf duyarsız arama ("güvenlik" → "GÜVENLİK" bulunur).
  // İkinci koşul boşluk duyarsız: iki taraftan da boşluklar atılarak
  // karşılaştırılır — PDF kerning artefaktıyla bölünmüş eski kayıtlar
  // ("HO RTUM") ve bitişik yazımlar da bulunur.
  const pattern = likeContains(q);
  const patternNoSpace = likeContains(String(q).replace(/\s+/g, ''));
  const whereSql = `(tr_lower(i.aciklama) LIKE tr_lower(?) ESCAPE '\\'
    OR REPLACE(tr_lower(i.aciklama), ' ', '') LIKE tr_lower(?) ESCAPE '\\')`;
  const whereParams = [pattern, patternNoSpace];

  // Alış, satış, iade ve döviz ayrı toplanır; irsaliye satış belgesi
  // olmadığından tutarı toplama girmez (aynı mal faturada yeniden sayılır).
  const { firma_vkn } = ayarlariOku(db);
  const satici = firmaSql('s.vkn_tckn', firma_vkn);
  const alici = firmaSql('a.vkn_tckn', firma_vkn);
  const gruplar = db.prepare(`
    SELECT d.iptal, d.belge_tipi, d.fatura_tipi, COALESCE(d.para_birimi, 'TRY') as para_birimi,
           ${satici.sql} as giden, ${alici.sql} as gelen,
           COUNT(*) as adet, SUM(COALESCE(i.net_satir_tutari, i.mal_hizmet_tutari)) as tutar
    FROM items i JOIN documents d ON d.id = i.document_id
    LEFT JOIN taraflar s ON s.id = d.satici_id LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE ${whereSql} GROUP BY 1, 2, 3, 4, 5, 6
  `).all(...satici.params, ...alici.params, ...whereParams);
  const toplamlar = new Map();
  let total = 0;
  for (const g of gruplar) {
    total += g.adet;
    const iade = iadeMi(g.fatura_tipi);
    const tur = g.iptal ? 'IPTAL' : g.belge_tipi !== 'FATURA' ? g.belge_tipi
      : g.gelen && !g.giden ? (iade ? 'SATIS_IADE' : 'ALIS')
        : g.giden && !g.gelen ? (iade ? 'ALIS_IADE' : 'SATIS') : (iade ? 'IADE' : 'FATURA');
    const toplanmaz = tur === 'IRSALIYE' || tur === 'IPTAL';
    const para_birimi = toplanmaz ? null : g.para_birimi;
    const t = toplamlar.get(`${tur}|${para_birimi}`) || { tur, para_birimi, adet: 0, tutar: toplanmaz ? null : 0 };
    t.adet += g.adet;
    if (t.tutar !== null) t.tutar = Math.round((t.tutar + (g.tutar || 0)) * 100) / 100;
    toplamlar.set(`${tur}|${para_birimi}`, t);
  }

  const rows = db.prepare(`
    SELECT i.id, i.sira_no, i.aciklama, i.miktar, i.birim, i.birim_fiyat,
           i.iskonto_orani, i.iskonto_tutari, i.net_satir_tutari,
           i.kdv_orani, i.kdv_tutari, i.mal_hizmet_tutari,
           d.id as document_id, d.belge_no, d.belge_tipi, d.fatura_tipi, d.para_birimi, d.duzenleme_tarihi,
           s.unvan as satici_unvan, a.unvan as alici_unvan, d.parse_durumu, d.iptal
    FROM items i
    JOIN documents d ON d.id = i.document_id
    LEFT JOIN taraflar s ON s.id = d.satici_id
    LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE ${whereSql}
    ${siralamaSql(sorgu, SIRALAMA, 'd.duzenleme_tarihi DESC, d.id DESC', 'd.duzenleme_tarihi DESC, d.id DESC, i.id')}
    LIMIT ? OFFSET ?
  `).all(...whereParams, limit, offset);

  return { total, toplamlar: TUR_SIRASI.flatMap((tur) => [...toplamlar.values()].filter((t) => t.tur === tur)), data: rows };
}

// GET /api/items?q=<metin>&sirala=&yon=&limit=&offset=
router.get('/', (req, res) => {
  if (!aramaGecerli(req.query.q)) return res.status(400).json({ error: 'q parametresi en az 2 karakter olmalı' });
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  res.json({ limit, offset, ...kalemleriGetir({ ...req.query, limit, offset }) });
});

/** İskonto düşülmüş, KDV hariç birim maliyet (paneldeki hesapla aynı). */
function birimMaliyet(i) {
  if (i.birim_fiyat == null) return null;
  const miktar = i.miktar > 0 ? i.miktar : 1;
  const net = i.net_satir_tutari ?? Math.max(0, miktar * i.birim_fiyat - (i.iskonto_tutari || 0));
  return net / miktar;
}

// GET /api/items/disa-aktar.xlsx?q=&kar= — tüm sonuçlar; kar: kâr oranı (%)
router.get('/disa-aktar.xlsx', (req, res) => {
  const { q, sirala, yon } = req.query;
  if (!aramaGecerli(q)) return res.status(400).json({ error: 'q parametresi en az 2 karakter olmalı' });
  const kar = karOrani(req.query.kar);
  const satis = (i) => {
    const maliyet = birimMaliyet(i);
    return maliyet == null ? null : maliyet * (1 + kar / 100) * (1 + (i.kdv_orani || 0) / 100);
  };
  xlsxGonder(res, 'kalemler', 'Kalemler', [
    { baslik: 'Belge No', genislik: 20, deger: (i) => i.belge_no },
    { baslik: 'Tarih', tip: 'tarih', genislik: 12, deger: (i) => i.duzenleme_tarihi },
    { baslik: 'Satıcı', genislik: 45, deger: (i) => i.satici_unvan },
    { baslik: 'Açıklama', genislik: 50, deger: (i) => i.aciklama },
    { baslik: 'Miktar', tip: 'sayi', genislik: 10, deger: (i) => i.miktar },
    { baslik: 'Birim', genislik: 10, deger: (i) => i.birim },
    { baslik: 'Birim Fiyat', tip: 'para', deger: (i) => i.birim_fiyat },
    { baslik: 'İskonto', tip: 'para', deger: (i) => i.iskonto_tutari },
    { baslik: 'Birim Maliyet', tip: 'para', deger: birimMaliyet },
    { baslik: 'KDV %', tip: 'sayi', genislik: 8, deger: (i) => i.kdv_orani },
    { baslik: 'Tutar', tip: 'para', deger: (i) => i.net_satir_tutari ?? i.mal_hizmet_tutari },
    { baslik: 'Para Birimi', genislik: 11, deger: (i) => i.para_birimi || 'TRY' },
    { baslik: 'Belge Tipi', genislik: 16, deger: (i) => (i.belge_tipi === 'IRSALIYE' ? 'İrsaliye' : i.belge_tipi === 'FIS' ? 'Fiş' : iadeMi(i.fatura_tipi) ? 'İade faturası' : 'Fatura') },
    { baslik: `Satış Fiyatı (KDV Dahil, %${String(kar).replace('.', ',')} kâr)`, tip: 'para', genislik: 34, deger: satis },
  ], kalemleriGetir({ q, sirala, yon }).data);
});

module.exports = router;
