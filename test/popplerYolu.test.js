'use strict';

// Projeyle gelen Poppler'ın (vendor/poppler) sistemdekilerden önce seçilmesi.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolvePopplerBin } = require('../src/ingest/pdfMetni');

const BIN = path.join(__dirname, '..', 'vendor', 'poppler', 'bin');
const atla = process.platform !== 'win32' || !fs.existsSync(path.join(BIN, 'pdftotext.exe')) ? 'vendor/poppler kurulu değil' : false;

test('üç araç da projedeki Poppler\'dan gelir ve sistem PATH\'i olmadan açılır', { skip: atla }, () => {
  const eski = process.env.PDFTOTEXT_PATH;
  delete process.env.PDFTOTEXT_PATH;
  try {
    for (const arac of ['pdftotext', 'pdftoppm', 'pdfdetach']) {
      const yol = resolvePopplerBin(arac);
      assert.equal(path.dirname(yol), BIN);
      // pdfdetach -v çıkış kodu 99 verir; sürüm satırına bakılır.
      const r = spawnSync(yol, ['-v'], { encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot } });
      assert.match(r.stdout + r.stderr, new RegExp(`^${arac} version \\d`));
    }
  } finally {
    if (eski !== undefined) process.env.PDFTOTEXT_PATH = eski;
  }
});

test('PDFTOTEXT_PATH açıkça verilmişse o kullanılır', () => {
  const eski = process.env.PDFTOTEXT_PATH;
  process.env.PDFTOTEXT_PATH = __filename; // var olan herhangi bir dosya
  try { assert.equal(resolvePopplerBin('pdftotext'), __filename); } finally {
    if (eski === undefined) delete process.env.PDFTOTEXT_PATH; else process.env.PDFTOTEXT_PATH = eski;
  }
});
