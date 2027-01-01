'use strict';

// Yeni sürüm denetimi ve baslat.js'in değiştirme/geri alma işi. Gerçek
// kurulum yerine geçici klasör, GitHub yerine yerel sunucu kullanılır.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, fork } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-guncelleme-'));
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
process.env.GUNCELLEME_ADRESI = 'http://127.0.0.1:1/latest';
delete process.env.EFATURA_BASLATICI;

const KOK = path.join(__dirname, '..');
const { degistir, geriAl, toparla, yollar, yaz } = require('../baslat');

let sahte; let yayin; let kok;

before(async () => {
  sahte = http.createServer((req, res) => {
    res.statusCode = yayin ? 200 : 404;
    res.end(JSON.stringify(yayin));
  });
  await new Promise((r) => sahte.listen(0, '127.0.0.1', r));
  process.env.GUNCELLEME_ADRESI = `http://127.0.0.1:${sahte.address().port}/latest`;
});
after(() => {
  sahte.close();
  require('../src/db/db').getDb().close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- Sürüm denetimi ----

const g = () => require('../src/server/guncelleme');
const surumYayinla = (surum, ek = {}) => {
  const origin = new URL(process.env.GUNCELLEME_ADRESI).origin;
  yayin = {
    tag_name: `v${surum}`, html_url: `https://github.com/ornek/depo/releases/tag/v${surum}`,
    assets: [{ name: `efatura-irsaliye-arsivi-${surum}-windows.zip`, url: `${origin}/zip`, size: 10, digest: `sha256:${'a'.repeat(64)}`, ...ek }],
  };
};

test('sürüm karşılaştırması sayısaldır', () => {
  const { yeniMi } = g();
  assert.equal(yeniMi('1.10.0', '1.9.9'), true);
  assert.equal(yeniMi('2.0.0', '1.99.99'), true);
  assert.equal(yeniMi('1.9.0', '1.9.0'), false);
  assert.equal(yeniMi('1.8.9', '1.9.0'), false);
});

test('yalnız paketi hazır, özeti olan ve daha yeni sürüm bildirilir', async () => {
  const { denetle, bilgi } = g();
  surumYayinla('99.0.0');
  await denetle();
  assert.deepEqual(bilgi().yeni, { surum: '99.0.0', sayfa: 'https://github.com/ornek/depo/releases/tag/v99.0.0' });
  for (const [ad, hazirla] of Object.entries({
    'eski sürüm': () => surumYayinla('1.0.0'),
    'özeti yok': () => surumYayinla('99.0.0', { digest: null }),
    'paketi yok': () => surumYayinla('99.0.0', { name: 'baska.zip' }),
    'başka adresten paket': () => surumYayinla('99.0.0', { url: 'https://ornek.invalid/zip' }),
    'sürüm adı bozuk': () => surumYayinla('99.0.0-beta'),
  })) {
    hazirla();
    await denetle();
    assert.equal(bilgi().yeni, null, ad);
  }
});

test('geliştirme kopyasında ya da başlatıcısız çalışırken panelden güncellenmez', async () => {
  const app = require('../src/server/app');
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/guncelleme`;
    const res = await fetch(url, { method: 'POST' });
    assert.equal(res.status, 409);
    assert.ok((await res.json()).error);
    const j = await (await fetch(url)).json();
    assert.equal(j.kurulu, require('../package.json').version);
    assert.equal(j.asama, 'bosta');
  } finally { server.close(); }
});

// ---- Dosya değişimi ----

const koy = (dir, dosyalar) => {
  for (const [ad, icerik] of Object.entries(dosyalar)) {
    fs.mkdirSync(path.dirname(path.join(dir, ad)), { recursive: true });
    fs.writeFileSync(path.join(dir, ad), icerik);
  }
};
const oku = (ad) => { try { return fs.readFileSync(path.join(kok, ad), 'utf8'); } catch { return null; } };
const sonuc = () => JSON.parse(oku('.guncelleme/sonuc.json'));
const ESKI = { 'src/server/app.js': 'eski', 'src/silinen.js': 'eski', 'LICENSE': 'eski', 'data/arsiv.sqlite': 'ARŞİV', '.env': 'AYAR', 'daemon/servis.exe': 'SERVİS', 'belgeler/a.pdf': 'PDF' };
const YENI = { 'src/server/app.js': 'yeni', 'src/eklenen.js': 'yeni', 'LICENSE': 'yeni', 'vendor/arac.txt': 'yeni', 'YENI.md': 'yeni', 'data/arsiv.sqlite': 'BOŞ', '.env': 'BOŞ' };

beforeEach(() => {
  kok = fs.mkdtempSync(path.join(tmpDir, 'kurulum-'));
  koy(kok, { ...ESKI, 'baslat.js': fs.readFileSync(path.join(KOK, 'baslat.js')) });
  koy(yollar(kok).yeni, { ...YENI, 'baslat.js': fs.readFileSync(path.join(KOK, 'baslat.js')) });
  yaz(yollar(kok).durum, JSON.stringify({ asama: 'hazir', surum: '2.0.0', onceki: '1.0.0' }));
});

const eskiHali = () => {
  for (const [ad, icerik] of Object.entries(ESKI)) assert.equal(oku(ad), icerik, ad);
  for (const ad of ['src/eklenen.js', 'vendor/arac.txt', 'YENI.md']) assert.equal(oku(ad), null, ad);
  assert.equal(fs.existsSync(yollar(kok).durum), false);
};

test('değişim program dosyalarını yeniler, veriye dokunmaz', () => {
  degistir(kok);
  for (const ad of ['src/server/app.js', 'src/eklenen.js', 'LICENSE', 'vendor/arac.txt', 'YENI.md']) assert.equal(oku(ad), 'yeni', ad);
  assert.equal(oku('src/silinen.js'), null);
  for (const ad of ['data/arsiv.sqlite', '.env', 'daemon/servis.exe', 'belgeler/a.pdf']) assert.equal(oku(ad), ESKI[ad], ad);
});

test('geri alma eski dosyaları aynen koyar', () => {
  degistir(kok);
  geriAl(kok, 'açılmadı');
  eskiHali();
  assert.equal(sonuc().sonuc, 'geri-alindi');
});

test('değişim hangi adımda kesilirse kesilsin açılışta geri alınır', () => {
  const [rename, temel] = [fs.renameSync, kok];
  let kesilen = 0;
  for (let adim = 1; ; adim++) {
    kok = `${temel}-${adim}`;
    fs.cpSync(temel, kok, { recursive: true });
    let n = 0;
    fs.renameSync = (...a) => { if (++n === adim) throw new Error('elektrik kesildi'); return rename(...a); };
    let kesildi = false;
    try { degistir(kok); } catch { kesildi = true; } finally { fs.renameSync = rename; }
    if (!kesildi) break;
    kesilen++;
    toparla(kok);
    eskiHali();
  }
  assert.ok(kesilen >= 8, `yalnız ${kesilen} adım denendi`);
});

test('geri alma da yarıda kesilirse sonraki açılışta tamamlanır', () => {
  const rename = fs.renameSync;
  let n = 0;
  fs.renameSync = (...a) => { if (++n === 6) throw new Error('kesildi'); return rename(...a); };
  assert.throws(() => degistir(kok));
  n = 4;
  try { assert.throws(() => toparla(kok)); } finally { fs.renameSync = rename; }
  toparla(kok);
  eskiHali();
});

test('kurulmadan kapatılan güncelleme iptal edilir', () => {
  toparla(kok);
  eskiHali();
  assert.equal(sonuc().sonuc, 'iptal');
});

// ---- Başlatıcı, gerçek süreçlerle ----

const SUNUCU = (ad, govde) => `require('fs').appendFileSync(require('path').join(__dirname, '..', '..', 'iz.txt'), '${ad} '); ${govde}`;
const calistir = (...bayrak) => new Promise((r) => {
  const p = spawn(process.execPath, ['baslat.js', ...bayrak], { cwd: kok, stdio: 'ignore' });
  p.on('exit', r);
});
const ACILAN = "process.send({ tur: 'dinliyor' }, () => process.exit(0));";

test('sunucu güncelleme koduyla kapanınca yeni sürüm açılır', async () => {
  koy(yollar(kok).yeni, { 'src/server/app.js': SUNUCU('yeni', ACILAN) });
  // Hazırlığı sunucu yapar; açılıştaki toparlama onu silmesin diye durum sunucudan yazılır.
  const durum = oku('.guncelleme/durum.json');
  fs.rmSync(yollar(kok).durum);
  koy(kok, { 'src/server/app.js': SUNUCU('eski', `require('fs').writeFileSync(${JSON.stringify(yollar(kok).durum)}, ${JSON.stringify(durum)}); process.send({ tur: 'dinliyor' }, () => process.exit(75));`) });
  assert.equal(await calistir(), 0);
  assert.equal(oku('iz.txt'), 'eski yeni ');
  const s = sonuc();
  assert.deepEqual([s.sonuc, s.surum, s.onceki], ['kuruldu', '2.0.0', '1.0.0']);
  assert.equal(fs.existsSync(yollar(kok).eski), false);
});

test('servis kapanınca başlatıcı da sunucu da kapanır', async () => {
  fs.rmSync(yollar(kok).durum);
  koy(kok, { 'src/server/app.js': SUNUCU("' + process.pid + '", "process.on('disconnect', () => process.exit(0)); setInterval(() => {}, 1000);") });
  for (const kapat of [(p) => p.disconnect(), (p) => p.send('shutdown')]) {
    fs.rmSync(path.join(kok, 'iz.txt'), { force: true });
    const p = fork(path.join(kok, 'baslat.js'), [], { cwd: kok, stdio: 'ignore' });
    const bitti = new Promise((r) => p.on('exit', r));
    const bekle = async (kosul) => { for (let i = 0; i < 100; i++) { if (kosul()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
    const acikMi = () => { try { process.kill(Number(oku('iz.txt')), 0); return true; } catch { return false; } };
    assert.ok(await bekle(() => oku('iz.txt') && acikMi()), 'sunucu açılmadı');
    kapat(p);
    assert.equal(await bitti, 0);
    assert.ok(await bekle(() => !acikMi()), 'sunucu arkada açık kaldı');
  }
});

test('.env ayarları okunur, ortam değişkenini ezmez', async () => {
  fs.rmSync(yollar(kok).durum);
  koy(kok, { '.env': 'DENEME_A="dosya#1"\nDENEME_B=dosya\n', 'src/server/app.js': SUNUCU('${process.env.DENEME_A} ${process.env.DENEME_B}', ACILAN).replace("'${", '`${').replace("} '", '} `') });
  process.env.DENEME_B = 'ortam';
  try { assert.equal(await calistir(), 0); } finally { delete process.env.DENEME_B; }
  assert.equal(oku('iz.txt'), 'dosya#1 ortam ');
});

test('yeni sürüm açılmazsa eskisi geri gelir ve çalışır', async () => {
  koy(kok, { 'src/server/app.js': SUNUCU('eski', ACILAN) });
  koy(yollar(kok).yeni, { 'src/server/app.js': SUNUCU('bozuk', "throw new Error('açılmaz');") });
  degistir(kok);
  assert.equal(await calistir(), 0);
  assert.equal(oku('iz.txt'), 'bozuk eski ');
  assert.equal(sonuc().sonuc, 'geri-alindi');
  assert.equal(oku('data/arsiv.sqlite'), 'ARŞİV');
});
