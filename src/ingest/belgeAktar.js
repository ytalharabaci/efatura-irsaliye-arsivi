'use strict';

// Tek bir PDF'i işleyen ortak ingest mantığı. Kaynaklar güven sırasıyla:
//   1. PDF'e gömülü UBL-TR XML (varsa doğrudan resmi belge)
//   2. pdftotext → belge ayrıştırma (bir dosyada birden çok fatura olabilir)
//      → tüm extractor'lar (statik + LLM üretimi) → en iyi skor
//      → GİB karekodu (QR) ile başlık doğrulama/düzeltme
//   3. Sonuç yetersizse LLM: maskeli metinden doğrulamalı parser üretimi;
//      o da olmazsa (yalnız yerel LLM'de) doğrudan JSON çıkarım
// → DB'ye upsert. Hem CLI (topluAktar) hem web yüklemesi (POST /api/upload)
// bu modülü kullanır.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pdfToText, pdfToTextRaw } = require('./pdfMetni');
const { splitIntoDocuments } = require('./belgeleriAyir');
const { generateValidatedParser, resolveLlmConfig, hasUsableConfig } = require('./llmAyristiriciUret');
const { directExtract, directExtractEnabled } = require('./llmDogrudanOku');
const { fotografiOku, fistenBelge } = require('./fisOku');
const {
  dispatchAll,
  registerDynamicExtractor,
  recordDynamicOutcome,
  templateFingerprint,
  findByFingerprint,
  dynamicDir,
} = require('./extractors/index');
const { validateDocument } = require('./dogrula');
const { readPdfQrs, findQrForSegment, mergeQrIntoHeader } = require('./karekod');
const { readEmbeddedUbl, ublBelgeleri, xmlMetni } = require('./gomuluXml');
const { hesaplaTutarlar } = require('./tutarHesap');
const { paraKodu } = require('./ekAlanlar');
const { isoTarih } = require('./donustur');

// Toplu sonuç için durum önceliği: en kötü durum dosyanın durumu olur.
const DURUM_SIRASI = { BASARILI: 0, KORUNDU: 1, SUPHELI: 2, TANINMAYAN: 3, HATALI: 4 };

const KAYNAK_ETIKETI = {
  xml: '📄 Gömülü UBL XML',
  'xml-dosya': '📄 UBL XML dosyası',
  dynamic: '🤖 Yapay Zeka Özel Parser',
  'llm-direct': '🤖 Yapay Zeka doğrudan çıkarım (yerel LLM)',
  foto: '🤖 Fotoğraftan yapay zeka ile okundu',
};

const ozet = (bayt) => crypto.createHash('sha256').update(bayt).digest('hex');

function envInt(name, def) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

function llmAllowed(options) {
  if (options.autoGenerateParser === false || process.env.ENABLE_LLM_AUTO_PARSER === 'false') return false;
  return hasUsableConfig(resolveLlmConfig(options));
}

// Aynı şablon için LLM'i her belgede yeniden çağırmamak: başarısız üretim
// parmak izi bazında kaydedilir, bekleme süresi dolana kadar tekrar denenmez.
function basarisizKayitYolu() {
  return path.join(dynamicDir(), '_basarisiz.json');
}

function readBasarisiz() {
  try { return JSON.parse(fs.readFileSync(basarisizKayitYolu(), 'utf8')); } catch { return {}; }
}

function recentlyFailed(fp) {
  const kayit = readBasarisiz()[fp];
  if (!kayit) return false;
  // Kota/ağ hatası şablonun kusuru değildir: kısa süre sonra yeniden denenir.
  const beklemeMs = kayit.gecici ? 15 * 60 * 1000 : envInt('LLM_RETRY_COOLDOWN_HOURS', 24) * 3600 * 1000;
  return Date.now() - Date.parse(kayit.sonDeneme) < beklemeMs;
}

function recordFailure(fp, hata, gecici = false) {
  try {
    const kayitlar = readBasarisiz();
    kayitlar[fp] = { sayi: (kayitlar[fp]?.sayi || 0) + 1, sonDeneme: new Date().toISOString(), hata: String(hata).slice(0, 300), ...(gecici ? { gecici } : {}) };
    fs.mkdirSync(dynamicDir(), { recursive: true });
    fs.writeFileSync(basarisizKayitYolu(), JSON.stringify(kayitlar, null, 2), 'utf8');
  } catch { /* opsiyonel */ }
}

/** Adayın başlığını karekodla doğrular/düzeltir ve yeniden doğrular. */
function applyQr(aday, qr) {
  if (!aday || !qr) return aday;
  const { header: birlesik, notlar } = mergeQrIntoHeader(aday.result.header, qr.header);
  if (paraKodu(qr.paraBirimi)) birlesik.para_birimi = paraKodu(qr.paraBirimi);
  // Toplamlar karekodla değişmiş olabilir: iskonto payları ve KDV yeniden hesaplanır.
  const result = hesaplaTutarlar({ ...aday.result, header: birlesik }, { matrahKesin: qr.header.kdv_matrahi != null });
  result.notlar = [...new Set([...(aday.result.notlar || []), ...result.notlar])];
  const { header } = result;
  return {
    ...aday,
    result,
    validation: validateDocument(header, result.items),
    qrNotlari: notlar,
    qrDogrulandi: true,
  };
}

