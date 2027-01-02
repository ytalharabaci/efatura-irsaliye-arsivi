'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { clampInt, likeContains, siralamaSql } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');

const BELGE_TIPLERI = new Set(['FATURA', 'IRSALIYE', 'FIS', 'SLIP']);
const PARSE_DURUMLARI = new Set(['BASARILI', 'SUPHELI', 'HATALI', 'IPTAL']);
const ISO_TARIH_RE = /^\d{4}-\d{2}-\d{2}$/;

const SIRALAMA = {
  id: 'd.id',
  tarih: 'd.duzenleme_tarihi',
  tip: 'd.belge_tipi',
  belge_no: 'd.belge_no',
  satici: 'tr_sirala(s.unvan)',
  alici: 'tr_sirala(a.unvan)',
  tutar: 'd.odenecek_tutar',
  durum: "CASE d.parse_durumu WHEN 'HATALI' THEN 0 WHEN 'SUPHELI' THEN 1 ELSE 2 END",
};

/** Süzme ve sıralama; liste ve Excel aynı sorguyu kullanır. limit -1: tümü. */
function belgeleriGetir({ limit = -1, offset = 0, ...sorgu }) {
  const db = getDb();
  const {
    tarih_baslangic,
    tarih_bitis,
    belge_tipi,
    satici,
    alici,
    belge_no,
    parse_durumu,
  } = sorgu;

  const conditions = [];
  const positional = [];

  if (tarih_baslangic && ISO_TARIH_RE.test(tarih_baslangic)) {
    conditions.push('d.duzenleme_tarihi >= ?'); positional.push(tarih_baslangic);
  }
  if (tarih_bitis && ISO_TARIH_RE.test(tarih_bitis)) {
    conditions.push('d.duzenleme_tarihi <= ?'); positional.push(tarih_bitis);
  }
  if (belge_tipi && BELGE_TIPLERI.has(belge_tipi.toUpperCase())) {
    conditions.push('d.belge_tipi = ?'); positional.push(belge_tipi.toUpperCase());
  }
  if (satici) {
    conditions.push("tr_lower(s.unvan) LIKE tr_lower(?) ESCAPE '\\'");
    positional.push(likeContains(satici));
  }
  if (alici) {
    conditions.push("tr_lower(a.unvan) LIKE tr_lower(?) ESCAPE '\\'");
    positional.push(likeContains(alici));
  }
  if (belge_no) {
    conditions.push("tr_lower(d.belge_no) LIKE tr_lower(?) ESCAPE '\\'");
    positional.push(likeContains(belge_no));
  }
  const durumlar = String(parse_durumu || '').toUpperCase().split(',').filter((s) => PARSE_DURUMLARI.has(s));
  if (durumlar.length) {
    // İptal edilen belge okuma durumu ne olursa olsun yalnız "İptal" süzgecinde çıkar.
    conditions.push(`CASE WHEN d.iptal = 1 THEN 'IPTAL' ELSE d.parse_durumu END IN (${durumlar.map(() => '?').join(', ')})`); positional.push(...durumlar);
  }

  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const joins = `
     FROM documents d
     LEFT JOIN taraflar s ON s.id = d.satici_id
     LEFT JOIN taraflar a ON a.id = d.alici_id
  `;

  const countRow = db.prepare(`SELECT COUNT(*) as total ${joins} ${where}`).get(...positional);
  const rows = db.prepare(
    `SELECT d.id, d.belge_tipi, d.belge_no, d.ettn, d.duzenleme_tarihi, d.senaryo, d.fatura_tipi,
            s.unvan as satici_unvan, s.vkn_tckn as satici_vkn_tckn,
            a.unvan as alici_unvan, a.vkn_tckn as alici_vkn_tckn,
            d.mal_hizmet_toplam_tutari, d.toplam_iskonto, d.kdv_matrahi, d.hesaplanan_kdv_toplam, d.vergiler_dahil_toplam_tutar, d.odenecek_tutar,
            d.para_birimi, d.doviz_kuru, d.diger_vergiler, d.tevkifat_tutari, d.stopaj_tutari, d.vade_tarihi, d.irsaliye_nolari,
            d.parse_durumu, d.iptal, d.parse_notu, d.kaynak_dosya, d.olusturma_tarihi
     ${joins} ${where}
     ${siralamaSql(sorgu, SIRALAMA, 'd.duzenleme_tarihi DESC, d.id DESC', 'd.duzenleme_tarihi DESC, d.id DESC')}
     LIMIT ? OFFSET ?`
  ).all(...positional, limit, offset);

  return { total: countRow.total, data: rows };
}

