'use strict';

// KDV özeti, cari hesap, irsaliye takibi, ürün eşleştirme, silme ve yedek.
// Geçici veritabanı ve klasörler kullanılır.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-muhasebe-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
delete process.env.COMPANY_VKN;

const app = require('../src/server/app');
const { getDb } = require('../src/db/db');
const { vadeDurumu } = require('../src/server/muhasebe');
const { ublPdf } = require('./fixtures/ubl-pdf');

const BIZ = '1111111111';
let server; let base; let db; let biz; let ted; let mus;

before(async () => {
  db = getDb();
  const taraf = (unvan, vkn) => Number(db.prepare('INSERT INTO taraflar (unvan, vkn_tckn) VALUES (?, ?)').run(unvan, vkn).lastInsertRowid);
  biz = taraf('Kurgu Firma', BIZ); ted = taraf('Örnek Tedarik', '2222222222'); mus = taraf('Deneme Müşteri', '3333333333');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL kilidi */ }
});
beforeEach(async () => {
  for (const t of ['documents', 'odemeler', 'urunler', 'ayarlar']) db.exec(`DELETE FROM ${t}`);
  db.exec('UPDATE taraflar SET vade_gunu = NULL');
  await iste('PUT', '/api/ayarlar', { firma_vkn: BIZ });
});

async function iste(method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}
const al = async (url) => (await iste('GET', url)).json;

