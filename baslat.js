'use strict';

// Programı başlatır ve panelden istenen güncellemeyi uygular.
//
// Sunucu (src/server/app.js) ayrı bir süreçte çalışır. Panelde "Güncelle"ye
// basılınca sunucu yeni sürümü .guncelleme/yeni altına indirip dener ve
// GUNCELLE koduyla kapanır; dosyaları sunucu kapalıyken bu betik değiştirir,
// yeni sürüm açılmazsa eskisini geri koyar. Betik yalnız Node'un kendi
// modüllerini kullanır ve ayrı dosyadır: yarım kalmış değişimi de o toparlar.
//
//   node --experimental-sqlite baslat.js [--tarayici]

const fs = require('node:fs');
const path = require('node:path');
const { fork, execFile } = require('node:child_process');

const GUNCELLE = 75;               // sunucunun "yeni sürüm hazır, değiştir" çıkış kodu
const ACILIS_SURESI = 120_000;     // yeni sürüm bu sürede dinlemeye başlamazsa geri alınır
const DOKUNMA = new Set(['data', 'belgeler', 'daemon', '.guncelleme', '.git', '.env']);

const yollar = (kok) => {
  const d = path.join(kok, '.guncelleme');
  return { d, yeni: path.join(d, 'yeni'), eski: path.join(d, 'eski'), durum: path.join(d, 'durum.json'), sonuc: path.join(d, 'sonuc.json') };
};