// GET /api/documents
// Query params: tarih_baslangic, tarih_bitis, belge_tipi, satici, alici, belge_no,
// parse_durumu (virgülle birden çok), sirala, yon (artan|azalan), limit, offset
router.get('/', (req, res) => {
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  const { total, data } = belgeleriGetir({ ...req.query, limit, offset });
  res.json({ total, limit, offset, data });
});

const DURUM_ADI = { BASARILI: 'Başarılı', SUPHELI: 'Şüpheli', HATALI: 'Hatalı' };
const TIP_ADI = { FATURA: 'Fatura', IRSALIYE: 'İrsaliye', FIS: 'Fiş', SLIP: 'Kart slibi' };

// GET /api/documents/disa-aktar.xlsx — aynı süzgeçle tüm sonuçlar
router.get('/disa-aktar.xlsx', (req, res) => {
  const { limit, offset, ...sorgu } = req.query;
  xlsxGonder(res, 'belgeler', 'Belgeler', [
    { baslik: 'Kayıt No', tip: 'sayi', genislik: 10, deger: (d) => d.id },
    { baslik: 'Tarih', tip: 'tarih', genislik: 12, deger: (d) => d.duzenleme_tarihi },
    { baslik: 'Tip', genislik: 10, deger: (d) => TIP_ADI[d.belge_tipi] },
    { baslik: 'Belge No', genislik: 20, deger: (d) => d.belge_no },
    { baslik: 'Satıcı', genislik: 45, deger: (d) => d.satici_unvan },
    { baslik: 'Satıcı VKN/TCKN', genislik: 16, deger: (d) => d.satici_vkn_tckn },
    { baslik: 'Alıcı', genislik: 45, deger: (d) => d.alici_unvan },
    { baslik: 'Alıcı VKN/TCKN', genislik: 16, deger: (d) => d.alici_vkn_tckn },
    { baslik: 'Mal/Hizmet Toplam', tip: 'para', genislik: 18, deger: (d) => d.mal_hizmet_toplam_tutari },
    { baslik: 'Toplam İskonto', tip: 'para', deger: (d) => d.toplam_iskonto },
    { baslik: 'KDV Matrahı', tip: 'para', deger: (d) => d.kdv_matrahi },
    { baslik: 'Hesaplanan KDV', tip: 'para', deger: (d) => d.hesaplanan_kdv_toplam },
    { baslik: 'Vergiler Dahil Toplam', tip: 'para', genislik: 20, deger: (d) => d.vergiler_dahil_toplam_tutar },
    { baslik: 'Ödenecek Tutar', tip: 'para', genislik: 16, deger: (d) => d.odenecek_tutar },
    { baslik: 'Para Birimi', genislik: 11, deger: (d) => d.para_birimi || 'TRY' },
    { baslik: 'Döviz Kuru', tip: 'sayi', genislik: 11, deger: (d) => d.doviz_kuru },
    { baslik: 'Diğer Vergiler', tip: 'para', deger: (d) => d.diger_vergiler || null },
    { baslik: 'KDV Tevkifatı', tip: 'para', deger: (d) => d.tevkifat_tutari },
    { baslik: 'Stopaj', tip: 'para', deger: (d) => d.stopaj_tutari },
    { baslik: 'Vade', tip: 'tarih', genislik: 12, deger: (d) => d.vade_tarihi },
    { baslik: 'İrsaliye No', genislik: 20, deger: (d) => d.irsaliye_nolari },
    { baslik: 'Durum', genislik: 10, deger: (d) => (d.iptal ? 'İptal' : DURUM_ADI[d.parse_durumu]) },
    { baslik: 'Okuma Notu', genislik: 50, deger: (d) => d.parse_notu },
    { baslik: 'ETTN', genislik: 38, deger: (d) => d.ettn },
  ], belgeleriGetir(sorgu).data);
});

module.exports = router;
