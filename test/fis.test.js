'use strict';

// Fiş / slip fotoğrafı: yapay zeka yanıtından belgeye, yükleme, KDV ve göç.
// Yalnız yapay zeka uç noktası taklit edilir; veritabanı ve sunucu gerçektir.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { execFileSync } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-fis-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
for (const k of ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL', 'GOOGLE_API_KEY', 'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY', 'GLM_API_KEY', 'ZHIPU_API_KEY', 'ENABLE_LLM_AUTO_PARSER', 'COMPANY_VKN']) delete process.env[k];

const app = require('../src/server/app');
const { getDb } = require('../src/db/db');
const { fistenBelge } = require('../src/ingest/fisOku');
const { validateDocument } = require('../src/ingest/dogrula');

const BIZ = '1111111111';
const ISYERI = '1234567890'; // kontrol basamağı geçerli kurgu VKN
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('kurgu fotograf')]);
const ETTN = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

const fis = (ek = {}) => ({
  tur: 'FIS', isyeri_adi: 'KURGU MARKET LTD. ŞTİ.', vkn: ISYERI, vergi_dairesi: 'Merkez', adres: null, telefon: null,
  alici_unvan: null, alici_vkn: null, belge_no: '0042', ettn: null, tarih: '2026-03-10', saat: '14:05',
  kalemler: [
    { aciklama: 'Ekmek', miktar: 2, birim: 'Adet', birim_fiyat: 10.1, kdv_orani: 1, tutar: 20.2 },
    { aciklama: 'Kağıt', miktar: 1, birim: 'Adet', birim_fiyat: 120, kdv_orani: 20, tutar: 120 },
  ],
  kdv_toplam: 20.2, toplam: 140.2, belirsiz_alanlar: [], ...ek,
});
const denetle = (ham) => { const r = fistenBelge(ham); return { ...r, v: validateDocument(r.header, r.items) }; };

let server; let base; let db;
const gercekFetch = global.fetch;
let yanitlar = []; let istekler = [];

before(async () => {
  db = getDb();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  global.fetch = async (url, init) => {
    if (String(url).startsWith(base)) return gercekFetch(url, init);
    istekler.push({ url: String(url), body: JSON.parse(init.body) });
    const y = yanitlar.shift();
    if (!y) throw new Error('beklenmeyen yapay zeka isteği');
    return new Response(y.durum ? y.metin : JSON.stringify({ choices: [{ message: { content: JSON.stringify(y) } }] }), { status: y.durum || 200 });
  };
});
after(() => {
  global.fetch = gercekFetch;
  server?.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL kilidi */ }
});
beforeEach(() => {
  process.env.GEMINI_API_KEY = 'test-anahtari';
  yanitlar = []; istekler = [];
  for (const t of ['documents', 'ayarlar', 'taraflar']) db.exec(`DELETE FROM ${t}`);
});

async function yukle(ad, govde = JPG, tur = 'image/jpeg') {
  const res = await fetch(`${base}/api/upload?filename=${encodeURIComponent(ad)}`, { method: 'POST', headers: { 'Content-Type': tur }, body: govde });
  return { status: res.status, json: await res.json() };
}
const al = async (url) => (await fetch(base + url)).json();

// --- Yanıttan belgeye ---

test('fiş: KDV dahil satırlar net tutara çevrilir, toplamlar tutar', () => {
  const { header, items, v } = denetle(fis());
  assert.equal(header.belge_tipi, 'FIS');
  assert.equal(header.kdv_matrahi, 120);
  assert.equal(header.hesaplanan_kdv_toplam, 20.2);
  assert.equal(header.odenecek_tutar, 140.2);
  assert.deepEqual(items.map((i) => [i.net_satir_tutari, i.kdv_tutari]), [[20, 0.2], [100, 20]]);
  assert.equal(items[0].birim_fiyat, 10);
  assert.equal(v.durum, 'BASARILI', v.notlar.join('; '));
  assert.ok(v.skor >= 90, `ETTN ve alıcı fişte olmaz, puan kırmamalı: ${v.skor}`);
});

test('fiş: indirim satırı eksi kalemdir', () => {
  const ham = fis();
  ham.kalemler.push({ aciklama: 'İNDİRİM', miktar: null, birim: null, birim_fiyat: null, kdv_orani: 20, tutar: -12 });
  const { v } = denetle({ ...ham, kdv_toplam: 18.2, toplam: 128.2 });
  assert.equal(v.durum, 'BASARILI', v.notlar.join('; '));
});