function bekle(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/** Virüs tarayıcısı ya da dizinleyici dosyayı kısa süre tutabilir; birkaç saniye yinelenir. */
function israrla(is) {
  for (let i = 0; ; i++) {
    try { return is(); } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code) || i >= 20) throw err;
      bekle(250);
    }
  }
}
const sil = (yol) => fs.rmSync(yol, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Yarım yazılmış dosya kalmasın: önce yanına yazılır, sonra adı değiştirilir. */
function yaz(yol, icerik) {
  fs.mkdirSync(path.dirname(yol), { recursive: true });
  const gecici = `${yol}.tmp`;
  const fd = fs.openSync(gecici, 'w');
  try { fs.writeSync(fd, icerik); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  israrla(() => fs.renameSync(gecici, yol));
}
function oku(yol) { try { return JSON.parse(fs.readFileSync(yol, 'utf8')); } catch { return null; } }
function dosyaKoy(kaynak, hedef) {
  const gecici = `${hedef}.tmp`;
  fs.copyFileSync(kaynak, gecici);
  israrla(() => fs.renameSync(gecici, hedef));
}

/** Yeni sürümün dosyalarını yerine koyar. data, belgeler gibi klasörlere dokunmaz. */
function degistir(kok) {
  const y = yollar(kok);
  const durum = oku(y.durum);
  const klasorMu = (yol) => fs.statSync(yol).isDirectory();
  const ogeler = fs.readdirSync(y.yeni).filter((ad) => !DOKUNMA.has(ad))
    .map((ad) => ({ ad, klasor: klasorMu(path.join(y.yeni, ad)), vardi: fs.existsSync(path.join(kok, ad)) }))
    // Önce klasörler; bu betik en son: yarıda kesilirse toparlayacak olan odur.
    .sort((a, b) => b.klasor - a.klasor || (a.ad === 'baslat.js') - (b.ad === 'baslat.js'));
  sil(y.eski);
  fs.mkdirSync(y.eski, { recursive: true });
  yaz(y.durum, JSON.stringify({ ...durum, asama: 'degisim', ogeler }));
  for (const { ad, klasor, vardi } of ogeler) {
    const [yeni, eski, hedef] = [path.join(y.yeni, ad), path.join(y.eski, ad), path.join(kok, ad)];
    if (klasor) {
      if (vardi) israrla(() => fs.renameSync(hedef, eski));
      israrla(() => fs.renameSync(yeni, hedef));
    } else {
      if (vardi) dosyaKoy(hedef, eski);
      dosyaKoy(yeni, hedef);
    }
  }
  yaz(y.durum, JSON.stringify({ ...durum, asama: 'dogrulama', ogeler }));
}

/** Değişimi geri alır; yarıda kalmış bir geri almayı da tamamlar. */
function geriAl(kok, mesaj) {
  const y = yollar(kok);
  const durum = oku(y.durum);
  for (const { ad, klasor, vardi } of durum.ogeler || []) {
    const [eski, hedef] = [path.join(y.eski, ad), path.join(kok, ad)];
    if (!vardi) sil(hedef);
    else if (fs.existsSync(eski)) {
      if (klasor) { sil(hedef); israrla(() => fs.renameSync(eski, hedef)); } else dosyaKoy(eski, hedef);
    }
  }
  bitir(kok, { sonuc: 'geri-alindi', surum: durum.surum, mesaj });
}

function bitir(kok, sonuc) {
  const y = yollar(kok);
  yaz(y.sonuc, JSON.stringify({ ...sonuc, tarih: new Date().toISOString() }));
  sil(y.durum);
  for (const ad of ['yeni', 'eski', 'deneme', 'paket.zip']) {
    try { sil(path.join(y.d, ad)); } catch { /* sonraki güncellemede silinir */ }
  }
}

/** Açılışta yarım kalmış iş varsa toparlar. */
function toparla(kok) {
  const durum = oku(yollar(kok).durum);
  if (!durum) return;
  if (durum.asama === 'degisim') geriAl(kok, 'Güncelleme yarıda kesildi (bilgisayar kapanmış olabilir); eski sürüme dönüldü.');
  else if (durum.asama === 'hazir') bitir(kok, { sonuc: 'iptal', surum: durum.surum, mesaj: 'Güncelleme tamamlanmadan program kapatıldı.' });
  // 'dogrulama': dosyalar yerinde, yeni sürümün açıldığı aşağıda denetlenir
}

function tarayiciAc() {
  const adres = `http://localhost:${parseInt(process.env.PORT, 10) || 8888}/${process.env.SECRET_PATH || ''}`;
  if (process.platform === 'win32') execFile('explorer.exe', [adres], () => {});
  else console.log(`Tarayıcıda açın: ${adres}`);
}

function calistir(kok, { tarayici = false } = {}) {
  const y = yollar(kok);
  const dogrulama = oku(y.durum)?.asama === 'dogrulama';
  const sunucu = fork(path.join(kok, 'src', 'server', 'app.js'), [], {
    cwd: kok, execArgv: ['--experimental-sqlite'], env: { ...process.env, EFATURA_BASLATICI: '1' },
  });
  let acildi = false;
  let mesgul = false;
  const saat = dogrulama ? setTimeout(() => sunucu.kill(), ACILIS_SURESI) : null;
  sunucu.on('message', (m) => {
    if (m?.tur === 'kapi-dolu') mesgul = true;
    if (m?.tur !== 'dinliyor' || acildi) return;
    acildi = true;
    clearTimeout(saat);
    if (dogrulama) {
      const { surum, onceki } = oku(y.durum);
      bitir(kok, { sonuc: 'kuruldu', surum, onceki });
      console.log(`Güncelleme tamam: ${surum}`);
    }
    if (tarayici) tarayiciAc();
  });
  sunucu.on('exit', (kod) => {
    clearTimeout(saat);
    if (dogrulama && !acildi) {
      console.error('Yeni sürüm açılmadı, eski sürüme dönülüyor.');
      geriAl(kok, 'Yeni sürüm bu bilgisayarda açılmadı; eski sürüme dönüldü.');
      calistir(kok, { tarayici });
    } else if (kod === GUNCELLE && oku(y.durum)?.asama === 'hazir') {
      try { degistir(kok); } catch (err) {
        console.error('Dosyalar değiştirilemedi:', err.message);
        geriAl(kok, `Dosyalar değiştirilemedi (${err.code || err.message}); eski sürüme dönüldü.`);
      }
      calistir(kok);               // panel zaten açık, yeni sekme açılmaz
    } else if (mesgul && tarayici) {
      console.log('Program zaten açık; panel tarayıcıda açılıyor.');
      tarayiciAc();
    } else {
      process.exitCode = kod ?? 1;
    }
  });
}

if (require.main === module) {
  // Ctrl+C sunucuya da ulaşır; onun kapanması beklenir.
  process.on('SIGINT', () => {});
  // Kurulum sihirbazının yazdığı ayarlar; ortam değişkeni varsa o geçerlidir.
  try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* dosya yok */ }
  // Servis kapanınca program arkada açık kalmasın (sunucu da bu süreçle birlikte kapanır).
  if (process.send) {
    process.on('disconnect', () => process.exit(0));
    process.on('message', (m) => { if (m === 'shutdown') process.exit(0); });
  }
  toparla(__dirname);
  calistir(__dirname, { tarayici: process.argv.includes('--tarayici') });
}

module.exports = { degistir, geriAl, toparla, yollar, yaz, GUNCELLE };
