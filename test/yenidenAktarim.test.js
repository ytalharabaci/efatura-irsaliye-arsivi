'use strict';

// Aynı PDF'in yeniden aktarılması (günlük aktarım görevi): elle yapılan
// düzeltmeler, girilen ödemeler ve belge bağlantıları bozulmamalı.

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-yeniden-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');

const { getDb } = require('../src/db/db');
const { upsertDocument, saveError, ingestPdf } = require('../src/ingest/belgeAktar');
const { ublPdf } = require('./fixtures/ubl-pdf');

const db = getDb();
after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL kilidi */ } });
beforeEach(() => { for (const t of ['documents', 'odemeler', 'taraflar']) db.exec(`DELETE FROM ${t}`); });

const KALEM = [{ sira_no: 1, aciklama: 'Ürün', miktar: 1, birim_fiyat: 100, net_satir_tutari: 100 }];
const belge = (o = {}) => ({
  belge_tipi: 'FATURA', belge_no: 'KRG1', ettn: 'e1', duzenleme_tarihi: '2026-06-01', satici_unvan: 'Örnek Ltd',
  alici_unvan: 'Kurgu Firma', alici_vkn_tckn: '1111111111', odenecek_tutar: 120, kaynak_dosya: 'a.pdf', dosya_ozeti: 'h1', dosya_sirasi: 0, ...o,
});
const say = (tablo) => db.prepare(`SELECT COUNT(*) AS n FROM ${tablo}`).get().n;
const satici = (id) => db.prepare('SELECT t.* FROM documents d JOIN taraflar t ON t.id = d.satici_id WHERE d.id = ?').get(id);

test('VKN\'si okunamayan firma yeniden açılmaz, ödemesi faturasıyla kalır', () => {
  const id = upsertDocument(db, belge(), KALEM);
  const firma = satici(id).id;
  db.prepare("INSERT INTO odemeler (taraf_id, yon, tarih, tutar) VALUES (?, 'ODEME', '2026-06-10', 120)").run(firma);
  assert.equal(upsertDocument(db, belge(), KALEM), id);
  assert.equal(satici(id).id, firma);
  assert.equal(say('taraflar'), 2);
  assert.equal(say('items'), 1);
});

test('VKN sonradan okunursa aynı firma tamamlanır ya da kayıtlı firmayla birleşir', () => {
  const id = upsertDocument(db, belge(), KALEM);
  const firma = satici(id).id;
  upsertDocument(db, belge({ satici_vkn_tckn: '2222222222' }), KALEM);
  assert.equal(satici(id).id, firma);
  assert.equal(satici(id).vkn_tckn, '2222222222');

  const b = upsertDocument(db, belge({ ettn: 'e2', belge_no: 'KRG2', dosya_ozeti: 'h2' }), KALEM);
  const sahipsiz = satici(b).id;
  db.prepare("INSERT INTO odemeler (taraf_id, yon, tarih, tutar) VALUES (?, 'ODEME', '2026-06-10', 50)").run(sahipsiz);
  upsertDocument(db, belge({ ettn: 'e2', belge_no: 'KRG2', dosya_ozeti: 'h2', satici_vkn_tckn: '2222222222' }), KALEM);
  assert.equal(satici(b).id, firma);
  assert.equal(db.prepare('SELECT taraf_id FROM odemeler').get().taraf_id, firma);
  assert.equal(say('taraflar'), 2);
});

test('panelden düzeltilen VKN yeniden aktarımda geri dönmez', () => {
  const id = upsertDocument(db, belge({ satici_vkn_tckn: '2222222222' }), KALEM);
  db.prepare("UPDATE taraflar SET unvan = 'Doğru Ltd', vkn_tckn = '3333333333', elle_duzeltildi = 1 WHERE id = ?").run(satici(id).id);
  upsertDocument(db, belge({ satici_vkn_tckn: '2222222222' }), KALEM);
  assert.equal(satici(id).vkn_tckn, '3333333333');
  assert.equal(satici(id).unvan, 'Doğru Ltd');
});

test('ETTN\'siz belge yinelenmez; aynı dosyadaki ayrı belgeler ayrı kalır', () => {
  const yaz = (o) => upsertDocument(db, belge({ ettn: null, belge_no: null, ...o }), KALEM);
  for (let i = 0; i < 3; i++) { yaz({ dosya_sirasi: 0 }); yaz({ dosya_sirasi: 1 }); }
  assert.equal(say('documents'), 2);
  // Özeti olmayan eski kayıt: dosya yolu ve belge no ile bulunur.
  db.exec("DELETE FROM documents");
  yaz({ belge_no: 'K1', dosya_ozeti: null });
  yaz({ belge_no: 'K1' });
  assert.equal(say('documents'), 1);
  // Farklı ETTN'li belge, aynı sırada da olsa ayrı belgedir.
  yaz({ ettn: 'e7', dosya_ozeti: 'h7' }); yaz({ ettn: 'e8', dosya_ozeti: 'h7' });
  assert.equal(say('documents'), 3);
});

test('elle doldurulan okunamamış belge, ETTN girilmiş olsa da silinmez', () => {
  for (const ozet of [{}, { dosya_ozeti: 'h9' }]) {
    db.exec('DELETE FROM documents');
    const id = saveError(db, 'd.pdf', 'tanınmadı', ozet);
    db.prepare("UPDATE documents SET ettn = 'e4', belge_no = 'ELLE1', elle_duzeltildi = 1 WHERE id = ?").run(id);
    assert.equal(saveError(db, 'd.pdf', 'tanınmadı', ozet), id);
    assert.equal(say('documents'), 1);
  }
});

test('ETTN\'siz PDF: elle düzeltme, dosya başka adla yeniden gelse de korunur', async (t) => {
  const pdf = ublPdf({ ettn: '', belgeNo: 'KRG2026000000077' });
  const yol = (ad) => { const y = path.join(tmpDir, ad); fs.writeFileSync(y, pdf); return y; };
  const ilk = await ingestPdf(db, yol('bir.pdf'), 'bir.pdf');
  if (ilk.kaynak !== 'xml') return t.skip('pdfdetach (poppler) yok');
  assert.equal((await ingestPdf(db, yol('bir.pdf'), 'bir.pdf')).document_id, ilk.document_id);
  db.prepare("UPDATE documents SET belge_no = 'DUZELTILDI', elle_duzeltildi = 1 WHERE id = ?").run(ilk.document_id);
  const son = await ingestPdf(db, yol('iki.pdf'), 'iki.pdf');
  assert.equal(son.durum, 'KORUNDU');
  assert.equal(son.belge_no, 'DUZELTILDI');
  assert.equal(say('documents'), 1);
});