test('e-Arşiv slibi: satırlar KDV hariç yazılmışsa yeniden ayrılmaz', () => {
  const { header, items, v } = denetle(fis({
    tur: 'FATURA', ettn: ETTN.toUpperCase(), alici_unvan: 'Kurgu Firma', alici_vkn: BIZ,
    kalemler: [{ aciklama: 'Hizmet', miktar: 1, birim: 'Adet', birim_fiyat: 100, kdv_orani: 20, tutar: 100 }], kdv_toplam: 20, toplam: 120,
  }));
  assert.equal(header.belge_tipi, 'FATURA');
  assert.equal(header.ettn, ETTN);
  assert.equal(items[0].net_satir_tutari, 100);
  assert.equal(v.durum, 'BASARILI', v.notlar.join('; '));
});

test('yanlış okunan tutar, KDV, miktar ya da belirsiz alan şüpheli olur', () => {
  assert.equal(denetle(fis({ toplam: 149.2 })).v.durum, 'SUPHELI');
  assert.equal(denetle(fis({ kdv_toplam: 26.2 })).v.durum, 'SUPHELI');
  assert.equal(denetle(fis({ kdv_toplam: null })).v.durum, 'SUPHELI');
  assert.equal(denetle(fis({ tarih: null })).v.durum, 'SUPHELI');
  assert.equal(denetle(fis({ tarih: '2999-01-01' })).v.durum, 'SUPHELI');
  const ham = fis(); ham.kalemler[1].miktar = 7;
  assert.equal(denetle(ham).v.durum, 'SUPHELI');
  const b = fistenBelge(fis({ belirsiz_alanlar: ['tarih'] }));
  assert.match(b.sorunlar.join(), /tarih/);
});

test('kontrol basamağı tutmayan VKN kullanılmaz, bildirilir', () => {
  const r = fistenBelge(fis({ vkn: '1234567891' }));
  assert.equal(r.header.satici_vkn_tckn, null);
  assert.match(r.sorunlar.join(), /1234567891/);
});

test('kart slibi: kalem ve KDV aranmaz, tutar ve tarih aranır', () => {
  const slip = { tur: 'SLIP', kalemler: [], kdv_toplam: null, vkn: null };
  const { header, items, v } = denetle(fis(slip));
  assert.equal(header.belge_tipi, 'SLIP');
  assert.equal(header.kdv_matrahi, null);
  assert.equal(items.length, 0);
  assert.equal(v.durum, 'BASARILI', v.notlar.join('; '));
  assert.equal(denetle(fis({ ...slip, toplam: null })).v.durum, 'SUPHELI');
});

// --- Yükleme ---

test('fotoğraf yüklenir: görüntü Gemini\'ye gider, belge kaydedilir, fotoğraf panelde açılır', async () => {
  yanitlar = [fis()];
  const { status, json } = await yukle('market fişi.jpg');
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.durum, 'BASARILI', json.mesaj);
  assert.equal(istekler.length, 1);
  assert.match(istekler[0].url, /generativelanguage\.googleapis\.com/);
  const gorsel = istekler[0].body.messages.at(-1).content.find((p) => p.type === 'image_url');
  assert.equal(gorsel.image_url.url, `data:image/jpeg;base64,${JPG.toString('base64')}`);

  const d = await al(`/api/documents/${json.document_id}`);
  assert.equal(d.belge_tipi, 'FIS');
  assert.equal(d.satici_unvan, 'KURGU MARKET LTD. ŞTİ.');
  assert.equal(d.items.length, 2);
  assert.equal(d.pdf_var, true);
  assert.equal(d.kaynak_resim, true);
  const kaynak = await fetch(`${base}/api/documents/${json.document_id}/pdf`);
  assert.equal(kaynak.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await kaynak.arrayBuffer()), JPG);
  assert.equal((await al('/api/documents?belge_tipi=FIS')).total, 1);
});

test('dosya türü uzantıya değil içeriğe göre belirlenir', async () => {
  assert.equal((await yukle('sahte.jpg', Buffer.from('resim degil'))).status, 400);
  yanitlar = [fis()];
  const { json } = await yukle('aslinda-resim.pdf', JPG, 'application/pdf');
  assert.match(json.dosya, /\.jpg$/);
});