function better(a, b) {
  if (!b) return true;
  return a.validation.skor > b.validation.skor;
}

/**
 * Bir belge segmentinden en iyi çıkarım sonucunu üretir (DB'ye yazmaz).
 * Eval betiği ve web "parser üret" akışı da bunu kullanır.
 *
 * @param {string} text - segment metni (pdftotext -layout)
 * @param {object} [ctx]
 * @param {string|null} [ctx.rawText] - kerning onarımı için -raw metin
 * @param {object|null} [ctx.qr] - bu segmentin karekodu (readPdfQrs çıktısı)
 * @param {object} [ctx.options] - LLM seçenekleri; autoGenerateParser:false LLM'i kapatır
 * @returns {Promise<null | { name, type, result, validation, qrNotlari?, qrDogrulandi?, llmUretildi? }>}
 */
async function extractSegment(text, { rawText = null, qr = null, options = {}, log = console.log } = {}) {
  const adaylar = dispatchAll(text, { rawText }).map((a) => applyQr(a, qr));
  adaylar.sort((a, b) => b.validation.skor - a.validation.skor);
  let best = adaylar[0] || null;

  const esik = envInt('LLM_MIN_SKOR', 70);
  const yetersiz = () => !best || best.validation.durum !== 'BASARILI' || best.validation.skor < esik;

  // Etiketleri resimde kalan belgede eksik bilgi metinde hiç yoktur: LLM de bulamaz.
  if (yetersiz() && !best?.result.etiketsiz && llmAllowed(options)) {
    const fp = templateFingerprint(text);
    const mevcut = findByFingerprint(fp);
    const sebep = !best ? 'Tanınmayan şablon' : `${best.name} → ${best.validation.durum} (skor ${best.validation.skor})`;

    if (!options.force && recentlyFailed(fp)) {
      log(`[Ingest] ${sebep}; bu şablon için LLM üretimi yakın zamanda başarısız oldu, atlanıyor.`);
    } else {
      log(`[Ingest] ${sebep}; maskeli metinden LLM ile parser üretiliyor...`);
      try {
        const gen = await generateValidatedParser({
          text, rawText, baselineSkor: best?.validation.skor ?? 0, options, log,
        });
        if (gen.success) {
          const name = mevcut ? mevcut.name : `dynamic_${fp}`;
          registerDynamicExtractor(name, gen.code, {
            fingerprint: fp, provider: gen.provider, model: gen.model,
            skor: gen.validation.skor, denemeSayisi: gen.attempts,
          });
          log(`[Ingest] Parser kaydedildi: ${name} (skor ${gen.validation.skor}, ${gen.attempts} deneme)`);
          const aday = applyQr({ name, type: 'dynamic', result: gen.result, validation: gen.validation, llmUretildi: true }, qr);
          if (better(aday, best)) best = aday;
        } else {
          log(`[Ingest] LLM parser üretimi başarısız: ${gen.error}`);
          recordFailure(fp, gen.error, gen.gecici);
        }
      } catch (err) {
        log(`[Ingest] LLM parser üretimi sırasında hata: ${err.message}`);
        recordFailure(fp, err.message);
      }
    }

    if (yetersiz() && directExtractEnabled(options)) {
      const d = await directExtract(text, { rawText, options });
      if (d.success) {
        const aday = applyQr({ name: 'llm_direct', type: 'llm-direct', result: d.result, validation: d.validation }, qr);
        if (better(aday, best)) best = aday;
      } else {
        log(`[Ingest] Doğrudan çıkarım yapılamadı: ${d.error}`);
      }
    }
  }

  return best;
}

const kalemSayisi = (db, id) => db.prepare('SELECT COUNT(*) AS n FROM items WHERE document_id = ?').get(id).n;

/** Belgenin kaydı panelden elle düzeltilmişse KORUNDU sonucu, değilse null. */
function korunanSonuc(db, header, options) {
  const kayit = db && !options.elleDuzeltileniEz ? oncekiKayit(db, header) : null;
  if (!kayit || !kayit.elle_duzeltildi) return null;
  return {
    durum: 'KORUNDU',
    mesaj: 'Bu belge panelden elle düzeltilmiş; düzeltmeler korundu, kayıt değiştirilmedi.',
    document_id: kayit.id,
    belge_no: kayit.belge_no,
    ettn: kayit.ettn,
    kalem_sayisi: kalemSayisi(db, kayit.id),
  };
}

/**
 * Seçilen adayı parse notlarıyla birlikte DB'ye yazar ve belge sonucunu döndürür.
 * Panelden elle düzeltilmiş kayıt, options.elleDuzeltileniEz verilmedikçe
 * ezilmez; sonuç durumu KORUNDU olur.
 * @param {{ dosya_ozeti?: string|null, dosya_sirasi?: number }} [konum]
 */
