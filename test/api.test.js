'use strict';

// API entegrasyon testi: geçici bir SQLite dosyası üzerinde gerçek Express
// uygulamasını ayağa kaldırıp okuma + CRUD + güvenlik davranışlarını doğrular.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');

const app = require('../src/server/app');
const { getDb } = require('../src/db/db');
const { saveError, findOrCreateTaraf } = require('../src/ingest/belgeAktar');
const { ublPdf } = require('./fixtures/ubl-pdf');

let server;
let base;

before(async () => {
  const db = getDb();

  const taraf = db.prepare(
    "INSERT INTO taraflar (unvan, vkn_tckn, vergi_dairesi) VALUES ('ÖRNEK BİLİŞİM A.Ş.', '1234567890', 'Merkez')"
  ).run();
  const tarafId = Number(taraf.lastInsertRowid);

  const doc = db.prepare(`
    INSERT INTO documents (belge_tipi, belge_no, ettn, duzenleme_tarihi, satici_id,
      mal_hizmet_toplam_tutari, hesaplanan_kdv_toplam, kaynak_dosya, parse_durumu)
    VALUES ('FATURA', 'TST2026000000001', 'a1b2c3d4-e5f6-47a8-9b0c-d1e2f3a4b5c6', '2026-06-30', ?,
      15000, 3000, 'test.pdf', 'BASARILI')
  `).run(tarafId);
  const docId = Number(doc.lastInsertRowid);

  db.prepare(`
    INSERT INTO items (document_id, sira_no, aciklama, miktar, birim, birim_fiyat, kdv_orani, kdv_tutari, mal_hizmet_tutari)
    VALUES (?, 1, 'Siber Güvenlik Danışmanlığı', 1, 'Adet', 15000, 20, 3000, 15000)
  `).run(docId);

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  if (server) server.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL kilidi */ }
});

