'use strict';

// Yeni sürüm denetimi ve panelden güncelleme. Sürümler GitHub'dan okunur;
// istekte kurulumla ilgili hiçbir bilgi gönderilmez. Dosyaları değiştirme ve
// gerekirse geri alma işi baslat.js'tedir.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { yollar, yaz, GUNCELLE } = require('../../baslat');

const KOK = path.join(__dirname, '..', '..');
const KURULU = require('../../package.json').version;
// Depo adı ya da sahibi değişse de numarası değişmez.
const ADRES = process.env.GUNCELLEME_ADRESI || 'https://api.github.com/repositories/1285366306/releases/latest';
const EN_BUYUK = 300 * 1024 * 1024;
const BASLIK = { 'User-Agent': 'efatura-arsivi', 'X-GitHub-Api-Version': '2022-11-28' };

const durum = { yeni: null, asama: 'bosta', yuzde: null, hata: null };
let yayin = null;                  // kurulabilir en son sürüm

function yeniMi(a, b) {
  const [x, y] = [a, b].map((s) => s.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Son sürümü sorar. Ağ yoksa sessizce vazgeçer; sonraki denetimde yeniden bakılır. */
async function denetle() {
  const res = await fetch(ADRES, { headers: { ...BASLIK, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw Object.assign(new Error(`Sürüm bilgisi alınamadı (${res.status})`), { yanitVar: true });
  const j = await res.json();
  const surum = (/^v(\d+\.\d+\.\d+)$/.exec(j.tag_name || '') || [])[1];
  const dosya = (j.assets || []).find((a) => a.name === `efatura-irsaliye-arsivi-${surum}-windows.zip`);
  const ozet = (/^sha256:([0-9a-f]{64})$/.exec(dosya?.digest || '') || [])[1];
  // Paketi henüz yüklenmemiş (derleniyor) sürüm yok sayılır.
  if (!surum || !ozet || !yeniMi(surum, KURULU) || new URL(dosya.url).origin !== new URL(ADRES).origin) {
    yayin = null;
    durum.yeni = null;
    return;
  }
  yayin = { surum, url: dosya.url, ozet, boyut: dosya.size };
  durum.yeni = { surum, sayfa: /^https:\/\/github\.com\//.test(j.html_url) ? j.html_url : null };
}

/** Açılışta bir kez, sonra saatte bir; ağ yoksa dakikada bir. GitHub reddederse (istek sınırı) saatlik sıra beklenir. */
function izle() {
  if (process.env.GUNCELLEME_KAPALI) return;
  const bak = async () => {
    let sonraki = 3600_000;
    // Güncelleme sürerken bakılmaz: indirilen paketin bilgisi değişmesin.
    try { if (durum.asama === 'bosta') await denetle(); } catch (err) { if (!err.yanitVar) sonraki = 60_000; }
    setTimeout(bak, sonraki).unref();
  };
  bak();
}

/** Panelden güncellenemiyorsa nedeni; güncellenebiliyorsa null. */
function engel() {
  if (fs.existsSync(path.join(KOK, '.git'))) return 'Bu klasör bir geliştirme kopyası.';
  if (process.platform !== 'win32') return 'Panelden güncelleme yalnız Windows paketinde çalışır.';
  if (!process.env.EFATURA_BASLATICI || !process.send) return 'Program BASLAT.bat ya da servis ile başlatılmamış.';
  return null;
}

function bilgi() {
  let son = null;
  try { son = JSON.parse(fs.readFileSync(yollar(KOK).sonuc, 'utf8')); } catch { /* hiç güncellenmemiş */ }
  return { kurulu: KURULU, ...durum, engel: durum.yeni ? engel() : null, son };
}

async function indir(hedef) {
  const res = await fetch(yayin.url, { headers: { ...BASLIK, Accept: 'application/octet-stream' }, signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok) throw new Error(`Paket indirilemedi (${res.status})`);
  const ozet = createHash('sha256');
  const fd = fs.openSync(hedef, 'w');
  let alinan = 0;
  try {
    for await (const parca of res.body) {
      alinan += parca.length;
      if (alinan > EN_BUYUK) throw new Error('Paket beklenenden büyük');
      ozet.update(parca);
      fs.writeSync(fd, parca);
      durum.yuzde = yayin.boyut ? Math.min(100, Math.round((alinan / yayin.boyut) * 100)) : null;
    }
  } finally { fs.closeSync(fd); }
  if (ozet.digest('hex') !== yayin.ozet) throw new Error('İndirilen paket bozuk (özeti tutmuyor)');
}

const bosKapi = () => new Promise((tamam, olmadi) => {
  const s = net.createServer().once('error', olmadi).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => tamam(port)); });
});

/** Yeni sürümü veritabanının kopyasıyla açar; gerçek arşive dokunmadan çalıştığını görür. */
async function dene(klasor, dbKopyasi, denemeDir, beklenen) {
  const port = await bosKapi();
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: dbKopyasi, UPLOAD_DIR: path.join(denemeDir, 'uploads'),
    EXTRACTORS_DIR: path.join(denemeDir, 'extractors'), GUNCELLEME_KAPALI: '1',
  };
  for (const ad of ['PANEL_USER', 'PANEL_PASS', 'SECRET_PATH', 'EFATURA_BASLATICI', 'NODE_CHANNEL_FD']) delete env[ad];
  const p = spawn(process.execPath, ['--experimental-sqlite', path.join(klasor, 'src', 'server', 'app.js')], { cwd: klasor, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let hata = '';
  p.stderr.on('data', (x) => { hata = (hata + x).slice(-4000); });
  const bitti = new Promise((r) => { p.once('exit', r); p.once('error', r); });
  try {
    for (const son = Date.now() + 120_000; Date.now() < son;) {
      if (p.exitCode !== null) break;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/documents?limit=1`, { signal: AbortSignal.timeout(5000) });
        const j = await res.json();
        const sayfa = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
        if (res.ok && sayfa.ok && j.total === beklenen) return;
        throw Object.assign(new Error('beklenmeyen yanıt'), { kesin: res.ok });
      } catch (err) {
        if (err.kesin) { hata = err.message; break; }
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    console.error('Yeni sürüm denemesi:', hata);
    throw new Error('Yeni sürüm bu bilgisayarda çalışmadı, kurulmadı');
  } finally {
    p.kill();
    await bitti;
  }
}

/** Veritabanının yedeğini alır (son üçü tutulur). */
function yedekle(db) {
  const dir = path.join(path.dirname(path.resolve(process.env.DB_PATH || path.join(KOK, 'data', 'arsiv.sqlite'))), 'guncelleme-yedekleri');
  fs.mkdirSync(dir, { recursive: true });
  const ad = `arsiv-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-surum-${KURULU}.sqlite`;
  const yol = path.join(dir, ad);
  fs.rmSync(yol, { force: true });
  db.exec(`VACUUM INTO '${yol.replace(/'/g, "''")}'`);
  for (const eski of fs.readdirSync(dir).filter((f) => /^arsiv-.*\.sqlite$/.test(f)).sort().reverse().slice(3)) fs.rmSync(path.join(dir, eski));
  return yol;
}

/** İndirir, doğrular, dener; sonunda programı güncelleme koduyla kapatır. */
async function guncelle(db, kapat) {
  const y = yollar(KOK);
  const deneme = path.join(y.d, 'deneme');
  const zip = path.join(y.d, 'paket.zip');
  Object.assign(durum, { asama: 'indiriliyor', yuzde: 0, hata: null });
  try {
    await denetle();
    if (!yayin) throw new Error('Kurulacak yeni sürüm yok');
    const { surum } = yayin;
    for (const yol of [y.yeni, deneme, zip, y.durum]) fs.rmSync(yol, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    for (const yol of [y.yeni, deneme]) fs.mkdirSync(yol, { recursive: true });
    await indir(zip);

    Object.assign(durum, { asama: 'deneniyor', yuzde: null });
    await promisify(execFile)(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', y.yeni, '--strip-components=1'], { windowsHide: true });
    const paket = JSON.parse(fs.readFileSync(path.join(y.yeni, 'package.json'), 'utf8'));
    if (paket.version !== surum || !fs.existsSync(path.join(y.yeni, 'baslat.js'))) throw new Error('Paketin içeriği beklenen sürümle uyuşmuyor');
    const kopya = path.join(deneme, 'arsiv.sqlite');
    fs.copyFileSync(yedekle(db), kopya);
    await dene(y.yeni, kopya, deneme, db.prepare('SELECT COUNT(*) n FROM documents').get().n);

    yaz(y.durum, JSON.stringify({ asama: 'hazir', surum, onceki: KURULU }));
    durum.asama = 'yeniden-basliyor';
    kapat(GUNCELLE);
  } catch (err) {
    console.error(`[${new Date().toISOString()}] Güncelleme:`, err);
    const mesaj = ['EPERM', 'EACCES'].includes(err.code) ? 'Program klasörüne yazılamıyor. Programı yönetici olarak açıp yeniden deneyin.'
      : err.name === 'TimeoutError' || err.message === 'fetch failed' ? 'İnternete ulaşılamadı. Bağlantıyı denetleyip yeniden deneyin.' : err.message;
    Object.assign(durum, { asama: 'bosta', yuzde: null, hata: `${mesaj}. Eski sürüm çalışmaya devam ediyor.`.replace('..', '.') });
  }
}

module.exports = { izle, bilgi, engel, guncelle, denetle, yeniMi, calisiyorMu: () => durum.asama !== 'bosta' };