function finalizeSegment(db, aday, kaynak_dosya, options = {}, konum = {}) {
  const { validation } = aday;
  const header = { ...aday.result.header, kaynak_dosya, ...konum };
  const items = aday.result.items;

  const onceki = db ? oncekiKayit(db, header) : null;
  const xmlden = aday.type === 'xml' || aday.type === 'xml-dosya';
  const pdf = /\.pdf$/i;
  // XML'i yüklenmiş belgenin PDF'i gelince yalnız görüntüsü olarak bağlanır:
  // metinden okunan değer resmi XML'in yerini almaz.
  const xmlKaydi = onceki && !xmlden && /^📄/.test(onceki.parse_notu || '') && !(onceki.elle_duzeltildi && options.elleDuzeltileniEz);
  if (xmlKaydi && (pdf.test(kaynak_dosya) || !pdf.test(onceki.kaynak_dosya))) {
    db.prepare('UPDATE documents SET kaynak_dosya = ?, dosya_ozeti = ?, dosya_sirasi = ? WHERE id = ?')
      .run(kaynak_dosya, konum.dosya_ozeti ?? null, konum.dosya_ozeti ? konum.dosya_sirasi : null, onceki.id);
  }
  const korunan = korunanSonuc(db, header, options);
  if (korunan) return { ...korunan, extractor: aday.name, kaynak: aday.type };
  if (xmlKaydi) {
    return {
      durum: onceki.parse_durumu, mesaj: 'Bilgiler bu belgenin XML\'inden okunmuştu, değişmedi; dosya görüntüsü olarak bağlandı.',
      document_id: onceki.id, belge_no: onceki.belge_no, ettn: onceki.ettn, kalem_sayisi: kalemSayisi(db, onceki.id),
      extractor: aday.name, kaynak: aday.type,
    };
  }
  // XML'in görüntüsü yoktur: belgenin PDF'i ya da fotoğrafı zaten varsa o kalır.
  if (aday.type === 'xml-dosya' && onceki && !/\.xml$/i.test(onceki.kaynak_dosya)) {
    for (const k of ['kaynak_dosya', 'dosya_ozeti', 'dosya_sirasi']) header[k] = onceki[k];
  }

  const parcalar = [];
  if (KAYNAK_ETIKETI[aday.type]) parcalar.push(KAYNAK_ETIKETI[aday.type]);
  if (aday.qrDogrulandi) {
    parcalar.push(aday.qrNotlari && aday.qrNotlari.length ? aday.qrNotlari.join('; ') : 'QR doğrulandı');
  }
  parcalar.push(...(aday.result.notlar || []), ...validation.notlar);
  parcalar.push(...validation.uyarilar.filter((u) => !/kontrol basamağı|Eksik alan/.test(u)).map((u) => `Uyarı: ${u}`));

  header.parse_durumu = validation.durum;
  header.parse_notu = parcalar.length ? parcalar.join('; ') : null;

  let document_id;
  if (db) document_id = upsertDocument(db, header, items, { tarafiKoru: aday.type === 'foto' });
  if (aday.type === 'dynamic' && !aday.llmUretildi) recordDynamicOutcome(aday.name, validation.durum === 'BASARILI');

  return {
    durum: validation.durum,
    mesaj: header.parse_notu,
    document_id,
    belge_no: header.belge_no ?? null,
    ettn: header.ettn ?? null,
    kalem_sayisi: items.length,
    extractor: aday.name,
    kaynak: aday.type,
    skor: validation.skor,
    is_dynamic_parser: aday.type === 'dynamic' || aday.type === 'llm-direct',
  };
}

/**
 * Tek bir belge segmentini (bir faturanın metni) işler.
 * @returns {Promise<{durum: string, mesaj: string|null, document_id?: number, belge_no?: string|null, ettn?: string|null, kalem_sayisi?: number, extractor?: string}>}
 */
async function ingestSegment(db, segmentText, kaynak_dosya, rawText, options = {}, qr = null, konum = {}) {
  const aday = await extractSegment(segmentText, { rawText, qr, options });
  if (!aday) {
    const korunan = korunanSonuc(db, { kaynak_dosya, ...konum }, options);
    if (korunan) return korunan;
    return { durum: 'TANINMAYAN', mesaj: 'Belge düzeni tanınmadı; alanları panelden elle girebilirsiniz' };
  }
  return finalizeSegment(db, aday, kaynak_dosya, options, konum);
}

/**
 * @param {object|null} db - DatabaseSync; null ise DB'ye yazılmaz (dry-run)
 * @param {string} pdfPath - PDF'in diskteki tam yolu
 * @param {string} kaynak_dosya - DB'ye yazılacak kaynak dosya etiketi
 * @param {object} [options] - Opsiyonel ingest/LLM parametreleri
 *   (embeddedXml:false / qr:false ilgili kaynağı kapatır;
 *   elleDuzeltileniEz:true panelden düzeltilmiş kaydın üzerine yazar)
 * @returns {Promise<{durum: 'BASARILI'|'KORUNDU'|'SUPHELI'|'HATALI'|'TANINMAYAN', mesaj: string|null, belge_sayisi: number, belgeler: object[], document_id?: number, belge_no?: string|null, ettn?: string|null, kalem_sayisi?: number, extractor?: string}>}
 *   Dosyada birden çok fatura varsa `belgeler` her biri için ayrı sonuç
 *   içerir; üst seviye alanlar geriye dönük uyumluluk için ilk belgeden
 *   (durum ise en kötüsünden) türetilir.
 */
