'use strict';

// Şablondan bağımsız fatura/irsaliye ayrıştırıcısı.
//
// gibStandartFatura sabit sütun sırasına ve birim listesine dayanır; düzeni
// farklı her fatura yeni regex ister. Burada satırın sütunları ise ARİTMETİKLE
// bulunur: bir satırdaki sayılar arasında
//     miktar × birim fiyat − iskonto = tutar   ve   tutar × oran = KDV
// ilişkisini sağlayan atama aranır. Sütun sırası, birim adı, para birimi ve
// başlık yazımı değişse de sonuç değişmez. Başlık alanları eş anlamlı etiket
// kümeleriyle okunur.

const { parseTrDate } = require('../donustur');
const { paraKodu } = require('../ekAlanlar');
const { hesaplaTutarlar, KDV_ORANLARI, yasalOran, yuvarla } = require('../tutarHesap');
const { tarafBilgileri } = require('./gibStandartFatura');

// ---------------------------------------------------------------------------
// Sayı hücreleri
// ---------------------------------------------------------------------------

const BIRIMLER = new Set((
  'adet ad ad. ade kg kilogram gr gram g lt litre l ml mt mt. m metre m² m2 m³ m3 mtül cm mm km ton paket pk pkt '
  + 'koli kutu çift takım tk set rulo top düzine saat sa gün ay yıl hafta dakika dk kişi sefer hizmet kwh şişe torba '
  + 'çuval bidon teneke levha plaka tabaka boy sayfa deste gros palet kasa bağ tane parça tüp kova varil poşet '
  + 'pcs pc ea hour month unit units c62 niu kgm ltr mtr mtk mtq hur mon'
).split(' '));

const trKucuk = (s) => s.toLocaleLowerCase('tr-TR');
const KATLA = { ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', İ: 'i', I: 'i', ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u', â: 'a', Â: 'a', î: 'i', Î: 'i' };
/**
 * Türkçe harfleri ve büyük/küçük farkını eşitler; uzunluk DEĞİŞMEZ, böylece
 * katlanmış metindeki konumlar asıl metinde de geçerlidir. (JS'te /i bayrağı
 * "İ" ile "i"yi eşlemez: "e-İRSALİYE" yazımı /irsaliye/i ile bulunamaz.)
 */
const katla = (s) => s.replace(/[çÇğĞıİIöÖşŞüÜâÂîÎ]/g, (c) => KATLA[c]).replace(/[A-Z]/g, (c) => c.toLowerCase());
const birimMi = (s) => BIRIMLER.has(trKucuk(s)) || BIRIMLER.has(s.toLowerCase());

const PARA = 'TL|TRY|₺|USD|EUR|GBP|\\$|€|£';
const HUCRE_RE = new RegExp(
  `(%\\s?)?(?:(${PARA})\\s?)?([-−–]\\s?)?(\\d[\\d.,]*\\d|\\d)(%|\\s%(?!\\d))?(?:\\s?(${PARA})(?![\\p{L}]))?`, 'gu'
);

/** Belgenin sayı yazımı: 'tr' (1.234,56), 'en' (1,234.56) ya da belirsiz (null). */
function sayiStili(text) {
  const tr = (text.match(/\d\.\d{3},\d{2}(?!\d)|(?<![\d.,])\d+,\d{2}(?![\d.,])/g) || []).length;
  const en = (text.match(/\d,\d{3}\.\d{2}(?!\d)|(?<![\d.,])\d+\.\d{2}(?![\d.,])/g) || []).length;
  return tr === en ? null : (tr > en ? 'tr' : 'en');
}

/**
 * Yazılan sayının olası değerleri. Belgenin yazım biçimi belirsizse "1.000"
 * hem 1000 hem 1 olabilir; hangisi olduğuna satır aritmetiği karar verir.
 */
function degerler(ham, stil = null) {
  const tr = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$|^\d+(?:,\d+)?$/.test(ham) ? parseFloat(ham.replace(/\./g, '').replace(',', '.')) : null;
  const en = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^\d+(?:\.\d+)?$/.test(ham) ? parseFloat(ham.replace(/,/g, '')) : null;
  if (stil === 'tr' && tr != null) return [tr];
  if (stil === 'en' && en != null) return [en];
  return [...new Set([tr, en].filter((x) => x != null))];
}

/** Satırdaki sayı hücrelerini konumlarıyla bulur; kelime içi sayıları eler. */
function hucreler(satir, stil = null) {
  const liste = [];
  for (const m of satir.matchAll(HUCRE_RE)) {
    const bas = m.index;
    let son = bas + m[0].length;
    if (bas > 0 && !/\s/.test(satir[bas - 1])) continue;
    // Türkçe yazımlı belgede "150.01" tutar değil stok kodudur.
    if (stil === 'tr' && /^\d+\.\d{1,2}$/.test(m[4]) && !m[1] && !m[2] && !m[5] && !m[6]) continue;
    const degerAdaylari = degerler(m[4], stil);
    if (!degerAdaylari.length) continue;
    const h = {
      bas, ham: m[4], degerler: degerAdaylari, yuzde: Boolean(m[1] || m[5]),
      para: m[2] || m[6] || null, eksi: Boolean(m[3]), birim: null,
      ondalik: (m[4].match(/[.,](\d+)$/) || [, ''])[1].length,
    };
    if (!h.yuzde && !h.para) {
      // Birim bitişik ("1,0Adet"), tek boşluklu ya da ayrı sütunda olabilir.
      const b = satir.slice(son).match(/^(\s*)([\p{L}][\p{L}\d²³.]*)(?=\s|\d|$)/u);
      if (b && birimMi(b[2])) { h.birim = b[2]; son += b[0].length; }
    }
    if (son < satir.length && !/\s/.test(satir[son]) && !h.birim) continue;
    h.son = son;
    // "1000 LİK", "42,5 R": ardından tek boşlukla kelime gelen yalın sayı
    // açıklamanın parçasıdır; satır başındaki küçük tamsayı ise sıra no olabilir.
    h.satirBasi = !satir.slice(0, bas).trim();
    h.metinBitisik = !h.para && !h.yuzde && !h.birim && /^\s\p{L}/u.test(satir.slice(son));
    if (h.metinBitisik && !h.satirBasi && /\s{2,}$/.test(satir.slice(0, bas))) {
      // Listede olmayan birim: "4,00 Makara  2.750,45"
      const b = satir.slice(son).match(/^\s(\p{L}[\p{L}.]{0,11})(?=\s{2,}|\s[₺$€£]?\d[\d.,]*[.,]\d{2}|$)/u);
      if (b) { h.birim = b[1]; h.son = son + b[0].length; h.metinBitisik = false; }
    }
    liste.push(h);
  }
  // Hücre sayılması için bir yanından sütun boşluğu, satır kenarı ya da geçerli
  // bir komşu hücre gerekir ("A4 80 GR KAĞIT" içindeki 80 hücre değildir).
  const bitisik = (a, b) => !satir.slice(a.son, b.bas).trim();
  liste.forEach((h, i) => {
    const once = satir.slice(0, h.bas);
    h.sol = !once.trim() || /\s{2,}$/.test(once) || (i > 0 && liste[i - 1].sol && bitisik(liste[i - 1], h));
  });
  for (let i = liste.length - 1; i >= 0; i--) {
    const h = liste[i];
    const sonra = satir.slice(h.son);
    h.sag = !sonra.trim() || /^\s{2,}/.test(sonra)
      || (i + 1 < liste.length && liste[i + 1].sag && bitisik(h, liste[i + 1]));
  }
  return liste.filter((h) => (h.sol || h.sag) && (!h.metinBitisik || (h.satirBasi && h.ondalik === 0 && h.degerler[0] <= 999)));
}

