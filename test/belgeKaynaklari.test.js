'use strict';

// XML ve zip yükleme, iptal işareti, firma birleştirme, klasörden fiş alma.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-kaynak-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
for (const k of ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY', 'GLM_API_KEY', 'ZHIPU_API_KEY', 'ENABLE_LLM_AUTO_PARSER', 'COMPANY_VKN']) delete process.env[k];

// "metin" adlı PDF'lerin metin katmanı örnek faturadır; kalan her şey gerçektir.
const pdfMetni = require('../src/ingest/pdfMetni');
const METIN = fs.readFileSync(path.join(__dirname, 'fixtures', 'genel_01_gib_satir_iskonto_sample.txt'), 'utf8');
for (const ad of ['pdfToText', 'pdfToTextRaw']) {
  const asil = pdfMetni[ad];
  pdfMetni[ad] = async (yol, ...a) => (/^metin/.test(path.basename(yol)) ? METIN : asil(yol, ...a));
}

const app = require('../src/server/app');
const { getDb } = require('../src/db/db');
const { zip } = require('../src/server/xlsx');
const { zipAc } = require('../src/ingest/zipAc');
const { upsertDocument, saveError } = require('../src/ingest/belgeAktar');
const { ublPdf, ublXml } = require('./fixtures/ubl-pdf');

const SATICI = '1234567890';
const F1 = { ettn: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', belgeNo: 'KRG2026000000001' };
const F2 = { ettn: 'a1b2c3d4-e5f6-47a8-9b0c-d1e2f3a4b5c6', belgeNo: 'KRG2026000000002' };
const xml = (f) => Buffer.from(ublXml(f));
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('kurgu')]);