async function ingestPdf(db, pdfPath, kaynak_dosya, options = {}) {
  const belgeler = [];
  let dosya_ozeti = null;
  try { dosya_ozeti = ozet(fs.readFileSync(pdfPath)); } catch { /* okunamayan dosyanın hatasını pdfToText bildirir */ }

  // 1. Gömülü UBL XML: varsa metin ayrıştırmaya gerek yok.
  const xmlBelgeleri = options.embeddedXml === false ? [] : await readEmbeddedUbl(pdfPath);
  if (xmlBelgeleri.length) {
    return aggregate(xmlBelgeleri.map(({ result }, dosya_sirasi) => xmlKaydet(db, result, 'xml', kaynak_dosya, options, { dosya_ozeti, dosya_sirasi })));
  }

  let text;
  try {
    text = await pdfToText(pdfPath);
  } catch (err) {
    const document_id = db ? saveError(db, kaynak_dosya, err.message, { dosya_ozeti }) : undefined;
    return { durum: 'HATALI', mesaj: err.message, document_id, belge_sayisi: 0, belgeler: [] };
  }

  // Kerning onarımı için -raw çıktısı; alınamazsa onarımsız devam edilir.
  let rawText = null;
  try {
    rawText = await pdfToTextRaw(pdfPath);
  } catch { /* onarım opsiyonel */ }

  // Taranmış (resim) PDF: okunacak metin yok, hiçbir şablon sonuç veremez.
  if (text.replace(/\s/g, '').length < 30) {
    const mesaj = 'PDF metin içermiyor (taranmış görüntü). Satıcıdan orijinal e-Fatura PDF\'ini isteyin ya da belgeyi panelden elle girin.';
    const document_id = db ? saveError(db, kaynak_dosya, mesaj, { dosya_ozeti }) : undefined;
    return { durum: 'HATALI', mesaj, document_id, belge_sayisi: 0, belgeler: [] };
  }

  const segments = splitIntoDocuments(text);
  const qrs = options.qr === false ? [] : await readPdfQrs(pdfPath, { maxPages: Math.min(50, (text.match(/\f/g) || []).length + 1) });
  for (const [dosya_sirasi, seg] of segments.entries()) {
    const qr = findQrForSegment(qrs, seg, segments.length === 1);
    const bResult = await ingestSegment(db, seg, kaynak_dosya, rawText, options, qr, { dosya_ozeti, dosya_sirasi });
    belgeler.push(bResult);
  }

  // Tanınmayan belge kaybolmasın: "Gözden Geçir"de görünür, elle doldurulabilir.
  const taninmayan = belgeler.filter((b) => b.durum === 'TANINMAYAN');
  if (db && taninmayan.length) {
    const document_id = saveError(db, kaynak_dosya, taninmayan.length > 1
      ? `${taninmayan.length} belge tanınmadı` : taninmayan[0].mesaj, { dosya_ozeti, dosya_sirasi: belgeler.indexOf(taninmayan[0]) });
    for (const b of taninmayan) b.document_id = document_id;
  }

  return aggregate(belgeler);
}

function xmlKaydet(db, ham, type, kaynak_dosya, options, konum) {
  const result = hesaplaTutarlar(ham, { matrahKesin: ham.header.kdv_matrahi != null });
  const validation = validateDocument(result.header, result.items);
  return finalizeSegment(db, { name: type === 'xml' ? 'embeddedUbl' : 'ublXml', type, result, validation }, kaynak_dosya, options, konum);
}

/**
 * Ayrı indirilmiş e-Fatura / e-İrsaliye XML dosyasını kaydeder. Dönüş biçimi ingestPdf ile aynıdır.
 * Fatura ya da irsaliye olmayan XML (ör. kabul/ret yanıtı) kaydedilmez.
 */
async function ingestXml(db, xmlYolu, kaynak_dosya, options = {}) {
  const bayt = fs.readFileSync(xmlYolu);
  const sonuclar = ublBelgeleri(xmlMetni(bayt));
  if (!sonuclar.length) {
    return { durum: 'HATALI', mesaj: 'Bu XML bir e-Fatura ya da e-İrsaliye değil; kaydedilmedi.', belge_sayisi: 0, belgeler: [] };
  }
  const dosya_ozeti = ozet(bayt);
  return aggregate(sonuclar.map((ham, dosya_sirasi) => xmlKaydet(db, ham, 'xml-dosya', kaynak_dosya, options, { dosya_ozeti, dosya_sirasi })));
}

/**
 * Önceki sürümlerin kayıtlarında dosya özeti yoktur. ETTN'siz ya da elle
 * düzeltilmiş olanların özeti diskteki dosyadan tamamlanır ki aynı dosya
 * yeniden yüklenince tanınsın. Birden çok belgeli dosyada sıra bilinemez.
 */
function ozetleriTamamla(db, dosyaYolu) {
  const eksik = db.prepare(`SELECT id, kaynak_dosya FROM documents d WHERE dosya_ozeti IS NULL AND (ettn IS NULL OR elle_duzeltildi = 1)
    AND (SELECT COUNT(*) FROM documents x WHERE x.kaynak_dosya = d.kaynak_dosya) = 1`).all();
  const yaz = db.prepare('UPDATE documents SET dosya_ozeti = ?, dosya_sirasi = 0 WHERE id = ?');
  for (const d of eksik) {
    const yol = dosyaYolu(d.kaynak_dosya);
    if (yol) try { yaz.run(ozet(fs.readFileSync(yol)), d.id); } catch { /* dosya okunamıyor: özet boş kalır */ }
  }
}

