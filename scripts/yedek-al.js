'use strict';

// SQLite veritabanının tutarlı bir anlık görüntüsünü (snapshot) ve belgelerin
// kaynak PDF'lerini OneDrive klasörüne yazar. Canlı .sqlite dosyasını doğrudan kopyalamak/senkronlamak
// WAL modunda güvenli DEĞİLDİR (verinin bir kısmı -wal dosyasındadır ve yazma
// sırasında alınan kopya bozuk olabilir); VACUUM INTO ise SQLite'ın kendi
// mekanizmasıyla tek dosyalık tutarlı bir kopya üretir.
//
// Kullanım: npm run yedek
//   BACKUP_DIR  → hedef klasör (varsayılan: %OneDrive%\EFaturaArsivYedek)
//   BACKUP_KEEP → tutulacak yedek sayısı (varsayılan: 14, eskiler silinir)
//   DB_PATH     → kaynak DB (varsayılan: data/arsiv.sqlite)

const path = require('path');
const fs = require('fs');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* ayar dosyası yok */ }
const { createHash } = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { KAYNAK_RE, kaynakPdfYolu, yuklemeKlasorunde, UPLOAD_DIR } = require('../src/server/kaynakPdf');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'arsiv.sqlite');
const BACKUP_DIR = process.env.BACKUP_DIR ||
  (process.env.OneDrive ? path.join(process.env.OneDrive, 'EFaturaArsivYedek') : null);
const KEEP = Math.max(1, parseInt(process.env.BACKUP_KEEP, 10) || 14);

if (!BACKUP_DIR) {
  console.error('Hedef klasör belirlenemedi: OneDrive ortam değişkeni yok. BACKUP_DIR ayarlayın.');
  process.exit(1);
}
if (!fs.existsSync(DB_PATH)) {
  console.error(`Veritabanı bulunamadı: ${DB_PATH}`);
  process.exit(1);
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });

// arsiv-2026-07-05-2100.sqlite gibi zaman damgalı ad
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const hedef = path.join(BACKUP_DIR, `arsiv-${stamp}.sqlite`);

if (fs.existsSync(hedef)) fs.rmSync(hedef); // aynı dakikada iki kez çalıştıysa

// Önce .tmp'ye yaz, bitince adlandır — OneDrive yarım dosyayı senkronlamasın
const tmp = hedef + '.tmp';
if (fs.existsSync(tmp)) fs.rmSync(tmp);

const db = new DatabaseSync(DB_PATH, { readOnly: true });
let kaynaklar;
try {
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  kaynaklar = db.prepare("SELECT DISTINCT kaynak_dosya FROM documents").all().map((d) => d.kaynak_dosya).filter((k) => KAYNAK_RE.test(k));
} finally {
  db.close();
}
fs.renameSync(tmp, hedef);

const boyut = (fs.statSync(hedef).size / 1024 / 1024).toFixed(2);
console.log(`Yedek alındı: ${hedef} (${boyut} MB)`);

// Belgelerin PDF'leri: yalnız yeni ya da değişmiş dosyalar kopyalanır.
// Panelden yüklenenler pdf/yuklenen altına aynı adla (geri yüklerken
// data/uploads'a kopyalanır), başka klasörlerden okunanlar pdf/diger altına.
const PDF_DIR = path.join(BACKUP_DIR, 'pdf');
const eslesme = {};
const sorunlar = [];
let yeni = 0;
for (const kaynak of kaynaklar) {
  const yol = kaynakPdfYolu(kaynak);
  if (!yol) { sorunlar.push(`${kaynak}: diskte yok`); continue; }
  const goreli = yuklemeKlasorunde(yol)
    ? path.join('yuklenen', path.relative(UPLOAD_DIR, yol))
    : path.join('diger', `${createHash('sha1').update(yol.toLowerCase()).digest('hex').slice(0, 10)}-${path.basename(yol)}`);
  const kopya = path.join(PDF_DIR, goreli);
  eslesme[kaynak] = goreli;
  try {
    const k = fs.statSync(yol);
    const h = fs.statSync(kopya, { throwIfNoEntry: false });
    if (h && h.size === k.size && h.mtimeMs >= k.mtimeMs - 2000) continue;
    fs.mkdirSync(path.dirname(kopya), { recursive: true });
    fs.copyFileSync(yol, `${kopya}.tmp`);
    fs.renameSync(`${kopya}.tmp`, kopya);
    yeni++;
  } catch (err) { sorunlar.push(`${kaynak}: ${err.message}`); }
}
if (kaynaklar.length) {
  fs.mkdirSync(PDF_DIR, { recursive: true });
  fs.writeFileSync(path.join(PDF_DIR, 'eslesme.json'), JSON.stringify(eslesme, null, 2));
}
console.log(`PDF: ${Object.keys(eslesme).length} dosya yedekte (${yeni} yeni kopyalandı)`);
if (sorunlar.length) {
  console.error(`UYARI: ${sorunlar.length} PDF yedeklenemedi:\n  ${sorunlar.slice(0, 20).join('\n  ')}`);
  process.exitCode = 2;
}

// Eski yedekleri temizle (en yeni KEEP adet kalır)
const eskiler = fs.readdirSync(BACKUP_DIR)
  .filter((f) => /^arsiv-.*\.sqlite$/.test(f))
  .sort()            // zaman damgalı adlar alfabetik = kronolojik
  .reverse()
  .slice(KEEP);

for (const f of eskiler) {
  fs.rmSync(path.join(BACKUP_DIR, f));
  console.log(`Eski yedek silindi: ${f}`);
}
console.log(`Toplam tutulan yedek: en fazla ${KEEP}`);
