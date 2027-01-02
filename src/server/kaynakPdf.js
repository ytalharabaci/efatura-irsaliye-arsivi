'use strict';

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(PROJECT_ROOT, 'data', 'uploads'));
// Silinen belgelerin PDF'i burada 30 gün bekler, sonra kalıcı silinir.
const SILINEN_DIR = path.join(path.dirname(UPLOAD_DIR), 'silinenler');
const BEKLEME_GUNU = 30;
// XML'ler ve fiş fotoğrafları da PDF'ler gibi saklanır, yedeklenir ve silinir.
const KAYNAK_RE = /\.(?:pdf|xml|jpe?g|png|webp)$/i;

/**
 * Belgenin kaynak_dosya değerinden diskteki PDF'i bulur; yoksa null.
 * Panelden yüklenenler proje köküne görelidir. CLI ingest çalıştığı klasöre
 * göre yazar; Windows Görev Zamanlayıcı'da bu klasör System32'dir.
 * kaynak_dosya yalnız ingest tarafından yazılır, panelden değiştirilemez.
 */
function kaynakPdfYolu(kaynak_dosya) {
  if (!kaynak_dosya || !KAYNAK_RE.test(kaynak_dosya)) return null;
  const kokler = [PROJECT_ROOT, process.cwd()];
  if (process.env.SystemRoot) kokler.push(path.join(process.env.SystemRoot, 'System32'));
  for (const kok of kokler) {
    const yol = path.resolve(kok, kaynak_dosya);
    try { if (fs.statSync(yol).isFile()) return yol; } catch { /* sıradaki kök */ }
  }
  return null;
}

function yuklemeKlasorunde(yol) {
  const goreli = path.relative(UPLOAD_DIR, yol);
  return Boolean(goreli) && !goreli.startsWith('..') && !path.isAbsolute(goreli);
}

/** Süresi dolan silinmiş PDF'leri temizler. */
function silinenleriTemizle() {
  let adlar;
  try { adlar = fs.readdirSync(SILINEN_DIR); } catch { return; }
  for (const ad of adlar) {
    const yol = path.join(SILINEN_DIR, ad);
    try {
      if (KAYNAK_RE.test(ad) && Date.now() - fs.statSync(yol).mtimeMs > BEKLEME_GUNU * 864e5) fs.unlinkSync(yol);
    } catch (err) { console.error(`Silinmiş PDF temizlenemedi: ${ad}: ${err.message}`); }
  }
}

/**
 * Hiçbir belgenin kullanmadığı yüklenmiş PDF'i silinenler klasörüne taşır.
 * Yükleme klasörü dışındaki dosyalar kullanıcınındır, dokunulmaz.
 * @returns {boolean} taşındı mı
 */
function sahipsizPdfiTasi(db, kaynak_dosya) {
  const yol = kaynakPdfYolu(kaynak_dosya);
  if (!yol || !yuklemeKlasorunde(yol)) return false;
  if (db.prepare('SELECT 1 FROM documents WHERE kaynak_dosya = ?').get(kaynak_dosya)) return false;
  try {
    fs.mkdirSync(SILINEN_DIR, { recursive: true });
    const hedef = path.join(SILINEN_DIR, `${Date.now()}-${path.basename(yol)}`);
    fs.renameSync(yol, hedef);
    fs.utimesSync(hedef, new Date(), new Date()); // bekleme süresi silme anından başlar
    silinenleriTemizle();
    return true;
  } catch (err) {
    console.error(`Silinen belgenin PDF'i taşınamadı: ${kaynak_dosya}: ${err.message}`);
    return false;
  }
}

module.exports = { KAYNAK_RE, kaynakPdfYolu, yuklemeKlasorunde, sahipsizPdfiTasi, silinenleriTemizle, UPLOAD_DIR, SILINEN_DIR };