/** Klasördeki fotoğraf daha önce okundu mu? Yapay zeka yanıt vermediyse yeniden denenir. */
function fotografIslendi(db, resimYolu) {
  let h;
  try { h = ozet(fs.readFileSync(resimYolu)); } catch { return false; }
  return Boolean(db.prepare(`SELECT 1 FROM islenen_fotograflar WHERE dosya_ozeti = ?
    UNION SELECT 1 FROM documents WHERE dosya_ozeti = ? AND (parse_durumu <> 'HATALI' OR elle_duzeltildi = 1)`).get(h, h));
}
function fotografiIsaretle(db, resimYolu) {
  db.prepare('INSERT OR IGNORE INTO islenen_fotograflar (dosya_ozeti) VALUES (?)').run(ozet(fs.readFileSync(resimYolu)));
}

/**
 * Fiş / slip fotoğrafını yapay zekayla okuyup kaydeder. Dönüş biçimi ingestPdf ile aynıdır.
 * Okunamayan fotoğraf HATALI kaydolur; panelden elle doldurulabilir.
 */
async function ingestFotograf(db, resimYolu, kaynak_dosya, options = {}) {
  const resim = fs.readFileSync(resimYolu);
  const dosya_ozeti = ozet(resim);
  const { ham, error, gecici } = await fotografiOku(resim, options);
  if (error) {
    const document_id = db ? saveError(db, kaynak_dosya, error, { dosya_ozeti, tip: 'FIS' }) : undefined;
    return { durum: 'HATALI', mesaj: error, gecici: Boolean(gecici), document_id, belge_sayisi: 0, belgeler: [] };
  }
  const { header, items, sorunlar } = fistenBelge(ham);

  // Faturanın PDF'i fotoğraftan güvenilirdir: slip onun kaydını ezmez.
  const pdfli = db && header.ettn
    ? db.prepare("SELECT id, belge_no FROM documents WHERE ettn = ? AND parse_durumu <> 'HATALI' AND kaynak_dosya LIKE '%.pdf'").get(header.ettn)
    : null;
  if (pdfli) {
    return aggregate([{
      durum: 'KORUNDU', mesaj: 'Bu faturanın PDF\'i zaten arşivde; kayıt değiştirilmedi.',
      document_id: pdfli.id, belge_no: pdfli.belge_no, ettn: header.ettn, kaynak: 'foto', pdf_kayitli: true,
    }]);
  }

  const validation = validateDocument(header, items);
  if (sorunlar.length) {
    validation.notlar.unshift(...sorunlar);
    if (validation.durum === 'BASARILI') validation.durum = 'SUPHELI';
    validation.skor = Math.max(0, validation.skor - 10 * sorunlar.length);
  }
  return aggregate([finalizeSegment(db, { name: 'fotograf', type: 'foto', result: { header, items }, validation }, kaynak_dosya, options, { dosya_ozeti, dosya_sirasi: 0 })]);
}

function aggregate(belgeler) {
  if (belgeler.length === 1) {
    return { ...belgeler[0], belge_sayisi: 1, belgeler };
  }

  const durum = belgeler.reduce(
    (worst, b) => (DURUM_SIRASI[b.durum] > DURUM_SIRASI[worst] ? b.durum : worst),
    'BASARILI'
  );
  const sorunlar = belgeler
    .filter((b) => b.mesaj)
    .map((b) => `${b.belge_no ?? b.ettn ?? '?'}: ${b.mesaj}`);
  const kalemToplam = belgeler.reduce((sum, b) => sum + (b.kalem_sayisi ?? 0), 0);

  return {
    durum,
    mesaj: sorunlar.length ? sorunlar.join(' | ') : `${belgeler.length} belge çıkarıldı`,
    belge_sayisi: belgeler.length,
    belgeler,
    document_id: belgeler[0].document_id,
    belge_no: belgeler[0].belge_no ?? null,
    ettn: belgeler[0].ettn ?? null,
    kalem_sayisi: kalemToplam,
    extractor: belgeler[0].extractor,
  };
}

/**
 * VKN/TCKN'ye göre taraflar tablosunda arar; varsa günceller (yeni bilgi
 * varsa doldurur), yoksa oluşturur. Böylece aynı satıcı/alıcı her faturada
 * tekrar tekrar yazılmaz. VKN/TCKN yoksa eşleştirme güvenilir olmadığından
 * her seferinde yeni bir kayıt açılır.
 *
 * Panelden düzeltilmiş tarafta faturadan gelen bilgi yalnız boş alanları
 * doldurur; fotoğraftan okunan bilgi de (koru:true) öyledir. elle:true
 * (panelden giriş) yazar ve kaydı düzeltilmiş işaretler.
 */