const db = getDb();
let server; let base;
before(async () => {
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL kilidi */ }
});
beforeEach(() => {
  for (const t of ['documents', 'odemeler', 'ayarlar', 'taraflar', 'islenen_fotograflar']) db.exec(`DELETE FROM ${t}`);
  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

async function iste(method, url, body) {
  const ham = Buffer.isBuffer(body);
  const res = await fetch(base + url, {
    method, headers: { 'Content-Type': ham ? 'application/octet-stream' : 'application/json' }, body: ham || body === undefined ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const al = async (url) => (await iste('GET', url)).json;
const yukle = (ad, govde, ek = '') => iste('POST', `/api/upload?filename=${encodeURIComponent(ad)}${ek}`, govde);
const say = (tablo = 'documents') => db.prepare(`SELECT COUNT(*) AS n FROM ${tablo}`).get().n;
const yuklenenler = () => fs.readdirSync(process.env.UPLOAD_DIR);

// --- XML ---

test('XML dosyası: alanlar okunur, yineleme olmaz, dosya indirilir', async () => {
  const { status, json } = await yukle('fatura.xml', xml(F1));
  assert.equal(status, 200, JSON.stringify(json));
  assert.equal(json.durum, 'BASARILI', json.mesaj);
  const d = await al(`/api/documents/${json.document_id}`);
  assert.deepEqual([d.belge_no, d.ettn, d.satici_vkn_tckn, d.odenecek_tutar, d.items.length], [F1.belgeNo, F1.ettn, SATICI, 1200, 1]);
  assert.deepEqual([d.pdf_var, d.kaynak_xml], [false, true]);
  const dosya = await fetch(`${base}/api/documents/${d.id}/pdf`);
  assert.match(dosya.headers.get('content-disposition'), /^attachment/);
  assert.deepEqual(Buffer.from(await dosya.arrayBuffer()), xml(F1));
  assert.equal((await yukle('kopya.xml', xml(F1))).json.document_id, d.id);
  assert.equal(say(), 1);
  assert.equal(yuklenenler().length, 1);
});

test('zarf içindeki faturaların hepsi okunur; Windows-1254 yazılmış XML bozulmaz', async () => {
  const govde = (f) => ublXml(f).replace(/<\?xml.*?\?>/, '');
  const zarf = `<?xml version="1.0" encoding="windows-1254"?><sh:StandardBusinessDocument xmlns:sh="x"><ElementList>${govde(F1)}${govde(F2)}</ElementList></sh:StandardBusinessDocument>`;
  const LATIN5 = { Ş: 0xde, ş: 0xfe, ı: 0xfd, İ: 0xdd, ğ: 0xf0, Ğ: 0xd0 };
  const { json } = await yukle('zarf.xml', Buffer.from([...zarf].map((c) => LATIN5[c] ?? c.charCodeAt(0))));
  assert.equal(json.belgeler.length, 2, JSON.stringify(json));
  assert.equal((await al(`/api/documents/${json.belgeler[1].document_id}`)).satici_unvan, 'Kurgu Yazılım A.Ş.');
});

test('fatura olmayan XML kaydedilmez', async () => {
  const { status, json } = await yukle('yanit.xml', Buffer.from('<?xml version="1.0"?><ApplicationResponse><ID>1</ID></ApplicationResponse>'));
  assert.equal(status, 422);
  assert.match(json.mesaj, /e-Fatura ya da e-İrsaliye değil/);
  assert.equal(say(), 0);
  assert.equal(yuklenenler().length, 0);
});

test('aynı faturanın XML\'i ve PDF\'i tek kayıt olur, PDF görüntü olarak kalır', async (t) => {
  for (const sira of [['a.xml', 'a.pdf'], ['a.pdf', 'a.xml']]) {
    db.exec('DELETE FROM documents');
    let son;
    for (const ad of sira) son = (await yukle(ad, ad.endsWith('xml') ? xml(F1) : ublPdf(F1))).json;
    if (son.durum === 'TANINMAYAN' || son.durum === 'HATALI') return t.skip('pdfdetach (poppler) yok');
    assert.equal(say(), 1, sira.join());
    const d = await al(`/api/documents/${son.document_id}`);
    assert.equal(d.pdf_var, true, sira.join());
  }
});

test('metinden okunan PDF, XML\'den gelen değerleri değiştirmez; XML, PDF\'ten okunanı düzeltir', async () => {
  const ettn = METIN.match(/ETTN: (\S+)/)[1];
  const fatura = xml({ ettn, belgeNo: 'ABC2026000000001' });
  for (const sira of [['a.xml', 'metin.pdf'], ['metin.pdf', 'a.xml'], ['a.zip']]) {
    db.exec('DELETE FROM documents');
    const idler = new Set();
    for (const ad of sira) {
      const govde = { xml: fatura, pdf: Buffer.from('%PDF-1.4 metin'), zip: zip([['metin.pdf', '%PDF-1.4 metin'], ['a.xml', fatura]]) }[ad.split('.')[1]];
      const { status, json } = await yukle(ad, govde);
      assert.equal(status, 200, JSON.stringify(json));
      json.belgeler.forEach((b) => idler.add(b.document_id));
    }
    assert.equal(idler.size, 1, sira.join());
    const d = await al(`/api/documents/${[...idler][0]}`);
    assert.deepEqual([d.odenecek_tutar, d.satici_unvan, d.pdf_var], [1200, 'Kurgu Yazılım A.Ş.', true], sira.join());
    assert.match(d.kaynak_dosya, /metin.*\.pdf$/);
    assert.match(d.parse_notu, /UBL XML dosyası/);
  }
});

// --- Zip ---

test('zip: XML ve PDF birlikte, iç zip açılır, diğer dosyalar atlanır', async () => {
  const ic = zip([['fatura2.xml', xml(F2)]]);
  const { status, json } = await yukle('toplu.zip', zip([['2026/fatura1.xml', xml(F1)], ['gorunum.html', Buffer.from('<html></html>')], ['logo.jpg', JPG], ['ic.zip', ic]]));
  assert.equal(status, 200, JSON.stringify(json));
  assert.deepEqual(json.belgeler.map((b) => [b.dosya, b.durum, b.belge_no]), [['fatura1.xml', 'BASARILI', F1.belgeNo], ['fatura2.xml', 'BASARILI', F2.belgeNo]]);
  assert.equal(json.atlanan_dosya, 2);
  assert.equal(yuklenenler().length, 2);
});

test('zip: bozuk, parolalı, şişirilmiş ya da belgesiz ise anlaşılır hata', async () => {
  const iyi = zip([['a.xml', xml(F1)]]);
  const parolali = Buffer.from(iyi);
  parolali[parolali.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 8] |= 1;
  for (const [veri, ileti] of [[iyi.subarray(0, 200), /bozuk/], [parolali, /parolalı/], [zip([['a.txt', Buffer.from('x')]]), /yok/]]) {
    const { status, json } = await yukle('x.zip', veri);
    assert.equal(status, 400);
    assert.match(json.error, ileti);
  }
  const sifir = zip([['a.bin', Buffer.alloc(200 * 1024 * 1024)]]);
  assert.throws(() => zipAc(zip([['1.zip', sifir], ['2.zip', sifir]])), /çok büyük/);
  assert.equal(say(), 0);
});

// --- Eski kayıtlar ---

test('önceki sürümde yüklenmiş ETTN\'siz fatura yeniden yüklenince yinelenmez', async () => {
  const f = { ettn: '', belgeNo: 'KRG2026000000077' };
  const id = (await yukle('eski.xml', xml(f))).json.document_id;
  db.exec('UPDATE documents SET dosya_ozeti = NULL, dosya_sirasi = NULL');
  assert.equal((await yukle('eski.xml', xml(f))).json.document_id, id);
  assert.equal(say(), 1);
});

test('okunmuş dosya bu kez okunamazsa fazladan Hatalı kayıt açılmaz', () => {
  const id = upsertDocument(db, { belge_tipi: 'FIS', belge_no: '1', kaynak_dosya: 'a.jpg', dosya_ozeti: 'h1', dosya_sirasi: 0 }, []);
  assert.equal(saveError(db, 'b.jpg', 'yanıt yok', { dosya_ozeti: 'h1' }), id);
  assert.equal(say(), 1);
  assert.notEqual(saveError(db, 'c.jpg', 'yanıt yok', { dosya_ozeti: 'h2' }), id);
});

// --- İptal ---

test('iptal edilen fatura hiçbir hesaba girmez, yeniden yüklenince işareti kalır', async () => {
  const id = (await yukle('a.xml', xml(F1))).json.document_id;
  await yukle('b.xml', xml(F2));
  await iste('PUT', '/api/ayarlar', { firma_vkn: SATICI });
  const hesap = async () => [
    (await al('/api/kdv')).toplam.hesaplanan,
    (await al('/api/items?q=deneme')).toplamlar.filter((t) => t.tutar !== null).reduce((t, x) => t + x.tutar, 0),
    (await al('/api/cari')).data?.[0]?.bakiye,
  ];
  const [kdv, kalem, cari] = await hesap();
  assert.deepEqual([kdv, kalem], [400, 2000]);
  assert.equal((await iste('PUT', `/api/documents/${id}/iptal`, { iptal: true })).status, 200);
  assert.deepEqual(await hesap(), [200, 1000, cari / 2]);
  await yukle('a.xml', xml(F1));
  assert.deepEqual(await hesap(), [200, 1000, cari / 2]);
  assert.deepEqual((await al('/api/documents?parse_durumu=IPTAL')).data.map((d) => d.id), [id]);
  await iste('PUT', `/api/documents/${id}/iptal`, { iptal: false });
  assert.deepEqual(await hesap(), [kdv, kalem, cari]);
  assert.equal((await iste('PUT', `/api/documents/${id}/iptal`, { iptal: 'evet' })).status, 400);
  assert.equal((await iste('PUT', '/api/documents/999999/iptal', { iptal: true })).status, 404);
});

// --- Firma birleştirme ---

test('firma birleştirme: belge ve ödemeler taşınır, yeniden aktarım geri ayırmaz', async () => {
  const belge = (ek) => ({ belge_tipi: 'FATURA', satici_unvan: 'Örnek Ltd', alici_unvan: 'Alıcı', alici_vkn_tckn: '1111111111', kaynak_dosya: 'x.pdf', ...ek });
  const a = belge({ belge_no: 'A', ettn: 'e1', satici_vkn_tckn: '2222222222' });
  const b = belge({ belge_no: 'B', ettn: 'e2', satici_unvan: 'ÖRNEK LİMİTED' });
  const ida = upsertDocument(db, a, []); const idb = upsertDocument(db, b, []);
  const satici = (id) => db.prepare('SELECT satici_id AS s, alici_id AS a FROM documents WHERE id = ?').get(id);
  const [vknli, vknsiz, alici] = [satici(ida).s, satici(idb).s, satici(ida).a];
  assert.notEqual(vknli, vknsiz);
  db.prepare("INSERT INTO odemeler (taraf_id, yon, tarih, tutar) VALUES (?, 'ODEME', '2026-06-10', 5)").run(vknli);

  const birlestir = (hedef_id, kaynak_idler) => iste('POST', '/api/taraflar/birlestir', { hedef_id, kaynak_idler });
  assert.equal((await birlestir(vknsiz, [vknsiz])).status, 400);
  assert.equal((await birlestir(vknsiz, [999999])).status, 404);
  assert.equal((await birlestir(vknsiz, [alici])).status, 409, 'aynı belgenin alıcısı ve satıcısı birleşemez');
  const { status, json } = await birlestir(vknsiz, [vknli]);
  assert.equal(status, 200, JSON.stringify(json));
  assert.deepEqual([json.unvan, json.vkn_tckn], ['ÖRNEK LİMİTED', '2222222222']);
  assert.equal(db.prepare('SELECT taraf_id FROM odemeler').get().taraf_id, vknsiz);
  upsertDocument(db, a, []); upsertDocument(db, b, []);
  assert.deepEqual([satici(ida).s, satici(idb).s, say('taraflar')], [vknsiz, vknsiz, 2]);
});

// --- Klasörden fiş ---

test('klasörden aktarma: yalnız "Fişler" klasöründeki fotoğraf gider, bir kez gider', async () => {
  const kok = path.join(tmpDir, 'belgeler');
  fs.mkdirSync(path.join(kok, 'FİŞLER', '2026'), { recursive: true });
  fs.writeFileSync(path.join(kok, 'fatura.xml'), xml(F1));
  fs.writeFileSync(path.join(kok, 'tatil.jpg'), JPG);
  const fisler = ['1', '2', '3', '4', '5'].map((n) => path.join(kok, 'FİŞLER', '2026', `${n}.jpg`));
  fisler.forEach((f) => fs.writeFileSync(f, Buffer.concat([JPG, Buffer.from(f)])));

  let istek = 0; let calisiyor = false;
  const yapayZeka = http.createServer((req, res) => {
    req.resume().on('end', () => {
      istek++;
      if (!calisiyor) { res.writeHead(401); return res.end('{}'); }
      const fis = { tur: 'FIS', isyeri_adi: 'MARKET', belge_no: String(istek), tarih: '2026-03-10', kalemler: [{ aciklama: 'Ekmek', kdv_orani: 1, tutar: 20.2 }], kdv_toplam: 0.2, toplam: 20.2, belirsiz_alanlar: [] };
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(fis) } }] }));
    });
  });
  await new Promise((r) => { yapayZeka.listen(0, '127.0.0.1', r); });
  const env = { ...process.env, DB_PATH: path.join(tmpDir, 'klasor.sqlite'), LLM_PROVIDER: 'openai-compatible', LLM_MODEL: 'kurgu', LLM_API_KEY: 'x', LLM_BASE_URL: `http://127.0.0.1:${yapayZeka.address().port}` };
  const aktar = (ortam = env, ...ek) => new Promise((r, x) => {
    execFile(process.execPath, ['--experimental-sqlite', path.join(__dirname, '..', 'src/ingest/topluAktar.js'), '--dir', kok, ...ek], { env: ortam }, (e, out) => (e ? x(e) : r(out)));
  });
  try {
    assert.match(await aktar(env, '--dry-run'), /5 fiş fotoğrafı denemede/);
    assert.match(await aktar({ ...env, LLM_PROVIDER: '', LLM_MODEL: '', LLM_API_KEY: '', LLM_BASE_URL: '' }), /anahtarı tanımlı değil/);
    assert.equal(istek, 0);
    assert.match(await aktar(), /kalan 2 fotoğraf sonraki/);
    calisiyor = true; istek = 0;
    assert.match(await aktar(), /BAŞARILI {3}: 6/);
    assert.equal(istek, 5);
    assert.match(await aktar(), /5 fiş fotoğrafı daha önce okunmuş/);
    assert.equal(istek, 5);
  } finally { yapayZeka.close(); }
});