// ---------------------------------------------------------------------------
// Satır aritmetiği
// ---------------------------------------------------------------------------

function yakin(a, b, tol) {
  return Math.abs(a - b) <= tol + 1e-9;
}

/**
 * Hücrelere rol atar. Her (miktar, fiyat) çifti için tutar, iskonto ve KDV'yi
 * sağlayan hücreler aranır; en çok hücreyi açıklayan atama kazanır.
 * @returns {null | { puan, miktar, fiyat, tutar, iskonto, iskontoOrani, oran, kdv, kullanilan: Set }}
 */
function satirCoz(hucre) {
  const yuzdeler = hucre.filter((h) => h.yuzde);
  const sayilar = hucre.filter((h) => !h.yuzde);
  if (sayilar.length < 2 || sayilar.length > 14) return null;
  // "KDV %" başlıklı sütunda oran yüzde işaretsiz yazılabilir.
  const oranAdaylari = [
    ...yuzdeler.map((h) => ({ h, v: h.degerler[0] })),
    ...sayilar.filter((h) => !h.para && !h.birim && KDV_ORANLARI.includes(h.degerler[0])).map((h) => ({ h, v: h.degerler[0], zayif: true })),
  ];
  let enIyi = null;

  const dene = (qh, q, ph, p) => {
    const brut = q * p;
    if (!(brut > 0)) return;
    const kalan = sayilar.filter((h) => h !== qh && h !== ph);
    const fiyatTol = Math.min(Math.max(0.011, q * 0.5 * 10 ** -Math.max(ph.ondalik, 2)), Math.max(0.011, brut * 0.01));

    const kur = (tutar, th, iskonto, dh, oranH, brutH = null) => {
      const net = tutar;
      const kullanilan = new Set([qh, ph]);
      let puan = 0;
      if (th) { kullanilan.add(th); puan += 10; }
      if (brutH) { kullanilan.add(brutH); puan += 10; }
      if (dh) { kullanilan.add(dh); puan += oranH ? 3 : 1; }
      if (iskonto > brut / 2) puan -= 4;
      if (oranH) { kullanilan.add(oranH); puan += 2; }
      // KDV: tutar × oran bir hücreyle eşleşiyor mu?
      let kdv = null;
      let oran = null;
      let oranZayif = null;
      for (const r of oranAdaylari) {
        if (kullanilan.has(r.h)) continue;
        const beklenen = (net * r.v) / 100;
        const kh = kalan.find((h) => !kullanilan.has(h) && h !== r.h
          && h.degerler.some((v) => yakin(v, beklenen, Math.max(0.011, beklenen * 0.0005))));
        if (kh && (kdv == null || (oranZayif && !r.zayif) || (kdv.v === 0 && beklenen > 0))) {
          kdv = { h: kh, v: kh.degerler.find((v) => yakin(v, beklenen, Math.max(0.011, beklenen * 0.0005))) };
          oran = r; oranZayif = r.zayif;
        }
      }
      if (kdv) { kullanilan.add(kdv.h); kullanilan.add(oran.h); puan += 6; }
      else {
        // Oran var, KDV tutarı sütunu yok: yasal oranı al.
        const r = oranAdaylari.filter((x) => !kullanilan.has(x.h) && !x.zayif && KDV_ORANLARI.includes(x.v)).pop();
        if (r) { oran = r; kullanilan.add(r.h); puan += 2; }
      }
      // KDV dahil satır toplamı sütunu
      if (oran) {
        const dahil = net * (1 + oran.v / 100);
        const ih = kalan.find((h) => !kullanilan.has(h) && h.degerler.some((v) => yakin(v, dahil, Math.max(0.011, dahil * 0.0005))));
        if (ih) { kullanilan.add(ih); puan += 1; }
      }
      // Birim fiyat KDV dahil: miktar × fiyat = tutar + KDV
      if (th && !iskonto && kdv && kdv.v > 0 && yakin(brut, tutar + kdv.v, fiyatTol + 0.02)) puan += 3;
      if (qh.birim) puan += 3;
      if (qh.sira || ph.sira) puan -= 5;
      if (qh.para) puan -= 6;
      if (ph.birim) puan -= 4;
      if (ph.para) puan += 1;
      if (ph.ondalik >= 2) puan += 1;
      if (qh.bas < ph.bas) puan += 2;
      if (th && ph.bas < th.bas) puan += 2;
      // Açıklanamayan her tutar hücresi atamanın yanlış olabileceğini gösterir.
      for (const h of sayilar) if (!kullanilan.has(h) && (h.para || h.ondalik >= 2)) puan -= 2;
      for (const h of yuzdeler) if (!kullanilan.has(h) && h.degerler[0] !== 0) puan -= 1;
      if (!enIyi || puan > enIyi.puan) {
        enIyi = {
          puan, miktar: q, birim: qh.birim, fiyat: p, tutar: th ? th.degerler.find((v) => yakin(v, tutar, fiyatTol + 0.011)) ?? tutar : (brutH ? yuvarla(brut) : null),
          iskonto, iskontoOrani: oranH ? oranH.degerler[0] : null,
          oran: oran ? oran.v : null, kdv: kdv ? kdv.v : null, kullanilan, miktarH: qh, fiyatH: ph, tutarH: th,
        };
      }
    };

    for (const th of kalan) {
      for (const t of th.degerler) {
        if (!(t > 0)) continue;
        if (yakin(t, brut, fiyatTol)) {
          kur(t, th, 0, null, null);
          // Satır tutarı iskontosuz yazılmış, iskonto ayrı sütunda
          for (const dh of kalan) {
            if (dh === th || dh.birim) continue;
            const d = dh.degerler[0];
            if (!(d > 0) || d >= brut) continue;
            const oh = yuzdeler.find((y) => yakin((brut * y.degerler[0]) / 100, d, 0.011 + brut * 0.00006));
            const netKdv = oranAdaylari.some((r) => r.h !== oh && r.v > 0 && kalan.some((k) => k !== th && k !== dh
              && k.degerler.some((v) => yakin(v, ((brut - d) * r.v) / 100, 0.011))));
            if (oh && netKdv) {
              kur(brut - d, null, d, dh, oh, th);
            }
          }
        } else if (t < brut) {
          const fark = brut - t;
          const dh = kalan.find((h) => h !== th && !h.birim && h.degerler.some((v) => yakin(v, fark, fiyatTol + 0.011)));
          const oh = yuzdeler.find((y) => y.degerler[0] > 0 && yakin((brut * y.degerler[0]) / 100, fark, fiyatTol + brut * 0.00006));
          if (dh || oh) kur(t, th, yuvarla(fark), dh || null, oh || null);
          // Satırda yazmayan (belge geneli) iskonto ya da KDV dahil birim
          // fiyat: yalnız tutar kendi KDV'siyle doğrulanıyorsa kabul.
          const kdvVar = oranAdaylari.some((r) => r.v > 0 && !r.zayif && kalan.some((k) => k !== th
            && k.degerler.some((v) => yakin(v, (t * r.v) / 100, 0.011))));
          if (kdvVar && fark / brut < 0.9) kur(t, th, 0, null, null);
        }
      }
    }
    // Tutar sütunu yok/taşmış: KDV ile doğrulanan miktar × fiyat
    if (oranAdaylari.some((r) => r.v > 0 && !r.zayif && kalan.some((k) => k.degerler.some((v) => yakin(v, (brut * r.v) / 100, 0.011))))) {
      kur(brut, null, 0, null, null);
    }
  };

  for (const qh of sayilar) {
    for (const ph of sayilar) {
      if (ph === qh) continue;
      for (const q of qh.degerler) for (const p of ph.degerler) dene(qh, q, ph, p);
    }
  }
  return enIyi && enIyi.puan >= 8 ? enIyi : null;
}

