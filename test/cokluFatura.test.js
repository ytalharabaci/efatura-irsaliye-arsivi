'use strict';

// Tek PDF'te art arda birden fazla e-Fatura (iskonto sütunlu ticari fatura
// şablonu) için testler:
// - splitIntoDocuments: form feed'lere göre sayfaları belgelere gruplar;
//   kimliksiz taşma sayfası (IBAN dipnotu) önceki belgeye eklenir
// - gibStandartFatura: "SA YIN" harf aralığı, ':' ayraçlı toplamlar, birden
//   çok "Hesaplanan KDV" satırı, satırlara bölünmüş KDV/tutar hücreleri,
//   belge geneli iskonto ile doğrulama

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { splitIntoDocuments } = require('../src/ingest/belgeleriAyir');
const { extract } = require('../src/ingest/extractors/gibStandartFatura');
const { validateDocument } = require('../src/ingest/dogrula');

const raw = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'gib_iskontolu_multi_sample.txt'),
  'utf8'
);

const segments = splitIntoDocuments(raw);
const results = segments.map((s) => extract(s));

test('split: 6 sayfadan 5 belge çıkar (taşma sayfası öncekine eklenir)', () => {
  assert.equal(segments.length, 5);
});

test('split: belge sırası ve fatura no eşleşmesi', () => {
  const nolar = results.map((r) => r && r.header.belge_no);
  assert.deepEqual(nolar, [
    'ORN2026000000101',
    'ORN2026000000102',
    'ORN2026000000103',
    'ORN2026000000104',
    'ORN2026000000105',
  ]);
});

test('split: kimliksiz IBAN taşma sayfası 3. belgede kalır', () => {
  // 3. faturanın dipnotu (banka/IBAN) ayrı bir sayfaya taşmıştı
  assert.match(segments[2], /IBAN: TR 0000 0000 0000 0000 0000 0001/);
  // sonraki belge kendi sayfasıyla başlar, taşma sayfasını içermez
  assert.equal(results[3].header.belge_no, 'ORN2026000000104');
});

test('split: her belgenin ETTN\'i kendine ait', () => {
  const ettnler = results.map((r) => r.header.ettn.toLowerCase());
  assert.deepEqual(ettnler, [1, 2, 3, 4, 5].map(
    (n) => `00000000-0000-4000-8000-00000000000${n}`
  ));
});

test('beş belge de tutarlı okunur (alan değerleri dogrulukOlcumu testinde)', () => {
  for (const r of results) {
    const v = validateDocument(r.header, r.items);
    assert.equal(v.durum, 'BASARILI', `${r.header.belge_no}: ${v.notlar.join('; ')}`);
  }
});

// --- Tek belgeli/kimliksiz metinler bölünmez --------------------------------

test('split: form feed içermeyen metin tek segment döner', () => {
  const tek = 'e-Fatura\nFatura No: ABC2026000000001\nETTN: 00000000-0000-4000-8000-0000000000ff';
  assert.deepEqual(splitIntoDocuments(tek), [tek]);
});

test('split: aynı faturanın çok sayfası tek belgede kalır', () => {
  const s1 = 'e-Fatura\nFatura No : XYZ2026000000001\nsayfa 1';
  const s2 = 'e-Fatura\nFatura No : XYZ2026000000001\nsayfa 2 devam';
  const out = splitIntoDocuments(`${s1}\f${s2}`);
  assert.equal(out.length, 1);
  assert.match(out[0], /sayfa 1/);
  assert.match(out[0], /sayfa 2 devam/);
});
