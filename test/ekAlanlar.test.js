'use strict';

// Para birimi, kur, tevkifat, stopaj, vade ve irsaliye no okuma; bu alanların
// tutar hesabına ve doğrulamaya etkisi. Bütün metinler uydurmadır.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ekAlanlar, paraKodu } = require('../src/ingest/ekAlanlar');
const { dispatchAll } = require('../src/ingest/extractors/index');
const { hesaplaTutarlar } = require('../src/ingest/tutarHesap');
const { validateDocument } = require('../src/ingest/dogrula');
const { ublToResult } = require('../src/ingest/gomuluXml');

const ornek = fs.readFileSync(path.join(__dirname, 'fixtures', 'gib_standard_invoice_sample.txt'), 'utf8').replace(/\r\n/g, '\n');
const ODENECEK = /Ödenecek Tutar\s+18\.000,00 TL/;
const enIyi = (metin) => {
  const r = dispatchAll(metin);
  const l = Array.isArray(r) ? r : r.sonuclar || r.results || [r];
  return [...l].sort((a, b) => b.validation.skor - a.validation.skor)[0];
};

test('paraKodu: simge ve kısaltmalar ISO koduna çevrilir', () => {
  assert.deepEqual(['TL', '₺', '$', 'eur', '€', 'CHF', '', 'dolar'].map(paraKodu), ['TRY', 'TRY', 'USD', 'EUR', 'EUR', 'CHF', null, null]);
});

test('tevkifatlı fatura: tutar okunur, ödenecek farkı belgeyi şüpheli yapmaz', () => {
  const metin = ornek.replace('SATIS', 'TEVKIFAT').replace(ODENECEK, [
    'Tevkifata Tabi İşlem Tutarı   15.000,00 TL', 'Tevkifata Tabi İşlem Üzerinden Hes. KDV   3.000,00 TL',
    'Hesaplanan KDV Tevkifat(%90)   2.700,00 TL', 'Ödenecek Tutar   15.300,00 TL',
  ].join('\n'));
  const { result, validation } = enIyi(metin);
  assert.equal(result.header.tevkifat_tutari, 2700);
  assert.equal(result.header.hesaplanan_kdv_toplam, 3000);
  assert.equal(result.header.odenecek_tutar, 15300);
  assert.equal(validation.durum, 'BASARILI', validation.notlar.join('; '));
});

test('tevkifat tutarı yazmıyorsa yalnız TEVKIFAT tipinde ve yasal payda türetilir', () => {
  const belge = (tip, odenecek) => hesaplaTutarlar({
    header: { fatura_tipi: tip, mal_hizmet_toplam_tutari: 1000, kdv_matrahi: 1000, hesaplanan_kdv_toplam: 200, vergiler_dahil_toplam_tutar: 1200, odenecek_tutar: odenecek },
    items: [{ miktar: 1, birim_fiyat: 1000, kdv_orani: 20, mal_hizmet_tutari: 1000 }],
  }).header.tevkifat_tutari ?? null;
  assert.equal(belge('TEVKIFAT', 1020), 180);
  assert.equal(belge('SATIS', 1020), null);
  assert.equal(belge('TEVKIFAT', 1077), null);
});

test('dövizli fatura: para birimi ve kur okunur, TL karşılıkları tutarlara karışmaz', () => {
  const metin = ornek.replace(/ TL/g, ' USD').replace('İrsaliye yerine geçer.', [
    'Döviz Kuru: 34,1234', 'Vergiler Dahil Toplam Tutar (TL)   614.221,20 TL', 'Ödenecek Tutar (TL)   614.221,20 TL',
  ].join('\n'));
  const { result } = enIyi(metin);
  assert.equal(result.header.para_birimi, 'USD');
  assert.equal(result.header.doviz_kuru, 34.1234);
  assert.equal(result.header.odenecek_tutar, 18000);
});

test('vade ve irsaliye numaraları okunur; "irsaliye yerine geçer" numara sayılmaz', () => {
  const e = ekAlanlar('Vade Tarihi: 15.08.2026\nİrsaliye No: IRS2026000000011 / IRS2026000000012\nFatura No: FTR2026000000001\nİrsaliye yerine geçer.\nFTR2026000000001',
    { belge_tipi: 'FATURA', belge_no: 'FTR2026000000001' });
  assert.equal(e.vade_tarihi, '2026-08-15');
  assert.equal(e.irsaliye_nolari, 'IRS2026000000011, IRS2026000000012');
  assert.equal(ekAlanlar(ornek).irsaliye_nolari, null);
  assert.equal(ekAlanlar('İrsaliye No: IRS2026000000011', { belge_tipi: 'IRSALIYE' }).irsaliye_nolari, null);
});

test('TL faturada kur aranmaz; tutarı olmayan tevkifat satırı okunmaz', () => {
  const e = ekAlanlar('Kur: 34,12\nTevkifat Oranı: %90\nKDV Tevkifat Oranı 90,00\nÖdenecek Tutar 100,00 TL');
  assert.deepEqual([e.para_birimi, e.doviz_kuru, e.tevkifat_tutari], ['TRY', null, null]);
});