test('belirsiz okunan alan belgeyi Gözden Geçir listesine düşürür', async () => {
  yanitlar = [fis({ belirsiz_alanlar: ['toplam'] })];
  const { json } = await yukle('soluk.jpg');
  assert.equal(json.durum, 'SUPHELI');
  assert.match(json.mesaj, /toplam/);
});

test('anahtar yoksa istek atılmaz; fotoğraf elle girilmek üzere kaydolur', async () => {
  delete process.env.GEMINI_API_KEY;
  const { status, json } = await yukle('anahtarsiz.jpg');
  assert.equal(status, 422);
  assert.equal(json.durum, 'HATALI');
  assert.match(json.mesaj, /anahtar/i);
  assert.equal(istekler.length, 0);
  assert.equal((await al(`/api/documents/${json.document_id}`)).pdf_var, true);
});

test('aynı fotoğraf yeniden yüklenince ikinci kayıt açılmaz, elle düzeltme korunur', async () => {
  yanitlar = [fis(), fis(), fis()];
  const ilk = (await yukle('fis.jpg')).json;
  assert.equal((await yukle('kopya.jpg')).json.document_id, ilk.document_id);
  db.prepare("UPDATE documents SET belge_no = 'ELLE', elle_duzeltildi = 1 WHERE id = ?").run(ilk.document_id);
  const son = (await yukle('fis.jpg')).json;
  assert.equal(son.durum, 'KORUNDU');
  assert.equal(son.belge_no, 'ELLE');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 1);
});

test('model kotası dolunca yedek model denenir; fiş olmayan fotoğraf reddedilir', async () => {
  yanitlar = [{ durum: 429, metin: '{"error":{"message":"PerDay"}}' }, fis({ tur: 'DIGER' })];
  const { json } = await yukle('manzara.jpg');
  assert.equal(istekler.length, 2);
  assert.notEqual(istekler[0].body.model, istekler[1].body.model);
  assert.equal(json.durum, 'HATALI');
  assert.match(json.mesaj, /fiş/i);
});

test('arşivde PDF\'i olan faturanın slibi kaydı ezmez', async () => {
  db.prepare("INSERT INTO documents (belge_tipi, belge_no, ettn, kaynak_dosya, parse_durumu) VALUES ('FATURA', 'A1', ?, 'a.pdf', 'BASARILI')").run(ETTN);
  yanitlar = [fis({ tur: 'FATURA', ettn: ETTN })];
  const { json } = await yukle('slip.jpg');
  assert.equal(json.durum, 'KORUNDU');
  assert.equal(json.belgeler[0].pdf_kayitli, true);
  assert.equal(db.prepare('SELECT belge_no FROM documents WHERE ettn = ?').get(ETTN).belge_no, 'A1');
  assert.ok(!fs.readdirSync(process.env.UPLOAD_DIR).some((f) => f.startsWith('slip')));
});

test('fotoğraftan okunan unvan kayıtlı firmanın adını değiştirmez', async () => {
  db.prepare("INSERT INTO taraflar (unvan, vkn_tckn) VALUES ('Kurgu Market Limited Şirketi', ?)").run(ISYERI);
  yanitlar = [fis({ isyeri_adi: 'KURGU MARKFT' })];
  await yukle('a.jpg');
  assert.deepEqual({ ...db.prepare('SELECT unvan, vergi_dairesi FROM taraflar WHERE vkn_tckn = ?').get(ISYERI) },
    { unvan: 'Kurgu Market Limited Şirketi', vergi_dairesi: 'Merkez' });
});

test('kart slibi panelden yeniden doğrulanabilir', async () => {
  yanitlar = [fis({ tur: 'SLIP', kalemler: [], kdv_toplam: null, belirsiz_alanlar: ['toplam'] })];
  const { json } = await yukle('kart.jpg');
  assert.equal(json.durum, 'SUPHELI');
  const r = await (await fetch(`${base}/api/documents/${json.document_id}/revalidate`, { method: 'POST' })).json();
  assert.equal(r.parse_durumu, 'BASARILI');
  assert.match((await al(`/api/documents/${json.document_id}`)).parse_notu, /Fotoğraftan/);
});

test('yedek fiş fotoğraflarını da kopyalar', async () => {
  yanitlar = [fis()];
  const { json } = await yukle('yedeklik.jpg');
  const hedef = path.join(tmpDir, 'yedek');
  execFileSync(process.execPath, ['--experimental-sqlite', path.join(__dirname, '..', 'scripts', 'yedek-al.js')], { env: { ...process.env, BACKUP_DIR: hedef } });
  assert.deepEqual(fs.readFileSync(path.join(hedef, 'pdf', 'yuklenen', json.dosya)), JPG);
});

