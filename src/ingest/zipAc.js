'use strict';

// Küçük, bağımlılıksız zip okuyucu. GİB portalı ve entegratörler e-Faturaları
// toplu indirirken zip verir; içinde zip'ler de olabilir. Diske yazmaz.

const zlib = require('node:zlib');

const EN_COK_DOSYA = 2000;
const EN_COK_BAYT = 300 * 1024 * 1024;   // açılmış toplam boyut (zip bombasına karşı)
const EN_COK_DERINLIK = 3;

const zipMi = (buf) => buf.length > 21 && buf.readUInt32LE(0) === 0x04034b50;

function sonKayit(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('Zip dosyası bozuk ya da yarım inmiş');
}

/**
 * Zip'teki dosyaları (iç zip'ler açılmış olarak) döndürür. Klasör adları atılır.
 * @returns {{ ad: string, veri: Buffer }[]}
 */
function zipAc(buf, durum = { dosya: 0, bayt: 0 }, derinlik = 1) {
  try {
    return ac(buf, durum, derinlik);
  } catch (err) {
    if (err instanceof RangeError || err.code?.startsWith('Z_')) throw new Error('Zip dosyası bozuk ya da yarım inmiş');
    throw err;
  }
}

function ac(buf, durum, derinlik) {
  const son = sonKayit(buf);
  const adet = buf.readUInt16LE(son + 10);
  let p = buf.readUInt32LE(son + 16);
  const sonuc = [];
  for (let n = 0; n < adet; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Zip dosyası bozuk ya da yarım inmiş');
    const bayrak = buf.readUInt16LE(p + 8);
    const yontem = buf.readUInt16LE(p + 10);
    const sikisik = buf.readUInt32LE(p + 20);
    const adBoyu = buf.readUInt16LE(p + 28);
    const ad = buf.toString('utf8', p + 46, p + 46 + adBoyu);
    const yerel = buf.readUInt32LE(p + 42);
    p += 46 + adBoyu + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (/[\\/]$/.test(ad)) continue;
    if (bayrak & 1) throw new Error('Zip dosyası parolalı; önce açıp içindekileri yükleyin');
    if (++durum.dosya > EN_COK_DOSYA) throw new Error(`Zip içinde çok fazla dosya var (en çok ${EN_COK_DOSYA})`);

    const bas = yerel + 30 + buf.readUInt16LE(yerel + 26) + buf.readUInt16LE(yerel + 28);
    const ham = buf.subarray(bas, bas + sikisik);
    const kalan = EN_COK_BAYT - durum.bayt;
    let veri;
    if (yontem === 0) veri = ham;
    else if (yontem === 8) {
      try { veri = zlib.inflateRawSync(ham, { maxOutputLength: Math.max(1, kalan) }); } catch (err) {
        if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('Zip açılınca çok büyük; daha küçük parçalar halinde yükleyin');
        throw err;
      }
    } else throw new Error('Zip desteklenmeyen bir yöntemle sıkıştırılmış');
    durum.bayt += veri.length;
    if (durum.bayt > EN_COK_BAYT) throw new Error('Zip açılınca çok büyük; daha küçük parçalar halinde yükleyin');

    if (zipMi(veri) && /\.zip$/i.test(ad)) {
      if (derinlik < EN_COK_DERINLIK) sonuc.push(...ac(veri, durum, derinlik + 1));
    } else sonuc.push({ ad: ad.split(/[\\/]/).pop(), veri });
  }
  return sonuc;
}

module.exports = { zipMi, zipAc };
