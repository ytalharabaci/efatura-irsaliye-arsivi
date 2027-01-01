'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');
const execFileAsync = promisify(execFile);

/**
 * Bir poppler aracının (pdftotext, pdftoppm, pdfdetach) yolunu çözer.
 * Sıra: PDFTOTEXT_PATH (diğer araçlar da aynı dizinde aranır) → projeyle
 * gelen vendor/poppler → C:\poppler → PATH. PATH en sonda: oradaki sürüm
 * xpdf (Git) ya da -layout desteklemeyen MiKTeX olabilir.
 */
const PROJE_POPPLER = path.join(__dirname, '..', '..', 'vendor', 'poppler', 'bin');

function resolvePopplerBin(tool = 'pdftotext') {
  const ozel = process.env.PDFTOTEXT_PATH;
  if (ozel && fs.existsSync(ozel)) {
    if (tool === 'pdftotext') return ozel;
    const kardes = path.join(path.dirname(ozel), tool + path.extname(ozel));
    if (fs.existsSync(kardes)) return kardes;
  }
  if (process.platform === 'win32') {
    const candidates = [
      path.join(PROJE_POPPLER, `${tool}.exe`),
      `C:\\poppler\\${tool}.exe`,
      `C:\\poppler\\Library\\bin\\${tool}.exe`,
      `C:\\poppler\\bin\\${tool}.exe`,
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand)) return cand;
    }
  }
  return tool === 'pdftotext' && ozel ? ozel : tool;
}

function resolvePdftotextBin() {
  return resolvePopplerBin('pdftotext');
}

// xpdf'in pdftotext'i -layout modunda sütunları satırlardan bağımsız bloklar
// halinde dizer: "Hesaplanan KDV" satırının karşısına ödenecek tutar düşebilir,
// yani yalnız düzen değil DEĞERLER de yanlış satıra kayar. xpdf'in -table modu
// satır hizasını korur; xpdf tespit edilirse o kullanılır.
const xpdfDurumu = new Map(); // bin → Promise<boolean>
function isXpdf(bin) {
  if (!xpdfDurumu.has(bin)) {
    xpdfDurumu.set(bin, (async () => {
      let cikti;
      try {
        const { stdout, stderr } = await execFileAsync(bin, ['-v'], { encoding: 'utf8', timeout: 5000 });
        cikti = `${stdout}${stderr}`;
      } catch (err) {
        // xpdf -v sıfırdan farklı kodla çıkar; sürüm metni yine err.stdout/stderr'dedir.
        cikti = `${err.stdout || ''}${err.stderr || ''}`;
      }
      const xpdf = /xpdf/i.test(cikti) && !/poppler/i.test(cikti);
      if (xpdf) {
        console.warn(`[pdfToText] ${bin} xpdf sürümü: -table modu kullanılıyor. Karekod ve gömülü XML doğrulaması için "npm run poppler:indir" çalıştırın.`);
      }
      return xpdf;
    })());
  }
  return xpdfDurumu.get(bin);
}

async function runPdftotext(pdfPath, modeArgs) {
  const bin = resolvePdftotextBin();
  const xpdfTablo = modeArgs.includes('-layout') && await isXpdf(bin);
  if (xpdfTablo) modeArgs = modeArgs.map((a) => (a === '-layout' ? '-table' : a));
  try {
    // -enc UTF-8: xpdf'in pdftotext'i (ör. Git for Windows ile gelen) varsayılan
    // olarak Latin-1 üretir; Türkçe karakterler (ş, ğ, ı, İ) kaybolur.
    const { stdout } = await execFileAsync(bin, [...modeArgs, '-enc', 'UTF-8', pdfPath, '-'], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    // Windows'taki pdftotext.exe CRLF üretir; extractor regex'leri LF varsayıyor.
    const metin = stdout.replace(/\r\n/g, '\n');
    // -table her satırın ardına boş satır koyar; gerçek boşluklar (2+) tek satır kalır.
    return xpdfTablo ? metin.replace(/\n[ \t]*\n/g, '\n') : metin;
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(
        'pdftotext bulunamadı. Windows: proje klasöründe "npm run poppler:indir" çalıştırın ' +
        '(veya PDFTOTEXT_PATH env değişkenini ayarlayın). ' +
        'Ubuntu/Debian: apt install poppler-utils'
      );
    }
    throw new Error(`pdftotext hatası (${path.basename(pdfPath)}): ${err.message}`);
  }
}

/**
 * pdftotext -layout ile PDF'ten metin çıkarır (sütun düzeni korunur;
 * extractor'ların beklediği biçim budur).
 * @param {string} pdfPath - PDF dosyasının tam yolu
 * @returns {Promise<string>} - Çıkarılan ham metin
 */
async function pdfToText(pdfPath) {
  return runPdftotext(pdfPath, ['-layout']);
}

/**
 * pdftotext -raw ile PDF'ten metin çıkarır. Sütun düzeni kaybolur ama
 * kelimeler bütündür: -layout modunun sabit karakter ızgarası, geniş harf
 * aralıklı (kerning) fontlarda kelime içine boşluk sokar ("HO RTUM");
 * -raw çıktısı bu bozulmayı onarmak için referans olarak kullanılır.
 */
async function pdfToTextRaw(pdfPath) {
  return runPdftotext(pdfPath, ['-raw']);
}

module.exports = { pdfToText, pdfToTextRaw, resolvePopplerBin };