let sayac = 0;
/** yon: 'gelen' tedarikçiden, 'giden' müşteriye */
function belge(yon, ek = {}, kalemler = []) {
  const d = {
    belge_tipi: 'FATURA', belge_no: `NO${++sayac}`, duzenleme_tarihi: '2026-03-10', parse_durumu: 'BASARILI', kaynak_dosya: 'x.pdf',
    satici_id: yon === 'gelen' ? ted : biz, alici_id: yon === 'gelen' ? biz : mus, ...ek,
  };
  const k = Object.keys(d);
  const id = Number(db.prepare(`INSERT INTO documents (${k.join(',')}) VALUES (${k.map((x) => ':' + x).join(',')})`).run(d).lastInsertRowid);
  for (const i of kalemler) {
    db.prepare('INSERT INTO items (document_id, aciklama, miktar, birim, net_satir_tutari, mal_hizmet_tutari, kdv_orani, kdv_tutari) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, i.ad ?? 'Ürün', i.miktar ?? 1, i.birim ?? 'Adet', i.net ?? null, i.net ?? null, i.oran ?? null, i.kdv ?? null);
  }
  return id;
}
const tutar = (matrah, kdv, ek = {}) => ({ mal_hizmet_toplam_tutari: matrah, kdv_matrahi: matrah, hesaplanan_kdv_toplam: kdv, vergiler_dahil_toplam_tutar: matrah + kdv, odenecek_tutar: matrah + kdv, ...ek });

test('ayarlar: firma girilmeden KDV ve cari hesaplanmaz; geçersiz VKN reddedilir', async () => {
  await iste('PUT', '/api/ayarlar', { firma_vkn: null });
  assert.equal((await al('/api/kdv')).firma_gerekli, true);
  assert.equal((await al('/api/cari')).firma_gerekli, true);
  assert.equal((await iste('PUT', '/api/ayarlar', { firma_vkn: '123' })).status, 400);
  const r = await iste('PUT', '/api/ayarlar', { firma_vkn: BIZ, varsayilan_vade: 45, cari_baslangic: '2026-01-01' });
  assert.deepEqual([r.json.firmalar, r.json.varsayilan_vade, r.json.cari_baslangic], [[{ vkn: BIZ, unvan: 'Kurgu Firma' }], 45, '2026-01-01']);
});

test('KDV: satış, alış, iadeler ve tevkifat ayrı; oran kırılımı başlığa eşit', async () => {
  belge('giden', tutar(1000, 200), [{ net: 1000, oran: 20, kdv: 200 }]);
  belge('giden', tutar(1000, 200, { tevkifat_tutari: 180, odenecek_tutar: 1020, fatura_tipi: 'TEVKIFAT' }), [{ net: 1000, oran: 20, kdv: 200 }]);
  belge('giden', tutar(100, 10, { fatura_tipi: 'IADE' }), [{ net: 100, oran: 10, kdv: 10 }]); // tedarikçiye iade
  belge('gelen', tutar(600, 81, { tevkifat_tutari: 50 }), [{ net: 100, oran: 1, kdv: 1 }, { net: 200, oran: 10, kdv: 20 }, { net: 300, oran: 20, kdv: 60 }]);
  belge('gelen', tutar(50, 10, { fatura_tipi: 'IADE' }), [{ net: 50, oran: 20, kdv: 10 }]); // müşteriden iade
  const k = await al('/api/kdv');
  assert.equal(k.toplam.hesaplanan, 200 + 20 + 10);
  assert.equal(k.toplam.indirilecek, 81 + 10);
  assert.equal(k.toplam.fark, 139);
  assert.equal(k.toplam.sorumlu, 50);
  const alis = k.oranlar.filter((o) => o.tur === 'alis');
  assert.deepEqual(alis.map((o) => [o.oran, o.matrah, o.kdv]), [[1, 100, 1], [10, 200, 20], [20, 300, 60]]);
  assert.equal(k.aylar.length, 1);
  assert.equal(k.aylar[0].ay, '2026-03');
});

test('KDV: kuruş farkı gruba yazılır, açıklanamayan fark "belirsiz" kalır', async () => {
  belge('gelen', tutar(99.99, 20), [{ net: 33.33, oran: 20, kdv: 6.67 }, { net: 33.33, oran: 20, kdv: 6.67 }, { net: 33.33, oran: 20, kdv: 6.67 }]);
  belge('gelen', tutar(1000, 200), [{ net: 600, oran: 20, kdv: 120 }]);
  const { oranlar, toplam } = await al('/api/kdv');
  assert.deepEqual(oranlar.map((o) => [o.oran, o.matrah, o.kdv]), [[20, 699.99, 140], [null, 400, 80]]);
  assert.equal(toplam.alis.kdv, 220);
});

test('KDV: dövizde kur kullanılır; şüpheli, kursuz ve yinelenen belge sayılmaz ama bildirilir', async () => {
  belge('gelen', tutar(100, 20, { para_birimi: 'USD', doviz_kuru: 40 }));
  belge('gelen', tutar(100, 20, { para_birimi: 'EUR' }));
  belge('gelen', tutar(100, 20, { parse_durumu: 'SUPHELI' }));
  belge('gelen', tutar(100, 20, { belge_no: 'AYNI' }));
  belge('gelen', tutar(100, 20, { belge_no: 'AYNI' }));
  belge('gelen', tutar(100, 20, { belge_tipi: 'IRSALIYE' }));
  belge('gelen', tutar(100, 20, { duzenleme_tarihi: '2026-05-01' }));
  const k = await al('/api/kdv?yil=2026&ay=3');
  assert.deepEqual(k, await al('/api/kdv?baslangic=2026-03-01&bitis=2026-03-31'));
  assert.equal(k.toplam.alis.matrah, 4100);
  assert.equal(k.toplam.alis.kdv, 820);
  assert.deepEqual(k.sayilmayan.map((s) => s.neden).sort(), ['Aynı fatura arşivde iki kez var', 'Döviz kuru eksik (EUR)', 'Gözden geçirilmedi']);
});

test('cari: bakiye yönü, iade, ödeme ve devreden', async () => {
  belge('gelen', tutar(1000, 200));
  belge('giden', tutar(100, 20, { alici_id: ted, fatura_tipi: 'IADE' }));
  belge('giden', tutar(500, 100));
  assert.equal((await iste('POST', `/api/cari/${ted}/odemeler`, { yon: 'ODEME', tarih: '2026-04-01', tutar: '400,50' })).status, 201);
  assert.equal((await iste('POST', `/api/cari/${ted}/odemeler`, { yon: 'DEVIR_BORC', tarih: '2026-01-01', tutar: 50 })).status, 201);
  const o = await iste('POST', `/api/cari/${mus}/odemeler`, { yon: 'TAHSILAT', tarih: '2026-04-01', tutar: 600 });
  const c = await al('/api/cari');
  const bak = Object.fromEntries(c.data.map((x) => [x.id, x.bakiye]));
  assert.equal(bak[ted], 1200 - 120 - 400.5 + 50);
  assert.equal(bak[mus], 0);
  assert.equal(c.toplam.borc, 729.5);
  await iste('DELETE', `/api/cari/odemeler/${o.json.id}`);
  assert.equal((await al('/api/cari')).toplam.alacak, 600);
  for (const g of [{ yon: 'ODEME', tarih: '2026-04-01', tutar: -5 }, { yon: 'X', tarih: '2026-04-01', tutar: 5 }, { yon: 'ODEME', tutar: 5 }]) {
    assert.equal((await iste('POST', `/api/cari/${ted}/odemeler`, g)).status, 400);
  }
});

test('cari: dönem dökümü devir ve yürüyen bakiye verir; başlangıç tarihi öncesi sayılmaz', async () => {
  belge('gelen', tutar(100, 20, { duzenleme_tarihi: '2026-01-05' }));
  belge('gelen', tutar(200, 40, { duzenleme_tarihi: '2026-02-05' }));
  belge('gelen', tutar(300, 60, { duzenleme_tarihi: '2026-03-05' }));
  let e = await al(`/api/cari/${ted}?baslangic=2026-02-01&bitis=2026-02-28`);
  assert.deepEqual([e.devir, e.hareketler.length, e.bakiye, e.toplam.alis, e.toplam.alis_kdv, e.guncel.bakiye], [120, 1, 360, 200, 40, 720]);
  await iste('PUT', '/api/ayarlar', { cari_baslangic: '2026-02-01' });
  e = await al(`/api/cari/${ted}`);
  assert.equal(e.bakiye, 600);
});

test('cari: vade faturadan, yoksa firmanın gününden; ödeme en eski vadeyi kapatır', async () => {
  const h = (tutar, vade) => ({ tutar, vade });
  assert.deepEqual(vadeDurumu([h(100, '2026-01-31'), h(200, '2026-02-28'), h(-150, '2026-02-01')], '2026-02-10'), { bakiye: 150, geciken: 0, en_eski_vade: '2026-02-28' });
  assert.deepEqual(vadeDurumu([h(100, '2026-01-31'), h(200, '2026-02-28'), h(-50, '2026-02-01')], '2026-02-10'), { bakiye: 250, geciken: 50, en_eski_vade: '2026-01-31' });
  belge('gelen', tutar(100, 0, { duzenleme_tarihi: '2026-03-01' }));
  belge('gelen', tutar(100, 0, { duzenleme_tarihi: '2026-03-01', vade_tarihi: '2026-03-02' }));
  const vadeler = async () => (await al(`/api/cari/${ted}`)).hareketler.map((x) => x.vade);
  assert.deepEqual(await vadeler(), ['2026-03-31', '2026-03-02']);
  assert.equal((await iste('PUT', `/api/cari/${ted}/vade`, { vade_gunu: 60 })).status, 200);
  assert.deepEqual(await vadeler(), ['2026-04-30', '2026-03-02']);
  assert.equal(db.prepare('SELECT elle_duzeltildi e FROM taraflar WHERE id = ?').get(ted).e, 0);
  assert.equal((await iste('PUT', `/api/cari/${ted}/vade`, { vade_gunu: -1 })).status, 400);
});

test('cari: avansın vadesi geçmiş sayılmaz; fazla ödemede önce iade faturası açık kalır', () => {
  const avans = { tur: 'ODEME', tarih: '2026-06-01', vade: '2026-06-01', tutar: -50000 };
  assert.deepEqual(vadeDurumu([avans], '2026-07-01'), { bakiye: -50000, geciken: 0, en_eski_vade: null });
  const iade = { tur: 'ALIS_IADE', tarih: '2026-05-01', vade: '2026-05-31', tutar: -30000 };
  assert.deepEqual(vadeDurumu([iade, avans], '2026-07-01'), { bakiye: -80000, geciken: 30000, en_eski_vade: '2026-05-31' });
  const devir = { tur: 'DEVIR_BORC', tarih: '2026-01-01', vade: '2026-01-01', tutar: 10000 };
  assert.equal(vadeDurumu([devir], '2026-07-01').geciken, 10000);
});

test('takvimde olmayan tarih kaydedilmez; eski bozuk kayıt cari ekranını düşürmez', async () => {
  const r = await iste('POST', `/api/cari/${ted}/odemeler`, { yon: 'ODEME', tarih: '2026-02-31', tutar: 10 });
  assert.equal(r.status, 400);
  db.prepare("INSERT INTO documents (belge_tipi, belge_no, duzenleme_tarihi, satici_id, alici_id, odenecek_tutar, kaynak_dosya, parse_durumu) VALUES ('FATURA', 'B1', '2026-13-01', ?, ?, 100, 'b.pdf', 'BASARILI')").run(ted, biz);
  assert.equal((await iste('GET', '/api/cari')).status, 200);
});

test('irsaliye: numarayla kesin, kalemle olası eşleşme; elle bağlama ve takip dışı', async () => {
  const irs = (no, ek, kalemler) => belge('gelen', { belge_tipi: 'IRSALIYE', belge_no: no, ...ek }, kalemler);
  const a = irs('IRS1', {}, [{ ad: 'Vida' }]);
  const b = irs('IRS2', {}, [{ ad: 'Çimento 50 KG', miktar: 10 }]);
  const c = irs('IRS3', {}, [{ ad: 'Boya', miktar: 10 }]);
  belge('gelen', { belge_no: 'F1', irsaliye_nolari: 'IRS1, IRS9' }, [{ ad: 'Boya', miktar: 10 }]);
  belge('gelen', { belge_no: 'F2', duzenleme_tarihi: '2026-03-15' }, [{ ad: 'ÇİMENTO 50KG', miktar: 12 }, { ad: 'Kum' }]);
  belge('gelen', { belge_no: 'F3', duzenleme_tarihi: '2026-06-15' }, [{ ad: 'Boya', miktar: 10 }]);
  const durum = async () => Object.fromEntries((await al('/api/irsaliyeler?durum=tumu')).data.map((i) => [i.id, [i.durum, i.fatura_no]]));
  assert.deepEqual(await durum(), { [a]: ['FATURALI', 'F1'], [b]: ['OLASI', 'F2'], [c]: ['BEKLIYOR', null] });
  const bekleyen = await al('/api/irsaliyeler');
  assert.equal(bekleyen.total, 2);
  assert.ok(bekleyen.data.every((i) => i.gecikti));
  await iste('PUT', `/api/irsaliyeler/${b}/fatura`, { fatura_no: 'F2' });
  await iste('PUT', `/api/irsaliyeler/${c}/fatura`, { fatura_no: '-' });
  assert.deepEqual(await durum(), { [a]: ['FATURALI', 'F1'], [b]: ['FATURALI', 'F2'], [c]: ['TAKIP_DISI', null] });
  assert.equal((await iste('PUT', `/api/irsaliyeler/${c}/fatura`, { fatura_no: null })).json.durum, 'BEKLIYOR');
});

test('ürün eşleştirme: farklı ad ve birim tek üründe, fiyat birime çevrilir, ayrılabilir', async () => {
  belge('gelen', { duzenleme_tarihi: '2026-01-10' }, [{ ad: 'Eldiven Nitril', birim: 'Koli', miktar: 2, net: 240 }]);
  belge('gelen', { duzenleme_tarihi: '2026-02-10' }, [{ ad: 'NİTRİL ELDİVEN M', birim: 'Adet', miktar: 10, net: 110 }]);
  belge('gelen', { duzenleme_tarihi: '2026-02-11', para_birimi: 'USD' }, [{ ad: 'NİTRİL ELDİVEN M', birim: 'Adet', miktar: 1, net: 1 }]);
  let f = await al('/api/fiyatlar');
  assert.equal(f.total, 2);
  const uyeler = f.data.flatMap((o) => o.uyeler).map((u) => ({ anahtar: u.anahtar, katsayi: u.birim === 'Koli' ? 12 : 1 }));
  const r = await iste('POST', '/api/urunler', { ad: 'Nitril eldiven', birim: 'Adet', uyeler });
  assert.equal(r.status, 201);
  f = await al('/api/fiyatlar?q=' + encodeURIComponent('eldiven nitril'));
  assert.equal(f.total, 1);
  const [o] = f.data;
  assert.deepEqual([o.aciklama, o.birim, o.onceki.fiyat, o.son.fiyat, o.degisim_yuzde, o.uyari], ['Nitril eldiven', 'Adet', 10, 11, 10, true]);
  assert.equal((await iste('DELETE', `/api/urunler/${o.urun_id}`)).status, 200);
  assert.equal((await al('/api/fiyatlar')).total, 2);
  assert.equal((await iste('POST', '/api/urunler', { ad: 'x', uyeler: uyeler.slice(0, 1) })).status, 400);
  assert.equal((await iste('POST', '/api/urunler', { ad: 'x', uyeler: [{ ...uyeler[0], katsayi: 0 }, uyeler[1]] })).status, 400);
});

test('kalem arama: alış, satış, iade ve döviz ayrı toplanır, irsaliye toplanmaz', async () => {
  const k = [{ ad: 'arama konusu', net: 100 }];
  belge('gelen', {}, k); belge('giden', {}, k); belge('gelen', { fatura_tipi: 'IADE' }, k);
  belge('gelen', { para_birimi: 'USD' }, k); belge('gelen', { belge_tipi: 'IRSALIYE' }, k);
  const { total, toplamlar } = await al('/api/items?q=arama');
  assert.equal(total, 5);
  assert.deepEqual(toplamlar.map((t) => [t.tur, t.para_birimi, t.adet, t.tutar]),
    [['ALIS', 'TRY', 1, 100], ['ALIS', 'USD', 1, 100], ['SATIS', 'TRY', 1, 100], ['SATIS_IADE', 'TRY', 1, 100], ['IRSALIYE', null, 1, null]]);
});

test('belge: yeni alanlar düzenlenir, para birimi koda çevrilir, geçersiz kur reddedilir', async () => {
  const id = belge('gelen', tutar(100, 20, { odenecek_tutar: 102 }), [{ net: 100, oran: 20, kdv: 20 }]);
  assert.equal((await iste('PATCH', `/api/documents/${id}`, { para_birimi: '$', doviz_kuru: '34,5', tevkifat_tutari: '18', vade_tarihi: '2026-04-01' })).status, 200);
  const d = await al(`/api/documents/${id}`);
  assert.deepEqual([d.para_birimi, d.doviz_kuru, d.tevkifat_tutari, d.vade_tarihi], ['USD', 34.5, 18, '2026-04-01']);
  assert.equal((await iste('PATCH', `/api/documents/${id}`, { doviz_kuru: 0 })).status, 400);
  assert.equal((await iste('POST', `/api/documents/${id}/revalidate`)).json.notlar.filter((n) => /Ödenecek/.test(n)).length, 0);
});

test('belge silme: yüklenmiş PDF taşınır; ortak ya da yükleme klasörü dışındaki PDF kalır', async () => {
  fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });
  const ortak = path.join(process.env.UPLOAD_DIR, 'ortak.pdf');
  const dis = path.join(tmpDir, 'dis.pdf');
  for (const y of [ortak, dis]) fs.writeFileSync(y, '%PDF-1.4');
  const a = belge('gelen', { kaynak_dosya: ortak }); const b = belge('gelen', { kaynak_dosya: ortak }); const c = belge('gelen', { kaynak_dosya: dis });
  assert.equal((await iste('DELETE', `/api/documents/${a}`)).json.pdf_tasindi, false);
  assert.ok(fs.existsSync(ortak));
  assert.equal((await iste('DELETE', `/api/documents/${b}`)).json.pdf_tasindi, true);
  assert.ok(!fs.existsSync(ortak));
  const silinen = path.join(tmpDir, 'silinenler');
  const [ad] = fs.readdirSync(silinen);
  assert.match(ad, /-ortak\.pdf$/);
  await iste('DELETE', `/api/documents/${c}`);
  assert.ok(fs.existsSync(dis));
  // 30 günü dolan kalıcı silinir, dolmayan kalır
  const eski = path.join(silinen, '1-eski.pdf');
  fs.writeFileSync(eski, 'x');
  fs.utimesSync(eski, new Date(Date.now() - 31 * 864e5), new Date(Date.now() - 31 * 864e5));
  require('../src/server/kaynakPdf').silinenleriTemizle();
  assert.deepEqual(fs.readdirSync(silinen), [ad]);
});

