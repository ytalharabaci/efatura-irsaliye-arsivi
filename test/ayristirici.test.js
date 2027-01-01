'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { extract } = require('../src/ingest/extractors/gibStandartFatura');

const sampleText = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'gib_standard_invoice_sample.txt'),
  'utf8'
);
const expected = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'gib_standard_invoice_expected.json'),
  'utf8'
));

let result;

test('gibStandartFatura: örnek metni tanımalı', () => {
  result = extract(sampleText);
  assert.notEqual(result, null, 'extract() null döndürmemeli');
});

test('gibStandartFatura: belge_no doğru çıkarılmalı', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.belge_no, expected.header.belge_no);
});

test('gibStandartFatura: ettn doğru çıkarılmalı', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.ettn, expected.header.ettn);
});

test('gibStandartFatura: düzenleme tarihi ISO 8601 formatında', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.duzenleme_tarihi, expected.header.duzenleme_tarihi);
});

test('gibStandartFatura: düzenleme zamanı doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.duzenleme_zamani, expected.header.duzenleme_zamani);
});

test('gibStandartFatura: mal_hizmet_toplam_tutari doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.mal_hizmet_toplam_tutari, expected.header.mal_hizmet_toplam_tutari);
});

test('gibStandartFatura: hesaplanan_kdv_toplam doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.hesaplanan_kdv_toplam, expected.header.hesaplanan_kdv_toplam);
});

test('gibStandartFatura: odenecek_tutar doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.odenecek_tutar, expected.header.odenecek_tutar);
});

test('gibStandartFatura: satici_unvan doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.satici_unvan, expected.header.satici_unvan);
});

test('gibStandartFatura: satici_vkn_tckn ve satici_vergi_dairesi doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.satici_vkn_tckn, expected.header.satici_vkn_tckn);
  assert.equal(result.header.satici_vergi_dairesi, expected.header.satici_vergi_dairesi);
});

test('gibStandartFatura: alici_unvan (çok satırlı, ör. "A.Ş." eki) doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.alici_unvan, expected.header.alici_unvan);
});

test('gibStandartFatura: alici_vkn_tckn doğru (satıcı TCKN, tek VKN alıcıya ait)', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.alici_vkn_tckn, expected.header.alici_vkn_tckn);
});

test('gibStandartFatura: alici_vergi_dairesi sağdaki sütuna taşmadan doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.alici_vergi_dairesi, expected.header.alici_vergi_dairesi);
});

test('gibStandartFatura: senaryo ve fatura_tipi doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.header.senaryo, expected.header.senaryo);
  assert.equal(result.header.fatura_tipi, expected.header.fatura_tipi);
});

test('gibStandartFatura: 1 kalem çıkarılmalı', () => {
  result = result || extract(sampleText);
  assert.equal(result.items.length, 1);
});

test('gibStandartFatura: kalem mal_hizmet_tutari doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.items[0].mal_hizmet_tutari, expected.items[0].mal_hizmet_tutari);
});

test('gibStandartFatura: kalem kdv_orani doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.items[0].kdv_orani, expected.items[0].kdv_orani);
});

test('gibStandartFatura: kalem birim doğru', () => {
  result = result || extract(sampleText);
  assert.equal(result.items[0].birim, expected.items[0].birim);
});

test('gibStandartFatura: kalem aciklama doğru (sıra no kalem satırıyla aynı satırda)', () => {
  result = result || extract(sampleText);
  assert.equal(result.items[0].aciklama, expected.items[0].aciklama);
});

test('gibStandartFatura: tanımayan metin null döndürmeli', () => {
  const sonuc = extract('Bu bir fatura değil.');
  assert.equal(sonuc, null);
});