function findOrCreateTaraf(db, fields, { elle = false, koru = false } = {}) {
  const unvan = fields.unvan ?? null;
  const vkn_tckn = fields.vkn_tckn ?? null;
  const vergi_dairesi = fields.vergi_dairesi ?? null;
  const adres = fields.adres ?? null;
  const eposta = fields.eposta ?? null;
  const telefon = fields.telefon ?? null;

  if (!unvan && !vkn_tckn) return null;

  if (vkn_tckn) {
    const existing = db.prepare('SELECT id, elle_duzeltildi FROM taraflar WHERE vkn_tckn = ?').get(vkn_tckn);
    if (existing) {
      if ((existing.elle_duzeltildi || koru) && !elle) {
        db.prepare(`
          UPDATE taraflar SET
            vergi_dairesi = COALESCE(vergi_dairesi, :vergi_dairesi),
            adres = COALESCE(adres, :adres),
            eposta = COALESCE(eposta, :eposta),
            telefon = COALESCE(telefon, :telefon)
          WHERE id = :id
        `).run({ vergi_dairesi, adres, eposta, telefon, id: existing.id });
        return existing.id;
      }
      // unvan da COALESCE ile: bu belgeden unvan çıkarılamadıysa mevcut
      // unvanı NULL ile ezme (unvan NOT NULL — aksi halde hata da atar)
      db.prepare(`
        UPDATE taraflar SET
          unvan = COALESCE(:unvan, unvan),
          vergi_dairesi = COALESCE(:vergi_dairesi, vergi_dairesi),
          adres = COALESCE(:adres, adres),
          eposta = COALESCE(:eposta, eposta),
          telefon = COALESCE(:telefon, telefon),
          elle_duzeltildi = MAX(elle_duzeltildi, :elle)
        WHERE id = :id
      `).run({ unvan, vergi_dairesi, adres, eposta, telefon, elle: elle ? 1 : 0, id: existing.id });
      return existing.id;
    }
  }

  const result = db.prepare(`
    INSERT INTO taraflar (unvan, vkn_tckn, vergi_dairesi, adres, eposta, telefon, elle_duzeltildi)
    VALUES (:unvan, :vkn_tckn, :vergi_dairesi, :adres, :eposta, :telefon, :elle)
  `).run({ unvan: unvan || vkn_tckn, vkn_tckn, vergi_dairesi, adres, eposta, telefon, elle: elle ? 1 : 0 });

  return Number(result.lastInsertRowid);
}

/**
 * Aynı belgenin arşivdeki kaydı: önce ETTN, sonra aynı dosyadaki aynı sıra
 * (ETTN okunamamış ya da panelden düzeltilmişse). Dosya özeti olmayan eski
 * kayıtlarda dosya yolu ile belge no birlikte aranır.
 */
function oncekiKayit(db, { ettn = null, belge_no = null, kaynak_dosya = null, dosya_ozeti = null, dosya_sirasi = 0 }) {
  const bul = (kosul, ...p) => db.prepare(`SELECT id, belge_no, ettn, satici_id, alici_id, fatura_no, olusturma_tarihi, elle_duzeltildi,
      iptal, kaynak_dosya, dosya_ozeti, dosya_sirasi, parse_durumu, parse_notu
    FROM documents WHERE ${kosul} ORDER BY elle_duzeltildi DESC, id LIMIT 1`).get(...p);
  return (ettn && bul('ettn = ?', ettn))
    || (dosya_ozeti && bul('dosya_ozeti = ? AND dosya_sirasi = ? AND (ettn IS NULL OR ? IS NULL OR elle_duzeltildi = 1)', dosya_ozeti, dosya_sirasi, ettn))
    || (belge_no && bul('dosya_ozeti IS NULL AND kaynak_dosya = ? AND belge_no = ? AND (ettn IS NULL OR ? IS NULL)', kaynak_dosya, belge_no, ettn))
    || null;
}

/**
 * Yeniden aktarılan belgenin tarafı. Önceki kaydın tarafı korunur: VKN'si
 * okunamayan firmaya girilmiş ödemeler ile panelden düzeltilen VKN kaybolmaz.
 */
function belgeTarafi(db, alanlar, oncekiId, secenek) {
  const onceki = oncekiId == null ? null : db.prepare('SELECT id, vkn_tckn, elle_duzeltildi FROM taraflar WHERE id = ?').get(oncekiId);
  const vkn = alanlar.vkn_tckn ?? null;
  if (!onceki || (vkn && onceki.vkn_tckn === vkn)) return findOrCreateTaraf(db, alanlar, secenek);
  if (vkn && !onceki.elle_duzeltildi) {
    if (onceki.vkn_tckn) return findOrCreateTaraf(db, alanlar, secenek);
    // VKN bu kez okundu: firma kayıtlıysa ödemeler ona taşınır, değilse aynı kayıt tamamlanır.
    const kayitli = db.prepare('SELECT id FROM taraflar WHERE vkn_tckn = ?').get(vkn);
    if (kayitli) db.prepare('UPDATE odemeler SET taraf_id = ? WHERE taraf_id = ?').run(kayitli.id, onceki.id);
    else db.prepare('UPDATE taraflar SET vkn_tckn = ? WHERE id = ?').run(vkn, onceki.id);
    return findOrCreateTaraf(db, alanlar, secenek);
  }
  const { unvan = null, vergi_dairesi = null, adres = null, eposta = null, telefon = null } = alanlar;
  db.prepare(`
    UPDATE taraflar SET
      unvan = CASE WHEN elle_duzeltildi = 1 OR vkn_tckn IS NOT NULL THEN unvan ELSE COALESCE(:unvan, unvan) END,
      vergi_dairesi = COALESCE(vergi_dairesi, :vergi_dairesi),
      adres = COALESCE(adres, :adres),
      eposta = COALESCE(eposta, :eposta),
      telefon = COALESCE(telefon, :telefon)
    WHERE id = :id
  `).run({ unvan, vergi_dairesi, adres, eposta, telefon, id: onceki.id });
  return onceki.id;
}