test('yeniden yükleme: eski kopyanın PDF\'i kalmaz, elle bağlanan fatura korunur', async (t) => {
  const pdf = ublPdf({ ettn: 'c1b2c3d4-e5f6-47a8-9b0c-d1e2f3a4b5c6', belgeNo: 'KRG2026000000001' });
  const yukle = async () => (await fetch(`${base}/api/upload?filename=yinele.pdf`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: pdf })).json();
  const ilk = await yukle();
  if (ilk.kaynak !== 'xml') return t.skip('pdfdetach (poppler) yok');
  db.exec("UPDATE documents SET fatura_no = 'BAGLI'");
  await yukle();
  const kalan = db.prepare('SELECT fatura_no, para_birimi FROM documents').all();
  assert.equal(kalan.length, 1);
  assert.equal(kalan[0].fatura_no, 'BAGLI');
  assert.equal(fs.readdirSync(process.env.UPLOAD_DIR).filter((f) => f.startsWith('yinele')).length, 1);
});

test('yedek: PDF\'ler de kopyalanır, ikinci çalışmada yalnız yeniler, eksik PDF bildirilir', () => {
  fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });
  const yol = path.join(process.env.UPLOAD_DIR, 'yedeklik.pdf');
  const dis = path.join(tmpDir, 'disarida.pdf');
  fs.writeFileSync(yol, '%PDF-1'); fs.writeFileSync(dis, '%PDF-2');
  belge('gelen', { kaynak_dosya: yol }); belge('gelen', { kaynak_dosya: dis });
  const hedef = path.join(tmpDir, 'yedek');
  const betik = path.join(__dirname, '..', 'scripts', 'yedek-al.js');
  const env = { ...process.env, BACKUP_DIR: hedef };
  assert.match(execFileSync(process.execPath, ['--experimental-sqlite', betik], { env, encoding: 'utf8' }), /2 yeni kopyalandı/);
  assert.ok(fs.existsSync(path.join(hedef, 'pdf', 'yuklenen', 'yedeklik.pdf')));
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(hedef, 'pdf', 'eslesme.json'), 'utf8'))).length, 2);
  belge('gelen', { kaynak_dosya: path.join(tmpDir, 'yok.pdf') });
  const r = spawnSync(process.execPath, ['--experimental-sqlite', betik], { env, encoding: 'utf8' });
  assert.match(r.stdout, /0 yeni kopyalandı/);
  assert.match(r.stderr, /1 PDF yedeklenemedi/);
  assert.equal(r.status, 2);
});

test('Excel uçları ve boş arşiv hata vermez', async () => {
  for (let tur = 0; tur < 2; tur++) {
    for (const u of ['kdv', 'cari', `cari/${ted}`, 'irsaliyeler', 'fiyatlar', 'documents']) {
      const r = await fetch(`${base}/api/${u}/disa-aktar.xlsx`);
      assert.equal(r.status, 200, u);
      assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 2).toString(), 'PK');
    }
    belge('gelen', tutar(100, 20), [{ net: 100, oran: 20, kdv: 20 }]);
    belge('gelen', { belge_tipi: 'IRSALIYE', duzenleme_tarihi: null });
  }
});
