'use strict';

// Poppler'ın bu projede kullanılan araçlarını (pdftotext, pdftoppm, pdfdetach)
// vendor/poppler altına kurar; sistemde ayrıca Poppler kurulu olması gerekmez.
// Windows kurulum paketi (zip) bu klasörle birlikte gelir.
//
//   npm run poppler:indir               → yoksa indirir
//   npm run poppler:indir -- --zorla    → yeniden kurar
//   npm run poppler:indir -- --zip yol  → elle indirilmiş zip'ten kurar
//
// Sürüm ve SHA-256 sabittir: indirilen dosya özetle eşleşmezse kurulmaz.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const SURUM = '26.09.0';
const ADRES = `https://github.com/oschwartz10612/poppler-windows/releases/download/v${SURUM}-0/Release-${SURUM}-0.zip`;
const SHA256 = '7a6f256a0ddf7536182246a5733331bf4677cbcc34f4663774947ad34556c8d0';
const ARACLAR = ['pdftotext.exe', 'pdftoppm.exe', 'pdfdetach.exe'];
const HEDEF = path.join(__dirname, '..', 'vendor', 'poppler');

/** Bir PE dosyasının (exe/dll) doğrudan ve gecikmeli bağımlı olduğu DLL adları. */
function bagimliliklar(dosya) {
  const b = fs.readFileSync(dosya);
  const pe = b.readUInt32LE(0x3c);
  const bolumSayisi = b.readUInt16LE(pe + 6);
  const ops = pe + 24;
  const dizinler = ops + (b.readUInt16LE(ops) === 0x20b ? 112 : 96);
  const bolumler = [];
  for (let i = 0, s = ops + b.readUInt16LE(pe + 20); i < bolumSayisi; i++, s += 40) {
    bolumler.push({ adres: b.readUInt32LE(s + 12), boy: Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16)), konum: b.readUInt32LE(s + 20) });
  }
  const konum = (rva) => {
    const s = bolumler.find((x) => rva >= x.adres && rva < x.adres + x.boy);
    if (!s) throw new Error(`${path.basename(dosya)}: bozuk PE dosyası`);
    return rva - s.adres + s.konum;
  };
  const adlar = [];
  // [dizin no, kayıt boyu, ad alanının yeri]: 1 = import, 13 = gecikmeli import
  for (const [no, boy, adYeri] of [[1, 20, 12], [13, 32, 4]]) {
    const rva = b.readUInt32LE(dizinler + no * 8);
    if (!rva) continue;
    for (let k = konum(rva); b.readUInt32LE(k + adYeri); k += boy) {
      const a = konum(b.readUInt32LE(k + adYeri));
      adlar.push(b.toString('latin1', a, b.indexOf(0, a)));
    }
  }
  return adlar;
}

/** Araçların çalışması için bin klasöründen gereken dosyalar. */
function gerekliDosyalar(bin) {
  const mevcut = new Map(fs.readdirSync(bin).map((f) => [f.toLowerCase(), f]));
  const secilen = new Set();
  const kuyruk = [...ARACLAR, 'ucrtbase.dll'];
  while (kuyruk.length) {
    const ad = mevcut.get(kuyruk.pop().toLowerCase());
    if (!ad || secilen.has(ad)) continue; // klasörde olmayan DLL Windows'undur
    secilen.add(ad);
    kuyruk.push(...bagimliliklar(path.join(bin, ad)));
  }
  for (const a of ARACLAR) if (!secilen.has(a)) throw new Error(`Arşivde ${a} yok`);
  return [...secilen];
}

function surumOku(exe) {
  // -v çıktıyı stderr'e yazar
  return execFileSync('cmd', ['/d', '/c', `"${exe}" -v 2>&1`], { encoding: 'utf8', windowsVerbatimArguments: true, env: { SystemRoot: process.env.SystemRoot } });
}

async function kur({ zorla = false, zip = null } = {}) {
  const exe = path.join(HEDEF, 'bin', 'pdftotext.exe');
  if (!zorla && fs.existsSync(exe)) {
    console.log(`[OK] Poppler zaten kurulu: ${HEDEF}`);
    return;
  }
  let veri;
  if (zip) veri = fs.readFileSync(zip);
  else {
    console.log(`Poppler ${SURUM} indiriliyor (yaklaşık 42 MB)...`);
    const res = await fetch(ADRES, { signal: AbortSignal.timeout(300000) });
    if (!res.ok) throw new Error(`İndirilemedi (HTTP ${res.status}): ${ADRES}`);
    veri = Buffer.from(await res.arrayBuffer());
  }
  const ozet = createHash('sha256').update(veri).digest('hex');
  if (ozet !== SHA256) throw new Error(`SHA-256 eşleşmiyor, dosya kurulmadı.\n  beklenen: ${SHA256}\n  gelen:    ${ozet}`);

  const gecici = fs.mkdtempSync(path.join(os.tmpdir(), 'efatura-poppler-'));
  try {
    const arsiv = path.join(gecici, 'poppler.zip');
    fs.writeFileSync(arsiv, veri);
    // Windows'un kendi tar'ı zip açabilir; PATH'teki Git tar'ı açamaz.
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', arsiv, '-C', gecici]);
    const kok = path.join(gecici, `poppler-${SURUM}`);
    const bin = path.join(kok, 'Library', 'bin');

    const yeni = path.join(gecici, 'yeni');
    fs.mkdirSync(path.join(yeni, 'bin'), { recursive: true });
    for (const f of gerekliDosyalar(bin)) fs.copyFileSync(path.join(bin, f), path.join(yeni, 'bin', f));
    fs.copyFileSync(path.join(kok, 'share', 'poppler', 'COPYING.gpl2'), path.join(yeni, 'LISANS-GPL2.txt'));
    fs.writeFileSync(path.join(yeni, 'BENIOKU.txt'), [
      `Poppler ${SURUM} (pdftotext, pdftoppm, pdfdetach)`,
      '',
      'Poppler bu projeden ayrı bir programdır ve GNU GPL ile lisanslanmıştır (LISANS-GPL2.txt).',
      'Değiştirilmeden, ayrı bir süreç olarak çalıştırılır; projenin MIT lisansı Poppler\'ı kapsamaz.',
      '',
      `Kaynak kodu : https://poppler.freedesktop.org/poppler-${SURUM}.tar.xz`,
      `Derleme     : ${ADRES}`,
      `SHA-256     : ${SHA256}`,
      '',
    ].join('\r\n'), 'utf8');

    const v = surumOku(path.join(yeni, 'bin', 'pdftotext.exe'));
    if (!v.includes(SURUM)) throw new Error(`pdftotext çalışmadı: ${v}`);

    fs.rmSync(HEDEF, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(HEDEF), { recursive: true });
    fs.cpSync(yeni, HEDEF, { recursive: true });
  } finally {
    fs.rmSync(gecici, { recursive: true, force: true });
  }
  console.log(`[OK] Poppler ${SURUM} kuruldu: ${HEDEF}`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (process.platform !== 'win32') {
    console.log('Bu betik yalnız Windows içindir. Linux: sudo apt install poppler-utils · macOS: brew install poppler');
  } else {
    const z = args.indexOf('--zip');
    kur({ zorla: args.includes('--zorla'), zip: z === -1 ? null : args[z + 1] }).catch((err) => {
      console.error(`[HATA] ${err.message}`);
      process.exitCode = 1;
    });
  }
}

module.exports = { SURUM, HEDEF };