test('ÖTV KDV matrahına eklenir; ÖİV eklenmez; hesap yinelenince değişmez', () => {
  const belge = (diger, kdv) => ({
    header: { mal_hizmet_toplam_tutari: 1000, diger_vergiler: diger, hesaplanan_kdv_toplam: kdv, vergiler_dahil_toplam_tutar: 1000 + diger + kdv, odenecek_tutar: 1000 + diger + kdv },
    items: [{ miktar: 1, birim_fiyat: 1000, kdv_orani: 20, mal_hizmet_tutari: 1000 }],
  });
  const otv = hesaplaTutarlar(belge(500, 300));
  assert.equal(otv.header.kdv_matrahi, 1500);
  assert.equal(otv.items[0].kdv_tutari, 300);
  assert.equal(validateDocument({ ...TARAF, ...otv.header }, otv.items).durum, 'BASARILI');
  assert.deepEqual(hesaplaTutarlar(otv).header, otv.header);
  assert.equal(hesaplaTutarlar(belge(100, 200)).header.kdv_matrahi, 1000);
});

const TARAF = {
  belge_tipi: 'FATURA', belge_no: 'X', ettn: 'a1b2c3d4-e5f6-47a8-9b0c-d1e2f3a4b5c6', duzenleme_tarihi: '2026-01-01',
  satici_unvan: 'A', satici_vkn_tckn: '1234567890', alici_unvan: 'B', alici_vkn_tckn: '10000000146',
};
test('yanlış okunan tek bir toplam ya da oran belgeyi şüpheli yapar', () => {
  const dogru = { mal_hizmet_toplam_tutari: 1000, kdv_matrahi: 1000, hesaplanan_kdv_toplam: 200, vergiler_dahil_toplam_tutar: 1200, odenecek_tutar: 1200 };
  const durum = (ek, kalem = {}) => validateDocument({ ...TARAF, ...dogru, ...ek },
    [{ miktar: 1, birim_fiyat: 1000, kdv_orani: 20, kdv_tutari: 200, mal_hizmet_tutari: 1000, net_satir_tutari: 1000, ...kalem }]).durum;
  assert.equal(durum({}), 'BASARILI');
  assert.equal(durum({ odenecek_tutar: 1200.4 }), 'BASARILI'); // kuruş yuvarlaması
  assert.equal(durum({ odenecek_tutar: 120 }), 'SUPHELI');
  assert.equal(durum({ vergiler_dahil_toplam_tutar: 12000, odenecek_tutar: 12000 }), 'SUPHELI');
  assert.equal(durum({}, { kdv_orani: 10 }), 'SUPHELI');
  assert.equal(durum({ odenecek_tutar: 1020, tevkifat_tutari: 180 }), 'BASARILI');
  assert.equal(durum({ odenecek_tutar: 1020, tevkifat_tutari: 100 }), 'SUPHELI');
  assert.equal(durum({ odenecek_tutar: 1000, stopaj_tutari: 200 }), 'BASARILI');
});

test('UBL XML: döviz, kur, tevkifat, ÖTV, stopaj, vade ve irsaliye alanları', () => {
  const vergi = (kod, tutar) => `<cac:TaxSubtotal><cbc:TaxAmount>${tutar}</cbc:TaxAmount><cac:TaxCategory><cac:TaxScheme><cbc:TaxTypeCode>${kod}</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
  const xml = `<?xml version="1.0"?><Invoice xmlns:cac="a" xmlns:cbc="b"><cbc:ID>ABC2026000000001</cbc:ID><cbc:UUID>a1b2c3d4-e5f6-47a8-9b0c-d1e2f3a4b5c6</cbc:UUID>
    <cbc:IssueDate>2026-05-09</cbc:IssueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
    <cac:DespatchDocumentReference><cbc:ID>IRS2026000000001</cbc:ID></cac:DespatchDocumentReference>
    <cac:DespatchDocumentReference><cbc:ID>IRS2026000000002</cbc:ID></cac:DespatchDocumentReference>
    <cac:PaymentMeans><cbc:PaymentDueDate>2026-06-08</cbc:PaymentDueDate></cac:PaymentMeans>
    <cac:PricingExchangeRate><cbc:CalculationRate>37.5</cbc:CalculationRate></cac:PricingExchangeRate>
    <cac:TaxTotal><cbc:TaxAmount>850</cbc:TaxAmount>${vergi('0015', 300)}${vergi('0071', 500)}${vergi('0003', 50)}</cac:TaxTotal>
    <cac:WithholdingTaxTotal><cbc:TaxAmount>270</cbc:TaxAmount>${vergi('624', 270)}</cac:WithholdingTaxTotal>
    <cac:LegalMonetaryTotal><cbc:LineExtensionAmount>1000</cbc:LineExtensionAmount><cbc:TaxInclusiveAmount>1800</cbc:TaxInclusiveAmount><cbc:PayableAmount>1480</cbc:PayableAmount></cac:LegalMonetaryTotal>
  </Invoice>`;
  const { header: h } = ublToResult(xml);
  assert.deepEqual([h.para_birimi, h.doviz_kuru, h.diger_vergiler, h.tevkifat_tutari, h.stopaj_tutari, h.vade_tarihi, h.irsaliye_nolari],
    ['EUR', 37.5, 500, 270, 50, '2026-06-08', 'IRS2026000000001, IRS2026000000002']);
});