// --- Muhasebe ---

test('KDV: fiş alışa girer; kart slibi girmez, yinelenen ve kendi fişimiz bildirilir; cari etkilenmez', async () => {
  const ayar = (firma_vkn) => fetch(`${base}/api/ayarlar`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ firma_vkn }) });
  await ayar(BIZ);
  yanitlar = [fis(), fis(), fis({ saat: '18:30' }), fis({ tur: 'SLIP', kalemler: [], kdv_toplam: null })];
  for (const ad of ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']) await yukle(ad, Buffer.concat([JPG, Buffer.from(ad)]));
  const kdv = await al('/api/kdv');
  assert.equal(kdv.toplam.alis.adet, 2, 'aynı numaralı ama başka saatteki fiş ayrıdır');
  assert.equal(kdv.toplam.indirilecek, 40.4);
  assert.deepEqual(kdv.sayilmayan.map((s) => s.neden), ['Aynı fiş arşivde iki kez var']);
  const cari = await al('/api/cari');
  assert.equal(JSON.stringify(cari).includes('KURGU MARKET'), false, 'peşin ödenen fiş borç oluşturmaz');

  await ayar(ISYERI);
  const bizim = await al('/api/kdv');
  assert.equal(bizim.toplam.alis.adet, 0);
  assert.match(bizim.sayilmayan[0].neden, /Kendi/);
});

test('kalem arama: fiş faturadan ayrı toplanır', async () => {
  yanitlar = [fis()];
  await yukle('a.jpg');
  const { toplamlar } = await al('/api/items?q=ekmek');
  assert.deepEqual(toplamlar.map((t) => [t.tur, t.tutar]), [['FIS', 20]]);
});

// --- Göç ---

test('eski veritabanı açılınca belgeler ve kalemler korunur, fiş türü kabul edilir', () => {
  const yol = path.join(tmpDir, 'eski.sqlite');
  const kok = path.join(__dirname, '..');
  const eski = new DatabaseSync(yol);
  eski.exec(fs.readFileSync(path.join(kok, 'src/db/schema.sql'), 'utf8').replace(/'FATURA','IRSALIYE'[^)]*/, "'FATURA','IRSALIYE'"));
  eski.exec(fs.readFileSync(path.join(kok, 'db/migrations/0006_muhasebe.sql'), 'utf8'));
  eski.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, uygulama_tarihi TEXT)');
  for (const f of fs.readdirSync(path.join(kok, 'db/migrations')).filter((x) => /^000[1-6].*\.sql$/.test(x))) eski.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(f);
  eski.exec(`INSERT INTO documents (id, belge_tipi, belge_no, kaynak_dosya, parse_durumu, fatura_no) VALUES (7, 'IRSALIYE', 'IRS7', 'x.pdf', 'BASARILI', '-');
    INSERT INTO items (document_id, aciklama) VALUES (7, 'Kalem')`);
  assert.throws(() => eski.exec("INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu) VALUES ('FIS', 'x.jpg', 'BASARILI')"));
  eski.close();

  execFileSync(process.execPath, ['--experimental-sqlite', '-e', `
    const db = require('./src/db/db').getDb();
    db.exec("INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu) VALUES ('FIS', 'x.jpg', 'BASARILI')");
    if (!db.prepare('PRAGMA foreign_keys').get().foreign_keys) throw new Error('foreign_keys kapalı kaldı');
  `], { cwd: kok, env: { ...process.env, DB_PATH: yol } });

  const yeni = new DatabaseSync(yol);
  assert.deepEqual({ ...yeni.prepare('SELECT belge_no, fatura_no FROM documents WHERE id = 7').get() }, { belge_no: 'IRS7', fatura_no: '-' });
  assert.equal(yeni.prepare('SELECT COUNT(*) AS n FROM items WHERE document_id = 7').get().n, 1);
  assert.equal(yeni.prepare('PRAGMA foreign_key_check').all().length, 0);
  yeni.exec('PRAGMA foreign_keys = ON; DELETE FROM documents WHERE id = 7');
  assert.equal(yeni.prepare('SELECT COUNT(*) AS n FROM items').get().n, 0, 'kalemler belgeyle silinmeye devam eder');
  yeni.close();
});