async function get(url) {
  const res = await fetch(base + url);
  return { status: res.status, json: await res.json() };
}
async function send(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

// --- Okuma ---

test('GET /api/documents: listeler', async () => {
  const { status, json } = await get('/api/documents');
  assert.equal(status, 200);
  assert.equal(json.total, 1);
  assert.equal(json.data[0].belge_no, 'TST2026000000001');
  assert.equal(json.data[0].satici_unvan, 'ÖRNEK BİLİŞİM A.Ş.');
});

test('GET /api/documents: geçersiz limit 500 hatası üretmez, sıkıştırılır', async () => {
  const { status, json } = await get('/api/documents?limit=abc&offset=xyz');
  assert.equal(status, 200);
  assert.equal(json.limit, 50);
  assert.equal(json.offset, 0);
});

test('GET /api/items: Türkçe harf duyarsız arama (GÜVENLİK → Güvenlik)', async () => {
  const { status, json } = await get('/api/items?q=' + encodeURIComponent('GÜVENLİK'));
  assert.equal(status, 200);
  assert.equal(json.total, 1);
});

test('GET /api/items: LIKE joker karakterleri etkisiz (%% her şeyi döndürmez)', async () => {
  const { json } = await get('/api/items?q=' + encodeURIComponent('%%'));
  assert.equal(json.total, 0);
});

test('GET /api/bilinmeyen: JSON 404 döner (HTML fallback değil)', async () => {
  const { status, json } = await get('/api/bilinmeyen');
  assert.equal(status, 404);
  assert.ok(json.error);
});

// --- Güvenlik ---

test('cross-origin yazma isteği 403 ile reddedilir', async () => {
  const { status } = await send('PATCH', '/api/documents/1', { belge_no: 'HACK' }, { Origin: 'http://evil.example' });
  assert.equal(status, 403);
});

test('same-origin yazma isteği kabul edilir', async () => {
  const { status } = await send('PATCH', '/api/documents/1', { notlar: 'test notu' }, { Origin: base });
  assert.equal(status, 200);
});

// --- CRUD ---

test('PATCH /api/documents/:id: whitelist dışı alan reddedilir', async () => {
  const { status, json } = await send('PATCH', '/api/documents/1', { kaynak_dosya: 'sahte.pdf' });
  assert.equal(status, 400);
  assert.ok(json.detaylar.some((d) => d.includes('bilinmeyen alan')));
});

test('PATCH /api/documents/:id: geçersiz tarih reddedilir', async () => {
  const { status } = await send('PATCH', '/api/documents/1', { duzenleme_tarihi: '30-06-2026' });
  assert.equal(status, 400);
});

test('PATCH /api/documents/:id: geçerli güncelleme çalışır', async () => {
  // odenecek_tutar Türkçe formatlı string olarak da kabul edilmeli (panel girdisi)
  const { status } = await send('PATCH', '/api/documents/1', { belge_no: 'TST-DUZELTME', odenecek_tutar: '18000,00' });
  assert.equal(status, 200);
  const { json } = await get('/api/documents/1');
  assert.equal(json.belge_no, 'TST-DUZELTME');
});

test('PATCH /api/taraflar/:id: unvan düzeltmesi belgeye yansır', async () => {
  const detay = await get('/api/documents/1');
  const tarafId = detay.json.satici_id;
  const { status } = await send('PATCH', `/api/taraflar/${tarafId}`, { unvan: 'ÖRNEK BİLİŞİM ANONİM ŞİRKETİ' });
  assert.equal(status, 200);
  const { json } = await get('/api/documents/1');
  assert.equal(json.satici_unvan, 'ÖRNEK BİLİŞİM ANONİM ŞİRKETİ');
});

test('kalem CRUD + revalidate akışı', async () => {
  // Yeni kalem ekle → toplam artık tutmaz
  const eklenen = await send('POST', '/api/documents/1/items', {
    aciklama: 'Ek Hizmet', miktar: 1, birim: 'Adet', birim_fiyat: 1000, kdv_orani: 20, kdv_tutari: 200, mal_hizmet_tutari: 1000,
  });
  assert.equal(eklenen.status, 201);
  assert.equal(eklenen.json.sira_no, 2); // otomatik sıra no

  const reval1 = await send('POST', '/api/documents/1/revalidate');
  assert.equal(reval1.json.parse_durumu, 'SUPHELI');

  // Başlık toplamlarını düzelt → yeniden doğrula → BASARILI
  await send('PATCH', '/api/documents/1', { mal_hizmet_toplam_tutari: 16000, hesaplanan_kdv_toplam: 3200 });
  const reval2 = await send('POST', '/api/documents/1/revalidate');
  assert.equal(reval2.json.parse_durumu, 'BASARILI');

  // Kalemi güncelle
  const patch = await send('PATCH', `/api/items/${eklenen.json.id}`, { aciklama: 'Ek Danışmanlık Hizmeti' });
  assert.equal(patch.status, 200);
  assert.equal(patch.json.aciklama, 'Ek Danışmanlık Hizmeti');

  // Kalemi sil
  const del = await send('DELETE', `/api/items/${eklenen.json.id}`);
  assert.equal(del.status, 200);
  const detay = await get('/api/documents/1');
  assert.equal(detay.json.items.length, 1);
});

test('kalem düzeltme: Türkçe sayı kabul edilir; iskonto, net ve KDV birlikte güncellenir', async () => {
  const ek = await send('POST', '/api/documents/1/items', { aciklama: 'Hesap', miktar: '10', birim_fiyat: '1.250,50', kdv_orani: '20' });
  assert.equal(ek.status, 201);
  assert.equal(ek.json.mal_hizmet_tutari, 12505);
  const p = await send('PATCH', `/api/items/${ek.json.id}`, { iskonto_orani: '10' });
  assert.equal(p.json.iskonto_tutari, 1250.5);
  assert.equal(p.json.net_satir_tutari, 11254.5);
  assert.equal(p.json.kdv_tutari, 2250.9);
  assert.equal((await send('PATCH', `/api/items/${ek.json.id}`, { miktar: '1,2,3' })).status, 400);
  await send('DELETE', `/api/items/${ek.json.id}`);
});

test('satıcısı okunamayan belgeye taraf bağlanır ve belge doğrulanır', async () => {
  const db = getDb();
  const id = Number(db.prepare(`INSERT INTO documents (belge_tipi, belge_no, duzenleme_tarihi, mal_hizmet_toplam_tutari,
    hesaplanan_kdv_toplam, vergiler_dahil_toplam_tutar, odenecek_tutar, kaynak_dosya, parse_durumu, parse_notu)
    VALUES ('FATURA', 'TST2', '2026-07-30', 2000, 400, 2400, 2400, 'x.pdf', 'SUPHELI', 'QR doğrulandı; Satıcı bilgisi okunamadı')`).run().lastInsertRowid);
  db.prepare(`INSERT INTO items (document_id, sira_no, aciklama, miktar, birim, birim_fiyat, kdv_orani, kdv_tutari, net_satir_tutari, mal_hizmet_tutari)
    VALUES (?, 1, 'Siber Güvenlik Danışmanlığı', 1, 'Adet', 2000, 20, 400, 2000, 2000)`).run(id);
  assert.equal((await send('POST', `/api/documents/${id}/revalidate`)).json.parse_durumu, 'SUPHELI');
  assert.equal((await send('POST', `/api/documents/${id}/taraf`, { rol: 'baska', unvan: 'x' })).status, 400);
  const t = await send('POST', `/api/documents/${id}/taraf`, { rol: 'satici', unvan: 'ÖRNEK BİLİŞİM ANONİM ŞİRKETİ', vkn_tckn: '1234567890' });
  assert.equal(t.status, 201);
  assert.equal(t.json.id, (await get('/api/documents/1')).json.satici_id, 'kayıtlı VKN yeniden kullanılır');
  assert.equal((await send('POST', `/api/documents/${id}/revalidate`)).json.parse_durumu, 'BASARILI');
  const { json } = await get(`/api/documents/${id}`);
  assert.match(json.parse_notu, /QR doğrulandı/, 'kaynak notu korunur');
  assert.doesNotMatch(json.parse_notu, /okunamadı/);
});

test('GET /api/fiyatlar: son ve önceki alış karşılaştırılır; kendi satışlarımız hariç', async () => {
  const { json } = await get('/api/fiyatlar?q=' + encodeURIComponent('danışmanlığı'));
  assert.equal(json.total, 1);
  assert.equal(json.data[0].onceki.fiyat, 15000);
  assert.equal(json.data[0].son.fiyat, 2000);
  assert.equal(json.uyari_sayisi, 1);
  process.env.COMPANY_VKN = '1234567890';
  try { assert.equal((await get('/api/fiyatlar')).json.total, 0); } finally { delete process.env.COMPANY_VKN; }
});

test('DELETE /api/documents/:id: belge ve kalemleri siler', async () => {
  const db = getDb();
  const doc = db.prepare(`
    INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu) VALUES ('FATURA', 'silinecek.pdf', 'HATALI')
  `).run();
  const docId = Number(doc.lastInsertRowid);
  db.prepare('INSERT INTO items (document_id, aciklama) VALUES (?, ?)').run(docId, 'yetim kalmamalı');

  const del = await send('DELETE', `/api/documents/${docId}`);
  assert.equal(del.status, 200);

  const { status } = await get(`/api/documents/${docId}`);
  assert.equal(status, 404);
  const kalan = db.prepare('SELECT COUNT(*) as c FROM items WHERE document_id = ?').get(docId);
  assert.equal(kalan.c, 0); // ON DELETE CASCADE çalıştı
});

test('PATCH /api/items/:id: olmayan kalem 404', async () => {
  const { status } = await send('PATCH', '/api/items/99999', { aciklama: 'x' });
  assert.equal(status, 404);
});

// --- Upload ---

async function upload(filename, buffer) {
  const res = await fetch(base + '/api/upload?filename=' + encodeURIComponent(filename), {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf' },
    body: buffer,
  });
  return { status: res.status, json: await res.json() };
}

test('POST /api/upload: PDF olmayan içerik reddedilir', async () => {
  const { status, json } = await upload('sahte.pdf', Buffer.from('bu bir pdf degil'));
  assert.equal(status, 400);
  assert.match(json.error, /PDF/);
});

test('POST /api/upload: boş gövde reddedilir', async () => {
  const { status } = await upload('bos.pdf', Buffer.alloc(0));
  assert.equal(status, 400);
});

test('POST /api/upload: path traversal dosya adı etkisiz, dosya uploads içinde kalır', async () => {
  // %PDF- ile başlayan ama gerçek olmayan gövde: dosya kaydedilir,
  // pdftotext aşaması HATALI döner (veya poppler yoksa hata mesajı) — ama
  // path traversal denemesi uploads klasörü dışına asla yazamamalı.
  const { status, json } = await upload('..\\..\\onemli\\..\\zararli.pdf', Buffer.from('%PDF-1.4 gecersiz icerik'));
  assert.ok(status === 200 || status === 422, `beklenmeyen durum: ${status}`);
  assert.ok(['HATALI', 'TANINMAYAN'].includes(json.durum), `durum: ${json.durum}`);
  assert.equal(json.dosya.includes('..'), false);
  const yazilan = fs.readdirSync(path.join(tmpDir, 'uploads'));
  assert.equal(yazilan.length, 1);
  assert.match(yazilan[0], /zararli.*\.pdf$/);
});

test('elle düzeltilmiş belge yeniden yüklenince korunur, yalnız onayla ezilir', async (t) => {
  const pdf = ublPdf({ ettn: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', belgeNo: 'KRG2026000000001' });
  const ilk = await upload('koruma.pdf', pdf);
  if (ilk.json.kaynak !== 'xml') return t.skip('pdfdetach (poppler) yok');
  const id = ilk.json.document_id;
  const dosyaSayisi = () => fs.readdirSync(path.join(tmpDir, 'uploads')).length;

  // Düzeltilmemiş belge eskisi gibi sorulmadan güncellenir
  const ikinci = await upload('koruma.pdf', pdf);
  assert.equal(ikinci.json.durum, 'BASARILI');
  const yeniId = ikinci.json.document_id;
  assert.equal(yeniId, id, 'yeniden aktarım belge bağlantısını bozmamalı');

  const kalemId = (await get(`/api/documents/${yeniId}`)).json.items[0].id;
  await send('PATCH', `/api/items/${kalemId}`, { aciklama: 'Elle düzeltildi' });
  const once = dosyaSayisi();

  const korunan = await upload('koruma.pdf', pdf);
  assert.equal(korunan.status, 200);
  assert.equal(korunan.json.durum, 'KORUNDU');
  assert.equal(korunan.json.document_id, yeniId);
  assert.equal(dosyaSayisi(), once, 'kullanılmayan kopya diskte kalmamalı');
  assert.equal((await get(`/api/documents/${yeniId}`)).json.items[0].aciklama, 'Elle düzeltildi');

  const res = await fetch(`${base}/api/upload?filename=koruma.pdf&uzerine_yaz=1`, {
    method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: pdf,
  });
  const ezilen = await res.json();
  assert.equal(ezilen.durum, 'BASARILI');
  const son = (await get(`/api/documents/${ezilen.document_id}`)).json;
  assert.equal(son.items[0].aciklama, 'Deneme Ürünü');
  assert.equal(son.elle_duzeltildi, 0);
});

test('okunamayan dosyanın elle doldurulmuş kaydı yeniden ingest ile silinmez', async () => {
  const db = getDb();
  const id = saveError(db, 'klasor/taranmis.pdf', 'metin yok');
  await send('PATCH', `/api/documents/${id}`, { belge_no: 'ELLE-1' });
  assert.equal(saveError(db, 'klasor/taranmis.pdf', 'metin yok'), id);
  assert.equal((await get(`/api/documents/${id}`)).json.belge_no, 'ELLE-1');
});

test('kalem ekleme, silme ve taraf bağlama belgeyi elle düzeltilmiş sayar; doğrulama saymaz', async () => {
  const db = getDb();
  const yeni = () => Number(db.prepare(
    "INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu) VALUES ('FATURA', 'isaret.pdf', 'SUPHELI')").run().lastInsertRowid);
  const isaret = (id) => db.prepare('SELECT elle_duzeltildi AS e FROM documents WHERE id = ?').get(id).e;

  const a = yeni();
  const kalem = Number(db.prepare("INSERT INTO items (document_id, aciklama) VALUES (?, 'x')").run(a).lastInsertRowid);
  await send('POST', `/api/documents/${a}/revalidate`);
  assert.equal(isaret(a), 0);
  await send('DELETE', `/api/items/${kalem}`);
  assert.equal(isaret(a), 1);

  const b = yeni();
  await send('POST', `/api/documents/${b}/items`, { aciklama: 'y' });
  assert.equal(isaret(b), 1);

  const c = yeni();
  await send('POST', `/api/documents/${c}/taraf`, { rol: 'satici', unvan: 'Kurgu Ltd.' });
  assert.equal(isaret(c), 1);
});

test('GET /api/documents: birden çok durum birlikte süzülür', async () => {
  const say = async (d) => (await get('/api/documents?limit=1&parse_durumu=' + encodeURIComponent(d))).json.total;
  assert.ok(await say('HATALI') > 0);
  assert.equal(await say('SUPHELI,HATALI'), await say('SUPHELI') + await say('HATALI'));
});

test('GET /api/items toplamı tüm sayfaları kapsar; belge ayrıntısı taraf belge sayısını verir', async () => {
  const db = getDb();
  const taraf = Number(db.prepare("INSERT INTO taraflar (unvan) VALUES ('Sayım A.Ş.')").run().lastInsertRowid);
  let id;
  for (const tutar of [100, 250]) {
    id = Number(db.prepare(
      "INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu, satici_id) VALUES ('FATURA', 's.pdf', 'BASARILI', ?)").run(taraf).lastInsertRowid);
    db.prepare("INSERT INTO items (document_id, aciklama, mal_hizmet_tutari) VALUES (?, 'sayımlık kalem', ?)").run(id, tutar);
  }
  const { json } = await get('/api/items?limit=1&q=' + encodeURIComponent('sayımlık'));
  assert.equal(json.data.length, 1);
  assert.deepEqual(json.toplamlar, [{ tur: 'FATURA', para_birimi: 'TRY', adet: 2, tutar: 350 }]);
  assert.equal((await get(`/api/documents/${id}`)).json.satici_belge_sayisi, 2);
});

// --- Kaynak PDF, sıralama, Excel ---

test('GET /api/documents/:id/pdf: yalnız kayıtlı PDF verilir, panel içinde gösterilebilir', async () => {
  const db = getDb();
  const ekle = (kaynak) => Number(db.prepare(
    "INSERT INTO documents (belge_tipi, kaynak_dosya, parse_durumu) VALUES ('FATURA', ?, 'HATALI')").run(kaynak).lastInsertRowid);
  const pdfYolu = path.join(tmpDir, 'kaynak ö.pdf');
  fs.writeFileSync(pdfYolu, '%PDF-1.4 deneme');
  const sahte = path.join(tmpDir, 'sahte.pdf');
  fs.writeFileSync(sahte, 'pdf değil');

  const id = ekle(pdfYolu);
  const res = await fetch(`${base}/api/documents/${id}/pdf`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.match(res.headers.get('content-disposition'), /^inline/);
  assert.equal(await res.text(), '%PDF-1.4 deneme');
  assert.equal((await get(`/api/documents/${id}`)).json.pdf_var, true);

  const yok = ekle(path.join(tmpDir, 'silinmis.pdf'));
  assert.equal((await get(`/api/documents/${yok}/pdf`)).status, 404);
  assert.equal((await get(`/api/documents/${yok}`)).json.pdf_var, false);
  assert.equal((await get(`/api/documents/${ekle('package.json')}/pdf`)).status, 404, 'PDF olmayan dosya verilmez');
  assert.equal((await get(`/api/documents/${ekle(sahte)}/pdf`)).status, 415);
  // Yol panelden değiştirilemez
  assert.equal((await send('PATCH', `/api/documents/${id}`, { kaynak_dosya: 'baska.pdf' })).status, 400);
});

test('sıralama: Türkçe alfabe, boşlar sonda, bilinmeyen alan yok sayılır', async () => {
  const db = getDb();
  for (const unvan of ['Sıra Zeytin', 'Sıra Çınar', 'Sıra Cem', 'Sıra Işık', 'Sıra İpek', 'Sıra Hale', 'Sıra Şule', 'Sıra Su']) {
    db.prepare('INSERT INTO taraflar (unvan) VALUES (?)').run(unvan);
  }
  const adlar = async (ek) => (await get('/api/taraflar?q=' + encodeURIComponent('sıra ') + ek)).json.data.map((t) => t.unvan.slice(5));
  const artan = ['Cem', 'Çınar', 'Hale', 'Işık', 'İpek', 'Su', 'Şule', 'Zeytin'];
  assert.deepEqual(await adlar('&sirala=unvan&yon=artan'), artan);
  assert.deepEqual(await adlar('&sirala=unvan&yon=azalan'), [...artan].reverse());

  for (const yon of ['artan', 'azalan']) {
    const { data } = (await get(`/api/documents?limit=500&sirala=tutar&yon=${yon}`)).json;
    const t = data.map((d) => d.odenecek_tutar);
    const dolu = t.filter((x) => x != null);
    assert.ok(dolu.length > 1 && dolu.length < t.length);
    assert.deepEqual(t.slice(0, dolu.length), [...dolu].sort((a, b) => (yon === 'artan' ? a - b : b - a)));
  }
  const { status } = await get('/api/documents?sirala=' + encodeURIComponent('id; DROP TABLE items') + '&yon=x');
  assert.equal(status, 200);
  assert.equal((await get('/api/documents?sirala=constructor')).status, 200);
  for (const alan of ['tarih', 'satici', 'aciklama', 'miktar', 'birim_fiyat', 'tutar', 'belge_no']) {
    assert.equal((await get(`/api/items?q=kalem&sirala=${alan}&yon=azalan`)).status, 200, alan);
  }
  for (const alan of ['urun', 'satici', 'alis', 'onceki', 'son', 'degisim', 'en_dusuk']) {
    assert.equal((await get(`/api/fiyatlar?sirala=${alan}&yon=azalan`)).status, 200, alan);
  }
});

/** xlsx içindeki bir dosyayı açar (yalnız testte gereken kadar ZIP). */
function zipOku(buf, ad) {
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const boy = buf.readUInt32LE(p + 18);
    const adBoy = buf.readUInt16LE(p + 26);
    const bas = p + 30 + adBoy;
    if (buf.toString('utf8', p + 30, bas) === ad) return require('zlib').inflateRawSync(buf.subarray(bas, bas + boy)).toString('utf8');
    p = bas + boy;
  }
  return null;
}

test('Excel: süzgece uyan tüm kayıtlar; VKN metin, tarih ve tutar sayı, formül metin kalır', async () => {
  const db = getDb();
  const taraf = Number(db.prepare("INSERT INTO taraflar (unvan, vkn_tckn) VALUES ('=1+1 & <Excel> Ltd.', '0123456789')").run().lastInsertRowid);
  for (let i = 0; i < 60; i++) {
    db.prepare("INSERT INTO documents (belge_tipi, belge_no, duzenleme_tarihi, odenecek_tutar, satici_id, kaynak_dosya, parse_durumu) VALUES ('FATURA', ?, '2026-03-01', 1234.5, ?, 'x.pdf', 'BASARILI')").run('XLS' + i, taraf);
  }
  const res = await fetch(`${base}/api/documents/disa-aktar.xlsx?belge_no=XLS&limit=5`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="belgeler-\d{4}-\d\d-\d\d\.xlsx"$/);
  const xml = zipOku(Buffer.from(await res.arrayBuffer()), 'xl/worksheets/sheet1.xml');
  assert.equal(xml.match(/<row /g).length, 61);
  assert.ok(xml.includes('>=1+1 &amp; &lt;Excel&gt; Ltd.</t>'));
  assert.ok(!xml.includes('<f>'));
  assert.ok(xml.includes('>0123456789</t>'));
  assert.ok(xml.includes('<v>46082</v>'), '2026-03-01 Excel gün numarası');
  assert.ok(xml.includes('<v>1234.5</v>'));

  for (const yol of ['/api/items/disa-aktar.xlsx?q=kalem&kar=25', '/api/fiyatlar/disa-aktar.xlsx?kar=25', '/api/taraflar/disa-aktar.xlsx?q=excel']) {
    assert.equal((await fetch(base + yol)).status, 200, yol);
  }
  assert.equal((await fetch(base + '/api/items/disa-aktar.xlsx?q=a')).status, 400);
});

test('elle düzeltilen taraf yeni faturayla geri değişmez, yalnız boş alanı dolar', async () => {
  const db = getDb();
  const id = findOrCreateTaraf(db, { unvan: 'Hatalı Okunan', vkn_tckn: '1111111111', adres: 'Eski' });
  findOrCreateTaraf(db, { unvan: 'Hatalı Okunan 2', vkn_tckn: '1111111111' });
  assert.equal((await get('/api/taraflar?q=1111111111')).json.data[0].unvan, 'Hatalı Okunan 2', 'düzeltilmemiş taraf güncellenir');

  await send('PATCH', `/api/taraflar/${id}`, { unvan: 'Doğru Ad A.Ş.' });
  assert.equal(findOrCreateTaraf(db, { unvan: 'Hatalı Okunan', vkn_tckn: '1111111111', adres: 'Yeni', telefon: '0312' }), id);
  const t = (await get('/api/taraflar?q=1111111111')).json.data[0];
  assert.deepEqual([t.unvan, t.adres, t.telefon], ['Doğru Ad A.Ş.', 'Eski', '0312']);
});