/** Aritmetiği tutmayan ama kaleme benzeyen satır: sütun sırasına göre en iyi tahmin. */
function satirTahmin(hucre) {
  const q = hucre.find((h) => h.birim) || hucre.find((h) => !h.para && !h.yuzde && !h.sira);
  if (!q) return null;
  const tutarlar = hucre.filter((h) => h !== q && !h.yuzde && !h.birim && h.bas > q.bas && (h.para || h.ondalik >= 2));
  if (!tutarlar.length) return null;
  const oran = hucre.filter((h) => h.yuzde && KDV_ORANLARI.includes(h.degerler[0])).pop();
  const th = tutarlar.length > 1 ? tutarlar[tutarlar.length - 1] : null;
  return {
    puan: 0, miktar: q.degerler[0], birim: q.birim, fiyat: tutarlar[0].degerler[0],
    tutar: th ? th.degerler[0] : null, iskonto: 0, iskontoOrani: null,
    oran: oran ? oran.degerler[0] : null, kdv: null,
    kullanilan: new Set([q, ...tutarlar, ...(oran ? [oran] : [])]), miktarH: q, fiyatH: tutarlar[0], tutarH: th,
  };
}

// ---------------------------------------------------------------------------
// Kalem tablosu
// ---------------------------------------------------------------------------

