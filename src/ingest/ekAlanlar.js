'use strict';

// Bütün metin okuyucularının (sabit şablon, genel, LLM üretimi) ortak ek
// alanları: para birimi, döviz kuru, KDV tevkifatı, stopaj, vade, irsaliye no.
// Okuyucunun kendi bulduğu değer ezilmez, yalnız boş alan doldurulur.

const { parseTrDate } = require('./donustur');

const PARA_KODU = {
  TL: 'TRY', TRY: 'TRY', TRL: 'TRY', '₺': 'TRY', USD: 'USD', $: 'USD', EUR: 'EUR', EURO: 'EUR', '€': 'EUR', GBP: 'GBP', '£': 'GBP',
};
const GIB_NO = /\b[A-Z0-9]{3}20\d{2}\d{9}\b/g;
const PARA = '(?:tl|try|₺|usd|eur|gbp|\\$|€|£)';

/** "TL" → "TRY", "$" → "USD"; üç harfli ISO kodu olduğu gibi, diğerleri null. */
function paraKodu(v) {
  const s = String(v ?? '').trim().toUpperCase();
  return PARA_KODU[s] || (/^[A-Z]{3}$/.test(s) ? s : null);
}

// Harf sayısı değişmez; büyük/küçük ve Türkçe harf farkı kalkar.
const HARF = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i' };
const sade = (s) => s.toLocaleLowerCase('tr-TR').replace(/[çğıöşüâî]/g, (h) => HARF[h]);

function tutar(s) {
  const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) ? n : null;
}

/** Etiketi içeren satırların sonundaki tutarlar; aynı tutar bir kez sayılır. */
function satirSonuTutarlari(satirlar, etiket) {
  const re = new RegExp(`(?:${etiket})[^\\n]*?(-?\\d[\\d.]*,\\d{2}|-?\\d+\\.\\d{2})\\s*${PARA}?\\s*$`);
  // "Tevkifat Oranı 90,00" tutar değildir.
  const bulunan = satirlar.filter((l) => !/oran/.test(l) || /tutar/.test(l)).map((l) => re.exec(l)).filter(Boolean).map((m) => Math.abs(tutar(m[1])));
  return [...new Set(bulunan)].filter((x) => x > 0);
}
const topla = (l) => (l.length ? Math.round(l.reduce((t, x) => t + x, 0) * 100) / 100 : null);

function dovizKuru(satirlar) {
  for (const l of satirlar) {
    const m = /(?:doviz\s*kuru|hesaplama\s*kuru|kur\s*bilgisi|(?:usd|eur|gbp)\s*kuru|\bkur)\s*(?:\([^)]*\))?\s*:?\s*(?:1\s*(?:usd|eur|gbp|\$|€|£)\s*=\s*)?(\d[\d.,]*\d)/.exec(l);
    const kur = m && tutar(m[1]);
    if (kur && kur > 0.01 && kur < 100000) return kur;
  }
  return null;
}

/**
 * @param {string} text - pdftotext çıktısı
 * @param {{ belge_tipi?: string, belge_no?: string }} [header]
 */
function ekAlanlar(text, header = {}) {
  const ham = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const satirlar = ham.map(sade);
  const irsaliye = header.belge_tipi === 'IRSALIYE';

  let para = null;
  for (const l of satirlar) {
    const m = new RegExp(`(?:odenecek|genel\\s*toplam|dahil\\s*toplam)[^\\n]*?\\d\\s*(${PARA})(?![a-z])`).exec(l);
    if (m) { para = paraKodu(m[1]); break; }
  }

  // Ayrı satırlarda yazan birden çok tevkifat oranı toplanır; aynı tutarı
  // yineleyen ikinci etiket ("Tevkif Edilen KDV") yalnız ilki yoksa okunur.
  const tevkifat = [
    'hesaplanan\\s*kdv\\s*tevkifat(?!a)', 'kdv\\s*tevkifat(?!a)', 'tevkif\\s*edilen', 'tevkifat\\s*tutar',
  ].map((e) => satirSonuTutarlari(satirlar, e)).find((l) => l.length) || [];

  let vade = null;
  for (const l of satirlar) {
    const m = /(?:vade|son\s*odeme)\s*(?:tarihi)?\s*:?\s*(\d{1,2}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{4}|\d{4}-\d{2}-\d{2})/.exec(l);
    if (m) { vade = /^\d{4}-/.test(m[1]) ? m[1] : parseTrDate(m[1]); break; }
  }

  const irsaliyeler = new Set();
  if (!irsaliye) {
    satirlar.forEach((l, i) => {
      if (!/irsaliye/.test(l) || /irsaliye\s*yerine/.test(l)) return;
      // Numara etiketin altındaki satırda da olabilir.
      const nolar = ham[i].match(GIB_NO) || (ham[i + 1] || '').match(GIB_NO) || [];
      for (const n of nolar) if (n !== header.belge_no) irsaliyeler.add(n);
    });
  }

  return {
    para_birimi: para,
    doviz_kuru: para && para !== 'TRY' ? dovizKuru(satirlar) : null,
    tevkifat_tutari: irsaliye ? null : topla(tevkifat),
    stopaj_tutari: irsaliye ? null : topla(satirSonuTutarlari(satirlar, 'stopaj')),
    vade_tarihi: vade,
    irsaliye_nolari: irsaliyeler.size ? [...irsaliyeler].join(', ') : null,
  };
}

/** Sonucun boş ek alanlarını metinden doldurur (yerinde). */
function ekAlanlariEkle(result, text) {
  for (const [alan, deger] of Object.entries(ekAlanlar(text, result.header))) {
    if (result.header[alan] == null && deger != null) result.header[alan] = deger;
  }
  return result;
}

module.exports = { ekAlanlar, ekAlanlariEkle, paraKodu };
