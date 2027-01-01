'use strict';

// Depoya gerçek fatura ya da kişisel veri girmesini engeller. Test örnekleri
// tamamen uydurma olmalı: kimlik numaraları kontrol basamağı geçersiz ya da
// bilinen deneme numarası, ETTN'ler sıfırla başlayan deneme değeri, e-posta
// adresleri .example / example.com olmalıdır.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isValidVknTckn } = require('../src/ingest/donustur');

const KOK = path.join(__dirname, '..');
const DENEME_NO = new Set(['1234567890', '10000000146']);

function izlenenDosyalar() {
  try {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: KOK, encoding: 'utf8' })
      .split('\n').filter((f) => f && fs.existsSync(path.join(KOK, f)));
  } catch {
    return null; // git yok (ör. zip'ten kurulum)
  }
}

test('depoda PDF, veritabanı ya da üretilmiş parser yok', (t) => {
  const dosyalar = izlenenDosyalar();
  if (!dosyalar) return t.skip('git yok');
  const yasak = dosyalar.filter((f) => /\.(pdf|sqlite|db|xlsx?|eml|msg)$/i.test(f) || /dynamic_[^/]*\.js$/.test(f));
  assert.deepEqual(yasak, []);
});

test('test örneklerinde gerçek kimlik bilgisi yok', () => {
  const dir = path.join(__dirname, 'fixtures');
  const bulgular = [];
  for (const f of fs.readdirSync(dir)) {
    const metin = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const [no] of metin.matchAll(/(?<![\dA-Z])\d{10,11}(?!\d)/g)) {
      if (!DENEME_NO.has(no) && isValidVknTckn(no)) bulgular.push(`${f}: geçerli VKN/TCKN`);
    }
    for (const [e] of metin.matchAll(/[\w.+-]+@[\w.-]+\.\w+/g)) {
      if (!/@(?:[\w-]+\.)*example(?:\.com)?$/.test(e)) bulgular.push(`${f}: e-posta`);
    }
    for (const [u] of metin.matchAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi)) {
      if (!/^0{8}-|^a1b2c3d4-/i.test(u)) bulgular.push(`${f}: gerçek görünen ETTN`);
    }
    for (const [iban] of metin.matchAll(/TR ?\d{2}(?: ?\d{4}){5} ?\d{2}/g)) {
      if (!/^TR ?0{2}/.test(iban)) bulgular.push(`${f}: IBAN`);
    }
  }
  assert.deepEqual([...new Set(bulgular)], []);
});