// Aşağıdaki etiket desenleri katla() uygulanmış (küçük harf, ASCII) metinde aranır.
const BASLIK_KELIMELERI = [
  /(?:^|\s)sira(?:\s|$)|s\.\s?no/, /aciklama|mal(?:zeme)?\s*\/?\s*(?:ve\s*)?hizmet|urun|stok|cinsi|description|item/,
  /miktar|quantity|qty/, /fiyat|unit price/, /\b(?:kdv|vat)\b/, /tutar|amount|total/, /birim/, /iskonto|indirim/,
];
const TABLO_SONU_RE = /(?:^|\s{2,})(?:mal\s*\/?\s*(?:ve\s*)?hizmet\s+toplam|malzeme\s*\/\s*hizmet\s+toplam|(?:ara|genel|brut|net)\s*toplam|toplam(?=\s*:|\s{2,}|\s+(?:tutar|iskonto|indirim|kdv|masraf|miktar|mal)|$)|hesaplanan\s|vergiler\s+(?:dahil|haric)|kdv\s+(?:matrah|dahil\s+toplam|haric\s+toplam|toplam)|odenecek|(?:#\s*)?yalniz\b|sub\s?total|grand total|nakli yekun)/;
const USTBILGI_RE = /(?:^|\s)(?:vkn|tckn|vergi dairesi|vergi no|senaryo|fatura (?:tipi|no|tarihi|saati)|ettn|sayin|ozellestirme no|irsaliye (?:no|tarihi)|e-?posta|web sitesi|mersis no|ticaret sicil|sayfa \d|page \d)(?:\s|:|$)/;
const PARA_RE = new RegExp(`^(?:${PARA})$`);
const KOD_RE = /^(?=.*\d)[A-Z\d][A-Z\d.\-/]{3,}$/;

function baslikPuani(satir) {
  const k = katla(satir);
  return BASLIK_KELIMELERI.filter((re) => re.test(k)).length;
}

/** Satırın sütun boşluklarıyla ayrılmış metin parçaları. */
function parcalar(satir) {
  return [...satir.matchAll(/\S+(?:\s\S+)*/g)].map((m) => ({ bas: m.index, son: m.index + m[0].length, metin: m[0] }));
}

/** Verilen hücreler silinmiş satır (konumlar korunur). */
function hucresiz(satir, silinecek) {
  let s = satir;
  for (const h of silinecek) s = s.slice(0, h.bas) + ' '.repeat(h.son - h.bas) + s.slice(h.son);
  return s;
}

/** Kalem tablosu satırlarını işaretler: başlıktan toplamlara kadar. */
function tabloBolgesi(lines, stil) {
  const n = lines.length;
  const bolge = new Array(n).fill(false);
  const tutarli = (i) => hucreler(lines[i], stil).some((h) => h.para || h.ondalik >= 2);
  const baslikVar = lines.some((l, i) => baslikPuani(l) >= 3 && !tutarli(i));
  let fiyatsiz = true;
  let acik = !baslikVar; // başlıksız (matbu) belgede tüm satırlar aday
  for (let i = 0; i < n; i++) {
    const k = katla(lines[i]);
    if (baslikVar && baslikPuani(lines[i]) >= 2 && !tutarli(i)) {
      // Başlık 2-3 satıra bölünmüş olabilir
      const cevre = katla(lines.slice(Math.max(0, i - 2), i + 3).join(' '));
      if (/miktar|quantity|qty|aciklama|description|hizmet/.test(cevre)) {
        if (/fiyat|tutar|price|amount/.test(cevre)) fiyatsiz = false;
        acik = true;
      } else acik = false; // KDV özeti gibi başka bir tablo
      continue;
    }
    if (acik && TABLO_SONU_RE.test(k)) {
      const c = satirCoz(hucreler(lines[i], stil));
      if (!(c && c.birim && c.tutar != null)) { acik = !baslikVar; continue; }
    }
    // Bölünmüş başlığın tek kelimelik artıkları ("No", "Oranı   Tutarı")
    if (acik && /^(?:\s*(?:no|kodu|orani|tutari|fiyati?|nedeni|%|adi|birim)(?=\s|$))+\s*$/.test(k)) continue;
    bolge[i] = acik && lines[i].trim() !== '';
  }
  return { bolge, baslikVar, fiyatsiz };
}

const EN_UZUN_BLOK = 6;

/**
 * Tablo satırlarını kalem bloklarına böler. Dar sütunlarda bir kalemin
 * hücreleri 2-3 fiziksel satıra yayılır ("185,50" altında "TL"); hangi
 * satırların aynı kaleme ait olduğu önceden bilinemez. Tüm ardışık bölünmeler
 * dinamik programlama ile denenir, aritmetiği en çok açıklayan seçilir.
 * @returns {Array<{ bas: number, son: number, coz: object }>}
 */
function bloklaraBol(satirlar, baslikVar) {
  const n = satirlar.length;
  const deger = new Array(n + 1).fill(0);
  const secim = new Array(n + 1).fill(null);
  const tutarSayisi = (hc) => hc.filter((h) => h.para || h.ondalik >= 2).length;
  for (let i = n - 1; i >= 0; i--) {
    const ilk = satirlar[i];
    deger[i] = deger[i + 1] - 2 * tutarSayisi(ilk.hc);
    secim[i] = { uzunluk: 1, coz: null };
    if (!ilk.hc.length) continue; // blok sayı hücresiyle başlar
    let hc = [];
    for (let u = 1; u <= EN_UZUN_BLOK && i + u <= n; u++) {
      const s = satirlar[i + u - 1];
      if (u > 1 && s.no !== satirlar[i + u - 2].no + 1) break; // boş satır bloğu böler
      hc = [...hc, ...s.hc];
      if (!s.hc.length) continue; // blok sayı hücresiyle biter
      if (hc.filter((h) => h.sira).length > 1) break;
      let coz = satirCoz([...hc].sort((a, b) => a.bas - b.bas));
      let puan = coz ? coz.puan - 7 - 0.2 * u : null;
      if (!coz && u === 1 && baslikVar && tutarSayisi(hc) >= 2) {
        coz = satirTahmin(hc);
        puan = coz ? 0.5 - tutarSayisi(hc) * 0.1 : null;
      }
      if (coz && puan + deger[i + u] > deger[i]) {
        deger[i] = puan + deger[i + u];
        secim[i] = { uzunluk: u, coz };
      }
    }
  }
  const bloklar = [];
  for (let i = 0; i < n; i += secim[i].uzunluk) {
    if (secim[i].coz) bloklar.push({ bas: satirlar[i].no, son: satirlar[i + secim[i].uzunluk - 1].no, coz: secim[i].coz });
  }
  return bloklar;
}

/** Kalem tablosunu bulur ve çözer. */
function kalemleriCikar(lines, irsaliye, stil) {
  const { bolge, baslikVar, fiyatsiz } = tabloBolgesi(lines, stil);
  const satirlar = [];
  lines.forEach((l, i) => {
    if (!bolge[i]) return;
    const hc = hucreler(l, stil);
    for (const h of hc) {
      h.satirNo = i;
      h.sira = h.satirBasi && !h.para && !h.yuzde && !h.birim && h.ondalik === 0 && h.degerler[0] <= 999
        && /\S/.test(l.slice(h.son)) && !(hc.length > 1 && !/\p{L}/u.test(hucresiz(l, hc)) && hc.length < 3);
    }
    satirlar.push({ no: i, hc });
  });

  let bloklar = bloklaraBol(satirlar, baslikVar);
  if (irsaliye && fiyatsiz) {
    // Fiyatsız irsaliye: miktar (ve birim) yeterlidir
    bloklar = [];
    for (const s of satirlar) {
      const q = s.hc.filter((h) => h.birim).pop() || s.hc.filter((h) => !h.sira && h.sol && h.sag).pop();
      if (q) bloklar.push({ bas: s.no, son: s.no, coz: { miktar: q.degerler[0], birim: q.birim, kullanilan: new Set([q]), miktarH: q, fiyatH: null, tutarH: null } });
    }
  }

  const satirHaritasi = new Map(satirlar.map((s) => [s.no, s]));
  bloklar.forEach((b, i) => blokMetni(lines, satirHaritasi, b, bloklar[i + 1] ? bloklar[i + 1].bas : Infinity));
  const items = bloklar.map(({ coz: c, sira }, i) => ({
    sira_no: sira ?? i + 1,
    aciklama: null,
    miktar: c.miktar,
    birim: c.birim || null,
    birim_fiyat: c.fiyat ?? null,
    iskonto_orani: c.iskontoOrani || 0,
    iskonto_tutari: c.iskonto || 0,
    net_satir_tutari: null,
    kdv_orani: c.oran ?? null,
    kdv_tutari: c.kdv ?? null,
    mal_hizmet_tutari: c.tutar ?? (c.fiyat != null ? yuvarla(c.miktar * c.fiyat - (c.iskonto || 0)) : null),
  }));
  aciklamalariAta(lines, satirHaritasi, bloklar, items);

  const kalemSatirlari = new Set();
  for (const b of bloklar) for (let i = b.bas; i <= b.son; i++) kalemSatirlari.add(i);
  return { items, satirlar: kalemSatirlari, sonSatir: bloklar.length ? bloklar[bloklar.length - 1].son : -1 };
}

const tutarHucresi = (h) => Boolean(h.para || h.yuzde || h.ondalik >= 2);

/** Satırın açıklama adayı parçaları: sayı, para birimi ve fiyatın sağı hariç. */
function metinParcalari(satir, hc, c) {
  const sinir = c.fiyatH ? Math.max(c.fiyatH.bas, c.miktarH.son + 1) : Infinity;
  return parcalar(hucresiz(satir, hc)).filter((p) => p.bas < sinir && !PARA_RE.test(p.metin) && p.metin !== '%');
}

/**
 * Bloğun sıra no, birim ve açıklama metnini çıkarır; hücre artığı taşıyan alt
 * satırları ("TL", birim) bloğa katar.
 */
function blokMetni(lines, satirHaritasi, b, sonrakiBas) {
  const c = b.coz;
  let siraSatiri = null;
  for (let i = b.bas; i <= b.son; i++) {
    const h = (satirHaritasi.get(i)?.hc || []).find((x) => x.sira && !c.kullanilan.has(x));
    if (h && siraSatiri == null) { siraSatiri = i; b.sira = h.degerler[0]; }
  }
  const artikVar = (i) => parcalar(lines[i]).some((p) => PARA_RE.test(p.metin));
  const katilabilir = (i) => i < sonrakiBas && satirHaritasi.has(i) && !satirHaritasi.get(i).hc.some(tutarHucresi);
  const birimSatiri = (i) => !c.birim && parcalar(lines[i]).some((p) => birimMi(p.metin)
    && p.bas < c.miktarH.son + 8 && p.son > c.miktarH.bas - 8);
  while (katilabilir(b.son + 1) && (artikVar(b.son + 1) || birimSatiri(b.son + 1))) b.son++;
  // Sıra no hücrede dikey ortalıdır: üstünde k satır varsa altında da k satır olur.
  if (siraSatiri != null) {
    while (b.son - siraSatiri < siraSatiri - b.bas && katilabilir(b.son + 1)) b.son++;
  }

  const metin = [];
  const kodlar = [];
  for (let i = b.bas; i <= b.son; i++) {
    const s = satirHaritasi.get(i);
    for (const p of metinParcalari(lines[i], s ? s.hc.filter((h) => c.kullanilan.has(h) || h.sira || tutarHucresi(h)) : [], c)) {
      // Miktarın altına taşmış ya da ayrı sütundaki birim
      const pay = birimMi(p.metin) ? 8 : 3;
      const ustuste = p.bas < c.miktarH.son + pay && p.son > c.miktarH.bas - pay;
      const yaninda = i === c.miktarH.satirNo && p.bas >= c.miktarH.son && p.bas - c.miktarH.son < 25;
      const tekKelime = /^\p{L}[\p{L}.\d²³]{0,11}$/u.test(p.metin);
      const solda = i === c.miktarH.satirNo && p.son <= c.miktarH.bas && p.metin.length > 1 && birimMi(p.metin) && metin.length > 0;
      if (!c.birim && tekKelime && ((ustuste && i > c.miktarH.satirNo) || (yaninda && c.fiyatH && c.fiyatH.bas > c.miktarH.bas) || solda)) c.birim = p.metin;
      else if (KOD_RE.test(p.metin) && !kodlar.length) kodlar.push(p.metin);
      else metin.push(p.metin);
    }
  }
  b.kod = kodlar[0] || null;
  b.metin = metin.join(' ');
}

/**
 * Bloklar arasında kalan düz metin satırlarını kalemlere dağıtır. Açıklama
 * hücresi ya dikey ortalanır (kalemin altında üstündeki kadar satır olur) ya
 * da üste yaslanır (fazla satırların hepsi altta kalır); hangisi olduğu
 * tablonun ilk ve son kaleminden anlaşılır.
 */
function aciklamalariAta(lines, satirHaritasi, bloklar, items) {
  if (!bloklar.length) return;
  const metinler = (bas, son, c) => {
    const liste = [];
    for (let i = bas; i < son; i++) {
      const s = satirHaritasi.get(i);
      if (!s || USTBILGI_RE.test(katla(lines[i]))) continue;
      const t = metinParcalari(lines[i], s.hc.filter(tutarHucresi), c).map((p) => p.metin).join(' ');
      if (t) liste.push(t);
    }
    return liste;
  };
  const ilk = bloklar[0];
  const sonBlok = bloklar[bloklar.length - 1];
  // Başlığı olmayan belgede ilk kalemin üstü adres bloğudur, açıklama değil.
  let ustBas = ilk.bas;
  while (satirHaritasi.has(ustBas - 1) && ilk.bas - ustBas < 6) ustBas--;
  const baslikli = ustBas > 0 && baslikPuani(lines.slice(Math.max(0, ustBas - 4), ustBas).join(' ')) >= 2;
  const ust = baslikli ? metinler(ustBas, ilk.bas, ilk.coz) : [];
  const ara = bloklar.slice(1).map((b, i) => metinler(bloklar[i].son + 1, b.bas, b.coz));
  let altSon = sonBlok.son + 1;
  while (satirHaritasi.has(altSon)) altSon++;
  const alt = metinler(sonBlok.son + 1, altSon, sonBlok.coz);

  // Dikey ortalama varsayımıyla ilerle; son kalemde tutarsa varsayım doğrudur.
  const ortala = [];
  let onceki = ust.length;
  for (const g of ara) {
    const k = Math.min(onceki, g.length);
    ortala.push(k);
    onceki = g.length - k;
  }
  const usteYasli = ust.length === 0 && bloklar.every((b) => b.metin);
  const ortali = !usteYasli && (onceki === alt.length || ust.length > 0 || bloklar.every((b) => !b.metin));

  bloklar.forEach((b, i) => {
    const once = i === 0 ? ust : (ortali ? ara[i - 1].slice(ortala[i - 1]) : []);
    const sonra = i === bloklar.length - 1 ? alt : (ortali ? ara[i].slice(0, ortala[i]) : ara[i]);
    items[i].aciklama = [b.kod, ...once, b.metin, ...sonra].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 1000) || null;
  });
}

// ---------------------------------------------------------------------------
// Toplamlar
// ---------------------------------------------------------------------------

// Sıra önemlidir: ilk eşleşen etiket satırın anlamını belirler.
const TOPLAM_ETIKETLERI = [
  ['yoksay', /tevkif|stopaj|miktar|yuvarlama|adet toplam|kdv oran|\bkuru?\b/], // tevkifat, stopaj, kur: ekAlanlar.js
  ['odenecek', /odenecek|tahsil edilecek|amount due|payable/],
  ['dahil', /(?:vergi(?:ler)?|kdv)\s*dahil|genel\s*toplam|grand total/],
  ['matrah', /matrah|(?:vergi(?:ler)?|kdv)\s*haric/],
  ['iskonto', /iskonto|indirim|discount/],
  ['kdvToplam', /toplam\s*(?:kdv|vergi)|kdv\s*(?:toplam|tutar)|(?:total )?vat amount/],
  ['kdv', /kdv|katma\s*deger|\bvat\b/],
  ['diger', /hesaplanan\s|\b[o][i]v\b|\botv\b|konaklama vergisi|damga vergisi/],
  ['mh', /(?:mal|malzeme)\s*\/?\s*(?:ve\s*)?hizmet\s*toplam|ara\s*toplam|brut\s*toplam|sub\s?total|^toplam(?:\s*tutari?)?\s*:?$/],
];

/**
 * Toplam satırlarını okur. Etiket, sütun boşluğuyla ayrılmış bir parçanın
 * başındadır; değer aynı satırda sağındaki (yoksa alt satırdaki) son tutardır.
 */
function toplamlariOku(lines, kalemSatirlari, stil) {
  const bulunan = {};
  lines.forEach((l, i) => {
    if (kalemSatirlari.has(i)) return;
    for (const p of parcalar(l)) {
      // "Hesaplanan KDV(%20,00)   60,00TL" ya da tek boşluklu "Genel Toplam: 120,00 TL"
      const m = p.metin.match(/^(.*?\p{L}[^\d]*?(?:\(\s*%?\s*[\d.,]+\s*%?\s*\)|%\s*[\d.,]+)?[^\d]*?)(?:\s*:)?(?:\s+([-−–]?\s?(?:[₺$€£]\s?)?[\d.,]+(?:\s?(?:TL|TRY|₺|USD|EUR|GBP|\$|€|£))?))?$/u);
      if (!m || m[1].length > 70) continue;
      const etiket = m[1].trim();
      const tur = (TOPLAM_ETIKETLERI.find(([, re]) => re.test(katla(etiket))) || [])[0];
      if (!tur) continue;
      let deger = null;
      const sonrasi = hucreler(l, stil).filter((h) => h.bas >= p.bas + m[1].length && !h.yuzde && !h.birim);
      const sonrakiMetin = parcalar(hucresiz(l, sonrasi)).find((q) => q.bas > p.bas + 1 && /\p{L}{3,}/u.test(q.metin) && q.bas >= p.son);
      const uygun = sonrasi.filter((h) => !sonrakiMetin || h.bas < sonrakiMetin.bas);
      if (uygun.length) deger = uygun[uygun.length - 1];
      else if (i + 1 < lines.length && !/\p{L}{3,}/u.test(lines[i + 1])) {
        deger = hucreler(lines[i + 1], stil).filter((h) => !h.yuzde && (h.para || h.ondalik >= 2) && h.son > p.bas).pop();
      }
      if (!deger || (!deger.para && deger.ondalik < 2 && !uygun.length)) continue;
      const oranM = etiket.match(/%\s*([\d.,]+)|([\d.,]+)\s*%/);
      (bulunan[tur] ??= []).push({ v: deger.degerler[0], para: deger.para, oran: oranM ? degerler(oranM[1] || oranM[2], stil)[0] : null, etiket });
      break;
    }
  });
 // Dövizli faturada toplamlar ayrıca TL olarak da yazılabilir: belgenin kendi
  // para birimi, ilk yazılan genel toplamınkidir; ötekiler karışmasın.
  const asil = [...(bulunan.dahil || []), ...(bulunan.odenecek || [])].map((x) => paraKodu(x.para)).find(Boolean);
  if (asil && asil !== 'TRY') {
    for (const t of Object.keys(bulunan)) {
      const kalan = bulunan[t].filter((x) => !x.para || paraKodu(x.para) === asil);
      if (kalan.length) bulunan[t] = kalan; else delete bulunan[t];
    }
  }
  const son = (t) => (bulunan[t] ? bulunan[t][bulunan[t].length - 1].v : null);
  const topla = (l) => (l && l.length ? yuvarla(l.reduce((s, x) => s + x.v, 0)) : null);
  const tekil = (l) => l && l.filter((x, i) => l.findIndex((y) => y.etiket === x.etiket && y.v === x.v) === i);
  const t = {
    mal_hizmet_toplam_tutari: son('mh'),
    toplam_iskonto: son('iskonto'),
    kdv_matrahi: bulunan.matrah && bulunan.matrah.some((x) => x.oran != null)
      ? topla(tekil(bulunan.matrah.filter((x) => x.oran != null))) : son('matrah'),
    hesaplanan_kdv_toplam: son('kdvToplam') ?? topla(tekil(bulunan.kdv)),
    diger_vergiler: topla(tekil(bulunan.diger)) || 0,
    vergiler_dahil_toplam_tutar: bulunan.dahil ? bulunan.dahil[0].v : null,
    odenecek_tutar: son('odenecek') ?? son('dahil'),
  };
  const para = Object.values(bulunan).flat().map((x) => x.para).find(Boolean) || null;
  return { toplamlar: t, para };
}

/**
 * Etiketleri arka plan resminde kalan (matbu) faturada toplamlar yalnız sayı
 * olarak çıkar. Sıra ve aritmetikle tanınır: kalem toplamı, KDV, varsa
 * indirim, genel toplam.
 */
function etiketsizToplamlar(lines, kalem, stil) {
  const toplam = yuvarla(kalem.items.reduce((s, it) => s + (it.mal_hizmet_tutari || 0), 0));
  const sayilar = [];
  for (let i = kalem.sonSatir + 1; i < lines.length; i++) {
    const hc = hucreler(lines[i], stil);
    if (/\p{L}{3,}/u.test(hucresiz(lines[i], hc))) continue;
    for (const h of hc) if (h.para || h.ondalik === 2) sayilar.push({ v: h.degerler[0], eksi: h.eksi });
  }
  const bas = sayilar.findIndex((x) => yakin(x.v, toplam, 0.05));
  if (!toplam || bas === -1) return null;
  const sonra = sayilar.slice(bas + 1);
  for (const k of sonra) {
    const oran = yasalOran((k.v / toplam) * 100);
    for (const d of [{ v: 0 }, ...sonra.filter((x) => x !== k)]) {
      const kdvOncesi = d.v && yasalOran((k.v / (toplam - d.v)) * 100);
      const g = sonra.find((x) => x !== k && x !== d && yakin(x.v, toplam + k.v - d.v, 0.03));
      if (!g || (oran == null && kdvOncesi == null)) continue;
      const matrah = kdvOncesi != null && d.v && yakin(((toplam - d.v) * kdvOncesi) / 100, k.v, 0.03)
        ? yuvarla(toplam - d.v) : toplam;
      return {
        mal_hizmet_toplam_tutari: toplam, toplam_iskonto: d.v, kdv_matrahi: matrah,
        hesaplanan_kdv_toplam: k.v, diger_vergiler: 0, vergiler_dahil_toplam_tutar: null, odenecek_tutar: g.v,
      };
    }
  }
  return { mal_hizmet_toplam_tutari: toplam };
}

// ---------------------------------------------------------------------------
// Başlık alanları
// ---------------------------------------------------------------------------

const TARIH = '(\\d{1,2}\\s*[-./]\\s*\\d{1,2}\\s*[-./]\\s*\\d{4}|\\d{4}-\\d{2}-\\d{2})';
const GIB_NO_RE = /(?<![A-Z0-9])([A-Z0-9]{3}20\d{2}\d{9})(?!\d)/;

function ilkEslesme(text, ...reler) {
  for (const re of reler) {
    const m = text.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

/**
 * Değer etiketin sağında ya da (iki katlı kutularda) hemen altında olabilir.
 * `etiketRe` katlanmış metinde, `degerRe` asıl metinde aranır.
 */
function etiketDegeri(lines, etiketRe, degerRe) {
  for (let i = 0; i < lines.length; i++) {
    const m = katla(lines[i]).match(etiketRe);
    if (!m) continue;
    const sag = lines[i].slice(m.index + m[0].length).match(new RegExp(`^\\s*[:.]?\\s*${degerRe.source}`, degerRe.flags));
    if (sag) return sag[1].trim();
    for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
      const p = parcalar(lines[j]).find((x) => x.son > m.index && x.bas < m.index + m[0].length + 4);
      const alt = p && p.metin.match(new RegExp(`^${degerRe.source}`, degerRe.flags));
      if (alt) return alt[1].trim();
    }
  }
  return null;
}

/**
 * Etiketi iki satıra bölünmüş ("Fatura" / değer / "Tarihi:") düzenlenme tarihi:
 * belgedeki tarihler çevrelerindeki etiketlere göre puanlanır; vade, sipariş,
 * irsaliye tarihi gibi başka anlamdakiler elenir.
 */
function cevredenTarih(lines, irsaliye) {
  const baska = irsaliye ? /vade|siparis|odeme|donem|fatura/ : /vade|siparis|odeme|donem|sevk|irsaliye|teslim/;
  const istenen = irsaliye ? /irsaliye|duzenle|belge/ : /fatura|duzenle|belge|invoice/;
  let enIyi = null;
  lines.forEach((l, i) => {
    const m = l.match(new RegExp(TARIH));
    if (!m) return;
    const yakinMetin = [lines[i].slice(0, m.index), lines[i - 1] || '', lines[i + 1] || '']
      .map((x) => katla(parcalar(x).filter((p) => p.bas < m.index && p.bas > m.index - 45).map((p) => p.metin).join(' '))).join(' ');
    const puan = (istenen.test(yakinMetin) ? 3 : 0) + (/tarih|date/.test(yakinMetin) ? 1 : 0) - (baska.test(yakinMetin) ? 4 : 0);
    if (puan > 0 && (!enIyi || puan > enIyi.puan)) enIyi = { puan, tarih: m[1] };
  });
  return enIyi && enIyi.tarih;
}

function tarihCevir(ham) {
  if (!ham) return null;
  return /^\d{4}-/.test(ham) ? ham : parseTrDate(ham);
}

const ALICI_ETIKETI = '(?:SAYIN|Say[ıi]n|ALICI(?: B[İI]LG[İI]LER[İI])?|Al[ıi]c[ıi](?: Bilgileri)?|M[ÜU][ŞS]TER[İI](?: B[İI]LG[İI]LER[İI])?|M[üu][şs]teri(?: Bilgileri)?|Bill To)';

/** Taraf bloklarındaki etiket yazımlarını tarafBilgileri'nin beklediği biçime getirir. */
function tarafMetni(text) {
  return text
    // "Sayın ABC Ltd." → etiket ile unvanı ayrı satırlara böl
    .replace(new RegExp(`^([ \\t]*)${ALICI_ETIKETI}[ \\t]?[:,]?[ \\t]?(?=[\\p{L}\\d])`, 'gmu'), '$1SAYIN\n$1')
    .replace(new RegExp(`^([ \\t]*)${ALICI_ETIKETI}[ \\t]*[:,]?(?=[ \\t]{2,}|$)`, 'gmu'), '$1SAYIN')
    .replace(/Vergi\s*(?:Dairesi|D\.)\s*(?:\/|-|ve)\s*(?:Vergi\s*)?(?:Kimlik\s*)?(?:No|Numaras[ıi]|VKN)\.?\s*:?[ \t]*([^\d\n]*?)[ \t/-]*(\d{10,11})/gi, 'Vergi Dairesi: $1\nVKN: $2')
    .replace(/\b(?:V\.\s?D\.|VD|Vergi\s?D\.)\s*:/g, 'Vergi Dairesi:')
    .replace(/(?:VKN\s*\/\s*TCKN|TCKN\s*\/\s*VKN|Vergi\s*(?:Kimlik\s*)?(?:No|Numaras[ıi])|V\.K\.N\.?|T\.?\s?C\.?\s*(?:Kimlik\s*)?(?:No|Numaras[ıi]))\.?\s*:?[ \t]*(?=\d{10,11}\b)/gi, 'VKN: ')
    .replace(/\b(VKN|TCKN)[ \t]+(?=\d{10,11}\b)/g, '$1: ');
}

/**
 * @param {string} text - pdftotext -layout çıktısı
 * @returns {{ header: object, items: object[], notlar: string[] } | null}
 */
function extract(text) {
  if (!text) return null;
  text = text.replace(/\r\n?/g, '\n').replace(/\f/g, '\n').replace(/\u00a0/g, ' ');
  const lines = text.split('\n');
  const notlar = [];

  const duz = katla(text);
  const stil = sayiStili(text);
  const faturaMi = /e-?\s?fatura|e-?\s?arsiv|fatura\s*(?:no|tarihi|tipi)|\binvoice\b/.test(duz);
  const irsaliye = /e-?\s?irsaliye|sevk\s*irsaliyesi/.test(duz.replace(/irsaliye\s+yerine/g, ''))
    && !/fatura\s*(?:no|tipi|tarihi)|odenecek|e-?\s?fatura|e-?\s?arsiv\s*fatura/.test(duz);

  const kalem = kalemleriCikar(lines, irsaliye, stil);
  const { toplamlar, para } = toplamlariOku(lines, kalem.satirlar, stil);
  const etiketli = Object.entries(toplamlar).some(([k, v]) => k !== 'diger_vergiler' && v != null);
  let matbu = false;
  if (!etiketli && kalem.items.length && !irsaliye) {
    const t = etiketsizToplamlar(lines, kalem, stil);
    if (t) { Object.assign(toplamlar, t); matbu = true; }
  }

  const ettn = ilkEslesme(text, /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (!(kalem.items.length && (faturaMi || irsaliye || ettn || matbu || toplamlar.odenecek_tutar != null))
      && !(faturaMi && (ettn || toplamlar.odenecek_tutar != null)) && !(irsaliye && ettn)) return null;

  const header = { belge_tipi: irsaliye ? 'IRSALIYE' : 'FATURA', ettn: ettn ? ettn.toLowerCase() : null };
  const noEtiketi = irsaliye
    ? /irsaliye\s*(?:no|numarasi)\b\.?/
    : /(?:fatura|belge|arsiv|invoice)\s*(?:seri\s*[-/]?\s*(?:sira\s*)?)?(?:no|numarasi|number)\b\.?/;
  header.belge_no = etiketDegeri(lines, noEtiketi, GIB_NO_RE)
    || etiketDegeri(lines, noEtiketi, /((?=[A-Z\d/-]*\d)[A-Z\d][A-Z\d/-]{2,29})(?!\S)/);
  if (!header.belge_no) {
    const satir = lines.find((l) => GIB_NO_RE.test(l) && (irsaliye || !/irsaliye|siparis/.test(katla(l))));
    if (satir) header.belge_no = satir.match(GIB_NO_RE)[1];
  }
  const tarihRe = new RegExp(TARIH);
  header.duzenleme_tarihi = tarihCevir(
    etiketDegeri(lines, irsaliye ? /(?:irsaliye|duzenle(?:n)?me|belge)\s*tarihi/ : /(?:fatura|duzenle(?:n)?me|belge)\s*tarihi|invoice date/, tarihRe)
    || etiketDegeri(lines, /(?:^|\s)(?:tarih|date)(?=\s|:)/, tarihRe)
    || cevredenTarih(lines, irsaliye)
  );
  header.duzenleme_zamani = ilkEslesme(text,
    /(?:Saat[i]?|Zaman[ıi])\s*:?\s*(\d{2}:\d{2}(?::\d{2})?)/i,
    /Tarihi\s*:?[^\n]*?\d{4}\s+(\d{2}:\d{2}(?::\d{2})?)/);
  header.senaryo = etiketDegeri(lines, /senaryo/, /([A-ZÇĞİÖŞÜ]{4,})/)
    || (/e-?\s?arsiv/.test(duz) ? 'EARSIVFATURA' : null);
  header.fatura_tipi = etiketDegeri(lines, irsaliye ? /irsaliye\s*(?:tipi|turu)/ : /fatura\s*(?:tipi|turu)/, /([A-ZÇĞİÖŞÜ]{4,})/);

  if (matbu) {
    // Etiketler resimde: tablo üstündeki tek başına duran numara ve tarih.
    const ust = lines.slice(0, Math.min(...kalem.satirlar));
    const tek = ust.flatMap((l) => parcalar(l).map((p) => p.metin));
    header.duzenleme_tarihi ??= tarihCevir(tek.find((m) => new RegExp(`^${TARIH}$`).test(m)));
    header.belge_no ??= tek.find((m) => /^(?=.*\d{4})[A-Z\d]+(?:[-/][A-Z\d]+)*$/.test(m) && !new RegExp(`^${TARIH}$`).test(m)) || null;
    const alici = ust.map((l) => parcalar(l)[0]).filter(Boolean).map((p) => p.metin);
    Object.assign(header, { satici_unvan: null, alici_unvan: alici[0] || null, alici_adres: alici.slice(1).join(' ') || null });
    notlar.push('Etiketler PDF metninde yok (matbu/resim zeminli fatura): alanlar konum ve aritmetikle tanındı, satıcı bilgisi okunamadı — kontrol edin');
  } else {
    Object.assign(header, tarafBilgileri(tarafMetni(text)));
    const kimlikler = [...new Set([...tarafMetni(text).matchAll(/\b(?:VKN|TCKN)\s*:\s*(\d{10,11})\b/g)].map((m) => m[1]))];
    if (kimlikler.length >= 2 && (!header.satici_vkn_tckn || !header.alici_vkn_tckn || header.satici_vkn_tckn === header.alici_vkn_tckn)) {
      [header.satici_vkn_tckn, header.alici_vkn_tckn] = kimlikler;
    }
  }

  const notlarParts = [];
  const yalniz = text.match(/#?\s*Yaln[ıi]z\s*:?\s*([^#\n]+)/i);
  if (yalniz) notlarParts.push(`Yalnız: ${yalniz[1].trim()}`);
  if (/irsaliye yerine gecer/.test(duz)) notlarParts.push('İrsaliye yerine geçer.');
  header.notlar = notlarParts.join(' ') || null;

  Object.assign(header, toplamlar);
  if (irsaliye) header.diger_vergiler = null;
  const paraBirimi = para || (kalem.items.length && (text.match(/\d\s?(USD|EUR|GBP|€|\$|£)(?!\p{L})/u) || [])[1]) || null;
  header.para_birimi = paraKodu(paraBirimi);
  if (paraBirimi && !/^(?:TL|TRY|₺)$/.test(paraBirimi)) notlar.push(`Para birimi ${paraBirimi}: tutarlar döviz cinsindendir`);
  if (/pro\s?forma/.test(duz)) notlar.push('Proforma fatura: mali belge değildir');
  if (/serbest meslek makbuzu|e-?smm\b/.test(duz)) notlar.push('Belge serbest meslek makbuzu (e-SMM)');
  if (/mustahsil makbuzu/.test(duz)) notlar.push('Belge müstahsil makbuzu (e-MM)');

  const sonuc = hesaplaTutarlar({ header, items: kalem.items });
  return { header: sonuc.header, items: sonuc.items, notlar: [...notlar, ...sonuc.notlar], etiketsiz: matbu };
}

module.exports = { extract, satirCoz, hucreler, katla };
