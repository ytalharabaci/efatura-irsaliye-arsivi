'use strict';

// Alış fiyatı takibi: fatura kalemlerinden KDV hariç, iskonto düşülmüş net
// birim fiyat gözlemleri ve ürün bazında "son alış / önceki alış" değişimi.
// Saf fonksiyonlar.

const { katla } = require('./extractors/genelFatura');
const { yuvarla } = require('./tutarHesap');

/** Aynı ürünün farklı yazımlarını (boşluk, noktalama, harf boyu) eşleyen anahtar. */
function urunAnahtari(aciklama, birim) {
  const ad = katla(String(aciklama || '')).replace(/[^a-z0-9]+/g, '');
  return ad ? `${ad}|${katla(String(birim || '')).replace(/[^a-z0-9]+/g, '')}` : '';
}

/** Kalemin KDV hariç net birim fiyatı; hesaplanamıyorsa null. */
function netBirimFiyat(kalem) {
  const net = kalem.net_satir_tutari ?? kalem.mal_hizmet_tutari;
  if (!(net > 0) || !(kalem.miktar > 0)) return null;
  return Math.round((net / kalem.miktar) * 10000) / 10000;
}

/**
 * @param {object[]} kalemler - items + { document_id, belge_no, duzenleme_tarihi, satici_unvan }
 * @param {{ esik?: number, eslesme?: Map<string, {urun_id: number, ad: string, birim: string|null, katsayi: number}> }} [opts]
 *   esik: değişim uyarısı eşiği (%); eslesme: birleştirilmiş ürünler (fatura birimi = katsayi × ürün birimi)
 * @returns {object[]} ürün özetleri; en büyük değişim önce, tek alımlılar sonda
 */
function fiyatOzeti(kalemler, { esik = 5, eslesme = new Map() } = {}) {
  const gruplar = new Map();
  for (const k of kalemler) {
    const fiyat = netBirimFiyat(k);
    const uye = urunAnahtari(k.aciklama, k.birim);
    if (fiyat == null || !uye || !k.duzenleme_tarihi) continue;
    const e = eslesme.get(uye);
    const anahtar = e ? `#${e.urun_id}` : uye;
    const katsayi = e ? e.katsayi : 1;
    const kur = k.kur ?? 1; // dövizli fatura TL karşılığıyla karşılaştırılır
    if (!gruplar.has(anahtar)) gruplar.set(anahtar, []);
    gruplar.get(anahtar).push({
      ...k, uye, katsayi, fiyat: Math.round(((fiyat * kur) / katsayi) * 10000) / 10000, miktar: k.miktar * katsayi,
    });
  }

  const gozlem = (k) => ({
    tarih: k.duzenleme_tarihi, fiyat: k.fiyat, miktar: k.miktar, satici: k.satici_unvan ?? null,
    belge_no: k.belge_no ?? null, document_id: k.document_id, aciklama: k.aciklama,
  });
  const ozetler = [];
  for (const [anahtar, liste] of gruplar) {
    liste.sort((a, b) => a.duzenleme_tarihi.localeCompare(b.duzenleme_tarihi) || a.id - b.id);
    const son = liste[liste.length - 1];
    // Aynı günkü alışlar fiyat değişimi sayılmaz: önceki FARKLI tarih esas alınır.
    const onceki = liste.filter((k) => k.duzenleme_tarihi < son.duzenleme_tarihi).pop() || null;
    const enDusuk = liste.reduce((m, k) => (k.fiyat < m.fiyat ? k : m));
    const degisim = onceki ? yuvarla(((son.fiyat - onceki.fiyat) / onceki.fiyat) * 100) : null;
    const urun = eslesme.get(son.uye);
    const uyeler = new Map(liste.map((k) => [k.uye, { anahtar: k.uye, aciklama: k.aciklama, birim: k.birim ?? null, katsayi: k.katsayi }]));
    ozetler.push({
      anahtar,
      urun_id: urun?.urun_id ?? null,
      uyeler: [...uyeler.values()],
      aciklama: urun?.ad ?? son.aciklama,
      birim: urun ? urun.birim : son.birim ?? null,
      kdv_orani: son.kdv_orani ?? null,
      alis_sayisi: liste.length,
      son: gozlem(son),
      onceki: onceki ? gozlem(onceki) : null,
      en_dusuk: gozlem(enDusuk),
      degisim_yuzde: degisim,
      uyari: degisim != null && Math.abs(degisim) >= esik,
      gecmis: liste.map(gozlem).reverse().slice(0, 50),
    });
  }
  return ozetler.sort((a, b) => Math.abs(b.degisim_yuzde ?? -1) - Math.abs(a.degisim_yuzde ?? -1)
    || (a.degisim_yuzde == null) - (b.degisim_yuzde == null)
    || b.son.tarih.localeCompare(a.son.tarih));
}

module.exports = { fiyatOzeti, netBirimFiyat, urunAnahtari };