/** @returns {number} eklenen belgenin id'si; yeniden aktarımda id değişmez */
function upsertDocument(db, header, items, { tarafiKoru = false } = {}) {
  const saticiAlanlari = {
    unvan: header.satici_unvan,
    vkn_tckn: header.satici_vkn_tckn,
    vergi_dairesi: header.satici_vergi_dairesi,
    adres: header.satici_adres,
    eposta: header.satici_eposta,
    telefon: header.satici_telefon,
  };
  const aliciAlanlari = {
    unvan: header.alici_unvan,
    vkn_tckn: header.alici_vkn_tckn,
    vergi_dairesi: header.alici_vergi_dairesi,
    adres: header.alici_adres,
    eposta: header.alici_eposta,
    telefon: header.alici_telefon,
  };

  const insertDoc = db.prepare(`
    INSERT INTO documents (
      id, olusturma_tarihi, belge_tipi, belge_no, ettn, duzenleme_tarihi, duzenleme_zamani,
      senaryo, fatura_tipi, satici_id, alici_id,
      mal_hizmet_toplam_tutari, toplam_iskonto, kdv_matrahi, hesaplanan_kdv_toplam, vergiler_dahil_toplam_tutar, odenecek_tutar,
      para_birimi, doviz_kuru, diger_vergiler, tevkifat_tutari, stopaj_tutari, vade_tarihi, irsaliye_nolari, fatura_no,
      notlar, kaynak_dosya, dosya_ozeti, dosya_sirasi, parse_durumu, parse_notu, iptal
    ) VALUES (
      :id, COALESCE(:olusturma_tarihi, CURRENT_TIMESTAMP), :belge_tipi, :belge_no, :ettn, :duzenleme_tarihi, :duzenleme_zamani,
      :senaryo, :fatura_tipi, :satici_id, :alici_id,
      :mal_hizmet_toplam_tutari, :toplam_iskonto, :kdv_matrahi, :hesaplanan_kdv_toplam, :vergiler_dahil_toplam_tutar, :odenecek_tutar,
      :para_birimi, :doviz_kuru, :diger_vergiler, :tevkifat_tutari, :stopaj_tutari, :vade_tarihi, :irsaliye_nolari, :fatura_no,
      :notlar, :kaynak_dosya, :dosya_ozeti, :dosya_sirasi, :parse_durumu, :parse_notu, :iptal
    )
  `);

  const insertItem = db.prepare(`
    INSERT INTO items (document_id, sira_no, aciklama, miktar, birim, birim_fiyat, iskonto_orani, iskonto_tutari, net_satir_tutari, kdv_orani, kdv_tutari, mal_hizmet_tutari)
    VALUES (:document_id, :sira_no, :aciklama, :miktar, :birim, :birim_fiyat, :iskonto_orani, :iskonto_tutari, :net_satir_tutari, :kdv_orani, :kdv_tutari, :mal_hizmet_tutari)
  `);

  db.exec('BEGIN');
  try {
    // Aynı belge varsa sil-yeniden-yaz. DELETE, INSERT ile aynı transaction
    // içinde: insert başarısız olursa eski kayıt da geri gelir.
    // Elle bağlanan fatura, iptal işareti ve tarafların ödemeleri yeni kayda taşınır.
    const onceki = oncekiKayit(db, header);
    const satici_id = belgeTarafi(db, saticiAlanlari, onceki?.satici_id, { koru: tarafiKoru });
    const alici_id = belgeTarafi(db, aliciAlanlari, onceki?.alici_id, { koru: tarafiKoru });
    if (onceki) db.prepare('DELETE FROM documents WHERE id = ?').run(onceki.id);
    // Aynı dosya daha önce HATALI olarak kaydedildiyse (ETTN'siz), bu başarılı
    // parse o kaydın yerini alır — mükerrer satır birikmesin. Elle doldurulmuş kayıt silinmez.
    db.prepare("DELETE FROM documents WHERE kaynak_dosya = ? AND parse_durumu = 'HATALI' AND elle_duzeltildi = 0")
      .run(header.kaynak_dosya);

    const result = insertDoc.run({
      id: onceki?.id ?? null,
      olusturma_tarihi: onceki?.olusturma_tarihi ?? null,
      belge_tipi: header.belge_tipi ?? 'FATURA',
      belge_no: header.belge_no ?? null,
      ettn: header.ettn ?? null,
      duzenleme_tarihi: isoTarih(header.duzenleme_tarihi),
      duzenleme_zamani: header.duzenleme_zamani ?? null,
      senaryo: header.senaryo ?? null,
      fatura_tipi: header.fatura_tipi ?? null,
      satici_id: satici_id ?? null,
      alici_id: alici_id ?? null,
      mal_hizmet_toplam_tutari: header.mal_hizmet_toplam_tutari ?? null,
      toplam_iskonto: header.toplam_iskonto ?? null,
      kdv_matrahi: header.kdv_matrahi ?? null,
      hesaplanan_kdv_toplam: header.hesaplanan_kdv_toplam ?? null,
      vergiler_dahil_toplam_tutar: header.vergiler_dahil_toplam_tutar ?? null,
      odenecek_tutar: header.odenecek_tutar ?? null,
      para_birimi: header.para_birimi ?? null,
      doviz_kuru: header.doviz_kuru ?? null,
      diger_vergiler: header.diger_vergiler ?? null,
      tevkifat_tutari: header.tevkifat_tutari ?? null,
      stopaj_tutari: header.stopaj_tutari ?? null,
      vade_tarihi: isoTarih(header.vade_tarihi),
      irsaliye_nolari: header.irsaliye_nolari ?? null,
      fatura_no: onceki?.fatura_no ?? null,
      notlar: header.notlar ?? null,
      kaynak_dosya: header.kaynak_dosya,
      dosya_ozeti: header.dosya_ozeti ?? null,
      dosya_sirasi: header.dosya_ozeti ? header.dosya_sirasi ?? 0 : null,
      parse_durumu: header.parse_durumu ?? 'BASARILI',
      parse_notu: header.parse_notu ?? null,
      iptal: onceki?.iptal ?? 0,
    });
    const document_id = Number(result.lastInsertRowid);
    for (const item of items) {
      insertItem.run({
        sira_no: item.sira_no ?? null,
        aciklama: item.aciklama ?? null,
        miktar: item.miktar ?? null,
        birim: item.birim ?? null,
        birim_fiyat: item.birim_fiyat ?? null,
        iskonto_orani: item.iskonto_orani ?? 0,
        iskonto_tutari: item.iskonto_tutari ?? 0,
        net_satir_tutari: item.net_satir_tutari ?? null,
        kdv_orani: item.kdv_orani ?? null,
        kdv_tutari: item.kdv_tutari ?? null,
        mal_hizmet_tutari: item.mal_hizmet_tutari ?? null,
        document_id,
      });
    }
    // VKN'si sonradan okunan firmanın sahipsiz kalan eski kaydı listede birikmesin.
    for (const id of onceki ? [onceki.satici_id, onceki.alici_id] : []) {
      db.prepare(`DELETE FROM taraflar WHERE id = ? AND vkn_tckn IS NULL AND elle_duzeltildi = 0
        AND NOT EXISTS (SELECT 1 FROM documents WHERE satici_id = taraflar.id OR alici_id = taraflar.id)
        AND NOT EXISTS (SELECT 1 FROM odemeler WHERE taraf_id = taraflar.id)`).run(id);
    }
    db.exec('COMMIT');
    return document_id;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function saveError(db, kaynak_dosya, mesaj, { dosya_ozeti = null, dosya_sirasi = 0, tip = null } = {}) {
  // Dosya adından belge tipini tahmin et; bilinmiyorsa FATURA varsayılan
  const lower = kaynak_dosya.toLowerCase();
  const belge_tipi = tip || (lower.includes('irsaliye') ? 'IRSALIYE' : 'FATURA');
  // Okunamayan dosya panelden elle doldurulduysa ya da aynı dosya daha önce
  // okunduysa (ör. yapay zeka bu kez yanıt vermedi) o kayıt geçerlidir.
  const elle = db.prepare(`SELECT id FROM documents WHERE
    (dosya_ozeti = ? AND dosya_sirasi = ? AND (elle_duzeltildi = 1 OR iptal = 1 OR parse_durumu <> 'HATALI'))
    OR (elle_duzeltildi = 1 AND (dosya_ozeti IS NULL AND kaynak_dosya = ? AND (ettn IS NULL OR parse_durumu = 'HATALI')))`)
    .get(dosya_ozeti, dosya_sirasi, kaynak_dosya);
  if (elle) return elle.id;
  db.exec('BEGIN');
  try {
    // Aynı dosyanın önceki HATALI kaydı varsa yenisiyle değiştir (tekrar
    // ingest'te mükerrer HATALI satırları birikmesin)
    db.prepare("DELETE FROM documents WHERE (kaynak_dosya = ? OR dosya_ozeti = ?) AND parse_durumu = 'HATALI' AND elle_duzeltildi = 0")
      .run(kaynak_dosya, dosya_ozeti);
    const sonuc = db.prepare(`
      INSERT INTO documents (belge_tipi, kaynak_dosya, dosya_ozeti, dosya_sirasi, parse_durumu, parse_notu)
      VALUES (?, ?, ?, ?, 'HATALI', ?)
    `).run(belge_tipi, kaynak_dosya, dosya_ozeti, dosya_ozeti ? dosya_sirasi : null, mesaj);
    db.exec('COMMIT');
    return Number(sonuc.lastInsertRowid);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  ingestPdf, ingestXml, ingestFotograf, aggregate, llmAllowed, ozetleriTamamla, fotografIslendi, fotografiIsaretle, extractSegment, upsertDocument, saveError, findOrCreateTaraf,
};
