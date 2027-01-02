'use strict';

// Bağımlılıksız, tek sayfalık Excel (.xlsx) üretici. CSV yerine xlsx: Türkçe
// harf, ondalık virgül ve VKN'nin baştaki sıfırı Excel'de bozulmaz; metin
// hücreleri formül olarak çalışmaz.

const zlib = require('zlib');

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// styles.xml içindeki cellXfs sırası
const STIL = { metin: 0, baslik: 1, para: 2, tarih: 3, sayi: 4 };

function xmlKacis(v) {
  return String(v)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sutunAdi(i) {
  let ad = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) ad = String.fromCharCode(65 + ((n - 1) % 26)) + ad;
  return ad;
}

function hucre(ref, deger, tip) {
  if (deger == null || deger === '') return '';
  if (tip === 'para' || tip === 'sayi') {
    if (Number.isFinite(deger)) return `<c r="${ref}" s="${STIL[tip]}"><v>${deger}</v></c>`;
  } else if (tip === 'tarih') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deger);
    if (m) {
      const gun = (Date.UTC(m[1], m[2] - 1, m[3]) - Date.UTC(1899, 11, 30)) / 864e5;
      return `<c r="${ref}" s="${STIL.tarih}"><v>${gun}</v></c>`;
    }
  }
  const stil = tip === 'baslik' ? STIL.baslik : STIL.metin;
  return `<c r="${ref}" s="${stil}" t="inlineStr"><is><t xml:space="preserve">${xmlKacis(String(deger).slice(0, 32000))}</t></is></c>`;
}

/** En küçük ZIP yazıcı (deflate). */
function zip(dosyalar) {
  const yerel = [];
  const merkez = [];
  let konum = 0;
  for (const [ad, icerik] of dosyalar) {
    const adB = Buffer.from(ad);
    const ham = Buffer.from(icerik, 'utf8');
    const veri = zlib.deflateRawSync(ham);
    const ortak = Buffer.alloc(26);
    ortak.writeUInt16LE(20, 0);               // gereken sürüm
    ortak.writeUInt16LE(0x0800, 2);           // UTF-8 ad
    ortak.writeUInt16LE(8, 4);                // deflate
    ortak.writeUInt16LE(0x21, 8);             // 1980-01-01
    ortak.writeUInt32LE(zlib.crc32(ham), 10);
    ortak.writeUInt32LE(veri.length, 14);
    ortak.writeUInt32LE(ham.length, 18);
    ortak.writeUInt16LE(adB.length, 22);
    yerel.push(Buffer.from('PK\x03\x04', 'latin1'), ortak, adB, veri);
    const son = Buffer.alloc(14);
    son.writeUInt32LE(konum, 10);
    merkez.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), ortak, son, adB);
    konum += 4 + 26 + adB.length + veri.length;
  }
  const dizin = Buffer.concat(merkez);
  const bitis = Buffer.alloc(22);
  bitis.write('PK\x05\x06', 0, 'latin1');
  bitis.writeUInt16LE(dosyalar.length, 8);
  bitis.writeUInt16LE(dosyalar.length, 10);
  bitis.writeUInt32LE(dizin.length, 12);
  bitis.writeUInt32LE(konum, 16);
  return Buffer.concat([...yerel, dizin, bitis]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';

/**
 * @param {string} sayfaAdi
 * @param {Array<{baslik: string, tip?: 'metin'|'para'|'sayi'|'tarih', genislik?: number, deger: (satir: object) => any}>} sutunlar
 * @param {object[]} satirlar
 * @returns {Buffer}
 */
function xlsxOlustur(sayfaAdi, sutunlar, satirlar) {
  const satirXml = (n, hucreler) => `<row r="${n}">${hucreler.join('')}</row>`;
  const govde = [satirXml(1, sutunlar.map((s, i) => hucre(sutunAdi(i) + 1, s.baslik, 'baslik')))];
  satirlar.forEach((satir, n) => {
    govde.push(satirXml(n + 2, sutunlar.map((s, i) => hucre(sutunAdi(i) + (n + 2), s.deger(satir), s.tip || 'metin'))));
  });
  const alan = `A1:${sutunAdi(sutunlar.length - 1)}${satirlar.length + 1}`;
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${xmlKacis(sayfaAdi)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${XML}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.####"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${sutunlar.map((s, i) => `<col min="${i + 1}" max="${i + 1}" width="${s.genislik || 14}" customWidth="1"/>`).join('')}</cols><sheetData>${govde.join('')}</sheetData><autoFilter ref="${alan}"/></worksheet>`],
  ]);
}

/** Excel dosyasını indirme olarak gönderir. */
function xlsxGonder(res, dosyaAdi, sayfaAdi, sutunlar, satirlar) {
  const gun = new Date().toLocaleDateString('sv-SE');
  res.setHeader('Content-Type', MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${dosyaAdi}-${gun}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(xlsxOlustur(sayfaAdi, sutunlar, satirlar));
}

module.exports = { zip, xlsxOlustur, xlsxGonder };
