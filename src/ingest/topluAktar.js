#!/usr/bin/env node
'use strict';

const path = require('path');
const fs = require('fs');
try { process.loadEnvFile(path.join(__dirname, '..', '..', '.env')); } catch { /* ayar dosyası yok */ }
const { ingestPdf, ingestXml, ingestFotograf, llmAllowed, ozetleriTamamla, fotografIslendi, fotografiIsaretle } = require('./belgeAktar');
const { kaynakPdfYolu } = require('../server/kaynakPdf');
const { getDb } = require('../db/db');

// CLI argümanları
const args = process.argv.slice(2);
const dirIdx = args.indexOf('--dir');
const fileIdx = args.indexOf('--file');
const dryRunFlag = args.includes('--dry-run');

if (dirIdx === -1 && fileIdx === -1) {
  console.error('Kullanım: node topluAktar.js --dir <klasör> | --file <dosya> [--dry-run]');
  process.exit(1);
}

async function run() {
  let pdfFiles = [];
  let fotograflar = [];

  if (fileIdx !== -1) {
    const filePath = path.resolve(args[fileIdx + 1]);
    if (!fs.existsSync(filePath)) {
      console.error(`Dosya bulunamadı: ${filePath}`);
      process.exit(1);
    }
    if (RESIM_RE.test(filePath)) fotograflar = [filePath];
    else pdfFiles = [filePath];
  } else {
    const dir = path.resolve(args[dirIdx + 1]);
    if (!fs.existsSync(dir)) {
      console.error(`Klasör bulunamadı: ${dir}`);
      process.exit(1);
    }
    ({ belgeler: pdfFiles, fotograflar } = dosyalariBul(dir));
    console.log(`${pdfFiles.length} PDF/XML${fotograflar.length ? `, ${fotograflar.length} fiş fotoğrafı` : ''} bulundu: ${dir}`);
  }

  const db = dryRunFlag ? null : getDb();
  if (db) ozetleriTamamla(db, kaynakPdfYolu);
  const stats = { basarili: 0, supheli: 0, hatali: 0, taninmayan: 0, korunan: 0 };
  const taninmayanlar = [];

  const aktar = async (yol, oku) => {
    const kaynak_dosya = path.relative(process.cwd(), yol);
    process.stdout.write(`İşleniyor: ${kaynak_dosya} ... `);

    let sonuc;
    try {
      sonuc = await oku(db, yol, kaynak_dosya);
    } catch (err) {
      // Tek bir dosya (ör. başka programda açık) kalanları durdurmasın.
      sonuc = { durum: 'HATALI', mesaj: err.message, gecici: true };
    }

    // Bir dosyada birden çok belge olabilir — istatistik belge başına tutulur.
    const belgeler = sonuc.belgeler && sonuc.belgeler.length ? sonuc.belgeler : [sonuc];
    if (belgeler.length > 1) console.log(`${belgeler.length} belge bulundu`);

    for (const belge of belgeler) {
      const onek = belgeler.length > 1 ? `   - ${belge.belge_no ?? belge.ettn ?? '?'}: ` : '';
      if (belge.durum === 'TANINMAYAN') {
        console.log(`${onek}TANINMAYAN (hiçbir extractor eşleşmedi)`);
        stats.taninmayan++;
        if (!taninmayanlar.includes(kaynak_dosya)) taninmayanlar.push(kaynak_dosya);
      } else if (belge.durum === 'KORUNDU') {
        console.log(`${onek}KORUNDU (panelden elle düzeltilmiş, değiştirilmedi)`);
        stats.korunan++;
      } else if (belge.durum === 'HATALI') {
        console.log(`${onek}HATA: ${belge.mesaj}`);
        stats.hatali++;
      } else {
        console.log(`${onek}${belge.durum} (${belge.kalem_sayisi} kalem)`);
        if (belge.durum === 'BASARILI') stats.basarili++;
        else stats.supheli++;
      }
    }
    return sonuc;
  };

  for (const yol of pdfFiles) await aktar(yol, /\.xml$/i.test(yol) ? ingestXml : ingestPdf);
  await fotograflariAktar(db, fotograflar, aktar);

  console.log('\n=== Özet ===');
  console.log(`BAŞARILI   : ${stats.basarili}`);
  console.log(`ŞÜPHELİ   : ${stats.supheli}`);
  console.log(`HATALI     : ${stats.hatali}`);
  console.log(`TANINMAYAN : ${stats.taninmayan}`);
  if (stats.korunan) console.log(`KORUNDU    : ${stats.korunan}`);
  if (taninmayanlar.length) {
    console.log('\nTanınmayan dosyalar (yeni extractor gerekebilir):');
    taninmayanlar.forEach((f) => console.log(`  - ${f}`));
  }
}

const RESIM_RE = /\.(?:jpe?g|png|webp)$/i;

/** Fotoğraflar yapay zekaya maskelenmeden gider: yalnız bu iş için ayrılmış klasördekiler okunur. */
function fisKlasoru(ad) {
  const sade = ad.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ş/g, 's').trim();
  return /^(?:fis|slip)(?:ler)?$/.test(sade);
}

/**
 * Yeni fotoğrafları okur; her fotoğraf bir kez gönderilir. Yapay zeka art arda
 * yanıt vermezse (kota, bağlantı) kalanlar sonraki çalışmaya bırakılır.
 */
async function fotograflariAktar(db, fotograflar, aktar) {
  const yeni = db ? fotograflar.filter((f) => !fotografIslendi(db, f)) : fotograflar;
  if (fotograflar.length > yeni.length) console.log(`${fotograflar.length - yeni.length} fiş fotoğrafı daha önce okunmuş, atlandı.`);
  if (!yeni.length) return;
  if (!db) { console.log(`${yeni.length} fiş fotoğrafı denemede (--dry-run) yapay zekaya gönderilmez, atlandı.`); return; }
  if (!llmAllowed({})) { console.log(`${yeni.length} fiş fotoğrafı okunamadı: yapay zeka anahtarı tanımlı değil (GEMINI_API_KEY).`); return; }

  // Daha önce yanıt alınamayanlar sona: bozuk bir fotoğraf yenilerin önünü kesmesin.
  const denenen = new Set(db.prepare("SELECT kaynak_dosya FROM documents WHERE parse_durumu = 'HATALI'").all().map((d) => d.kaynak_dosya));
  const sira = (f) => Number(denenen.has(path.relative(process.cwd(), f)));
  yeni.sort((a, b) => sira(a) - sira(b));
  let ardArda = 0;
  for (const [i, yol] of yeni.entries()) {
    const sonuc = await aktar(yol, ingestFotograf);
    if (!sonuc.gecici) { fotografiIsaretle(db, yol); ardArda = 0; continue; }
    if (++ardArda === 3 && i + 1 < yeni.length) {
      console.log(`Yapay zeka yanıt vermiyor; kalan ${yeni.length - i - 1} fotoğraf sonraki çalışmada denenecek.`);
      return;
    }
  }
}

function dosyalariBul(dir, fis = fisKlasoru(path.basename(dir))) {
  const sonuc = { belgeler: [], fotograflar: [] };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const alt = dosyalariBul(full, fis || fisKlasoru(entry.name));
      sonuc.belgeler.push(...alt.belgeler);
      sonuc.fotograflar.push(...alt.fotograflar);
    } else if (entry.isFile()) {
      if (/\.(?:pdf|xml)$/i.test(entry.name)) sonuc.belgeler.push(full);
      else if (fis && RESIM_RE.test(entry.name)) sonuc.fotograflar.push(full);
    }
  }
  return sonuc;
}

run().catch((err) => {
  console.error('Beklenmedik hata:', err);
  process.exit(1);
});
