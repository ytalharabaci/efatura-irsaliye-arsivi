'use strict';

const { checkSchema } = require('./sema');
const { isValidVknTckn } = require('./donustur');
const { toplamToleransi } = require('./tutarHesap');

const TOLERANCE = 0.05;

function close(a, b, tol = TOLERANCE) {
  return Math.abs(a - b) <= tol;
}

// Alan doluluğu ağırlıkları (toplam 50): belgeyi tanımlayan ve muhasebede
// kullanılan alanlar daha ağır.
const ALAN_AGIRLIKLARI = {
  belge_no: 8,
  ettn: 8,
  duzenleme_tarihi: 6,
  satici_vkn_tckn: 5,
  satici_unvan: 4,
  alici_unvan: 3,
  alici_vkn_tckn: 3,
  mal_hizmet_toplam_tutari: 4,
  hesaplanan_kdv_toplam: 3,
  vergiler_dahil_toplam_tutar: 3,
  odenecek_tutar: 3,
};

const FISTE_OLMAYAN = ['ettn', 'alici_unvan', 'alici_vkn_tckn'];

const ZORUNLU_ALANLAR = ['belge_no', 'duzenleme_tarihi', 'ettn', 'odenecek_tutar'];

// İrsaliyede tutar bulunmaz: bu alanların yokluğu eksiklik değildir.
const TUTAR_ALANLARI = ['mal_hizmet_toplam_tutari', 'hesaplanan_kdv_toplam', 'vergiler_dahil_toplam_tutar', 'odenecek_tutar'];

/**
 * Extractor sonucunu denetler ve 0–100 arası bir güven skoru üretir.
 *
 * - `notlar`: belgenin kendi içinde tutarsız olduğunu gösteren bulgular
 *   (kalem toplamı ≠ başlık toplamı vb.) → durum ŞÜPHELİ. Şema/tip ihlali
 *   (sayı alanında metin, yer tutucu değer) → durum HATALI.
 * - `uyarilar`: eksik alan, VKN/TCKN kontrol basamağı, kalem KDV yuvarlaması
 *   gibi yumuşak bulgular — durumu değiştirmez, skoru düşürür.
 *
 * @returns {{ durum: 'BASARILI'|'SUPHELI'|'HATALI', notlar: string[], uyarilar: string[], skor: number }}
 */
function validateDocument(header, items) {
  const notlar = [];
  const uyarilar = [];
  items = Array.isArray(items) ? items : [];

  const semaHatalari = checkSchema({ header, items });
  if (semaHatalari.length) {
    return {
      durum: 'HATALI',
      notlar: semaHatalari.slice(0, 10).map((h) => `Şema: ${h}`),
      uyarilar,
      skor: 0,
    };
  }

  const fis = header.belge_tipi === 'FIS';
  if (fis || header.belge_tipi === 'SLIP') {
    if (!header.duzenleme_tarihi) notlar.push('Tarih okunamadı');
    else if (header.duzenleme_tarihi > new Date().toLocaleDateString('sv-SE')) notlar.push(`Tarih ileri bir gün (${header.duzenleme_tarihi})`);
  }
  if (header.belge_tipi === 'SLIP') {
    // Kart slibi yalnız ödemeyi gösterir: kalem ve KDV yoktur.
    if (header.odenecek_tutar == null) notlar.push('Tutar okunamadı');
    if ('satici_unvan' in header && !header.satici_unvan && !header.satici_vkn_tckn) notlar.push('İşyeri okunamadı');
    return { durum: notlar.length ? 'SUPHELI' : 'BASARILI', notlar, uyarilar, skor: Math.max(0, 100 - 25 * notlar.length) };
  }
  if (fis && header.hesaplanan_kdv_toplam == null) notlar.push('KDV toplamı okunamadı');

  let skor = 0;
  for (const [alan, agirlik] of Object.entries(ALAN_AGIRLIKLARI)) {
    if (header[alan] != null && header[alan] !== '') skor += agirlik;
  }
  // Yazar kasa fişinde ETTN ve alıcı bulunmaz; eksiklik sayılmaz.
  if (fis) for (const alan of FISTE_OLMAYAN) if (!header[alan]) skor += ALAN_AGIRLIKLARI[alan];
  if (items.length > 0) skor += 10;

  const fiyatsizIrsaliye = header.belge_tipi === 'IRSALIYE'
    && TUTAR_ALANLARI.every((a) => header[a] == null) && items.every((it) => it.mal_hizmet_tutari == null);
  if (fiyatsizIrsaliye) {
    // Tutar alanlarının ve tutarlılık denetimlerinin puanı: miktarlar tamsa verilir.
    skor += TUTAR_ALANLARI.reduce((t, a) => t + ALAN_AGIRLIKLARI[a], 0);
    if (items.length > 0 && items.every((it) => it.miktar != null)) skor += 40;
  }

  if (items.length === 0) notlar.push('Kalem bulunamadı');
  if (!fiyatsizIrsaliye && header.mal_hizmet_toplam_tutari == null && header.odenecek_tutar == null) {
    notlar.push('Belge toplamları bulunamadı');
  }
  // Alan hiç sorgulanmadıysa (ör. kısmi doğrulama) bu kural uygulanmaz.
  if ('satici_unvan' in header && !header.satici_unvan && !header.satici_vkn_tckn) {
    notlar.push('Satıcı bilgisi okunamadı');
  }

  const itemTotal = items.reduce((sum, it) => sum + (it.mal_hizmet_tutari || 0), 0);
  const itemKdv = items.reduce((sum, it) => sum + (it.kdv_tutari || 0), 0);
  const iskonto = header.toplam_iskonto || 0;
  const TOPLAM_TOL = toplamToleransi(items.length);

  // --- Belge geneli tutarlılık (30 puan) ---
  if (header.mal_hizmet_toplam_tutari != null && items.length > 0) {
    // Belge geneli iskonto varsa bazı şablonlar kalem tutarlarını iskontolu,
    // başlık toplamını iskontosuz yazar — iki yorum da tutarlı sayılır.
    const diff = Math.min(
      Math.abs(itemTotal - header.mal_hizmet_toplam_tutari),
      Math.abs(itemTotal - (header.mal_hizmet_toplam_tutari - iskonto))
    );
    if (diff > TOPLAM_TOL + 1e-9) {
      notlar.push(
        `Kalem toplamı (${itemTotal.toFixed(2)}) ≠ header mal_hizmet_toplam_tutari (${header.mal_hizmet_toplam_tutari.toFixed(2)}), fark: ${diff.toFixed(2)} TL`
      );
    } else {
      skor += 15;
    }
  }

  if (header.hesaplanan_kdv_toplam != null && items.length > 0) {
    const diff = Math.abs(itemKdv - header.hesaplanan_kdv_toplam);
    if (diff > TOPLAM_TOL + 1e-9) {
      notlar.push(
        `Kalem KDV toplamı (${itemKdv.toFixed(2)}) ≠ header hesaplanan_kdv_toplam (${header.hesaplanan_kdv_toplam.toFixed(2)}), fark: ${diff.toFixed(2)} TL`
      );
    } else {
      skor += 10;
    }
  }

  // Vergiler dahil = matrah + KDV + diğer vergiler. Yazan matrah yalnız vergiye
  // tabi kısım olabilir (istisnalı satır) ya da ÖTV'yi içerebilir; yorumlardan
  // biri tutuyorsa belge tutarlıdır.
  const diger = header.diger_vergiler || 0;
  if (header.vergiler_dahil_toplam_tutar != null && header.mal_hizmet_toplam_tutari != null) {
    const kdv = header.hesaplanan_kdv_toplam || 0;
    const net = header.mal_hizmet_toplam_tutari - iskonto;
    const netKalem = items.length && items.every((it) => it.net_satir_tutari != null)
      ? items.reduce((t, it) => t + it.net_satir_tutari, 0) : null;
    const matrah = header.kdv_matrahi ?? net;
    const beklenenler = [matrah + kdv + diger, net + kdv + diger];
    if (netKalem != null) beklenenler.push(netKalem + kdv + diger);
    if (diger && close(matrah, (netKalem ?? net) + diger, TOPLAM_TOL)) beklenenler.push(matrah + kdv);
    if (beklenenler.some((b) => close(header.vergiler_dahil_toplam_tutar, b, TOPLAM_TOL + 1e-9))) {
      skor += 5;
    } else {
      notlar.push(
        `Vergiler dahil toplam (${header.vergiler_dahil_toplam_tutar.toFixed(2)}) ≠ matrah + KDV + diğer vergiler (${beklenenler[0].toFixed(2)})`
      );
    }
  }

  if (header.odenecek_tutar != null && header.vergiler_dahil_toplam_tutar != null) {
    const kesinti = (header.tevkifat_tutari || 0) + (header.stopaj_tutari || 0);
    const beklenen = header.vergiler_dahil_toplam_tutar - kesinti;
    // 1 TL'ye kadar fark kuruş yuvarlamasıdır. KDV sonrası düşülen indirim de
    // farkı açıklıyorsa tutarsızlık değildir.
    if (!close(header.odenecek_tutar, beklenen, 1)
        && !(iskonto && close(header.odenecek_tutar, beklenen - iskonto))) {
      notlar.push(
        `Ödenecek tutar (${header.odenecek_tutar.toFixed(2)}) ≠ vergiler dahil toplam (${header.vergiler_dahil_toplam_tutar.toFixed(2)})${kesinti ? ` − tevkifat ve stopaj (${kesinti.toFixed(2)})` : ''}`
      );
    }
  }

  // --- Kalem içi aritmetik (10 puan, tutarlı kalem oranında) ---
  // Kalem tutarı ya miktar × fiyat − kalem iskontosu ya da (belge geneli
  // iskontolu şablonlarda) bunun (1 − iskonto oranı) katıdır.
  const belgeIskontoOrani = header.mal_hizmet_toplam_tutari && iskonto
    ? iskonto / header.mal_hizmet_toplam_tutari
    : 0;
  // ÖTV'li satırda KDV, net + ÖTV üzerinden hesaplanır: satırların örtük ÖTV
  // toplamı belgedeki diğer vergilere eşitse KDV farkı hata değildir.
  const ortukVergi = items.reduce((t, it) => (it.kdv_orani > 0 && it.kdv_tutari != null
    ? t + (it.kdv_tutari * 100) / it.kdv_orani - (it.net_satir_tutari ?? it.mal_hizmet_tutari ?? 0) : t), 0);
  const otvli = diger > 0 && close(ortukVergi, diger, Math.max(TOPLAM_TOL * 5, diger * 0.002));
  let denetlenen = 0;
  let tutarli = 0;
  items.forEach((it, i) => {
    const etiket = `Kalem ${it.sira_no ?? i + 1}`;
    let kalemTutarli = true;
    let denetlendi = false;
    if (it.miktar != null && it.birim_fiyat != null && it.mal_hizmet_tutari != null) {
      denetlendi = true;
      const brut = it.miktar * it.birim_fiyat - (it.iskonto_tutari || 0);
      const tol = Math.max(TOLERANCE, Math.abs(brut) * 0.001);
      if (!close(it.mal_hizmet_tutari, brut, tol)
          && !close(it.mal_hizmet_tutari, it.miktar * it.birim_fiyat, tol)
          && !close(it.net_satir_tutari ?? NaN, brut, tol)
          && !(belgeIskontoOrani && close(it.mal_hizmet_tutari, brut * (1 - belgeIskontoOrani), tol + 0.01))) {
        kalemTutarli = false;
        // Toplamlar tutsa bile satır maliyeti yanlış demektir: gözden geçirilmeli.
        notlar.push(`${etiket}: miktar × birim fiyat (${brut.toFixed(2)}) ≠ tutar (${it.mal_hizmet_tutari.toFixed(2)})`);
      }
    }
    if (it.mal_hizmet_tutari != null && it.kdv_orani != null && it.kdv_tutari != null) {
      denetlendi = true;
      // KDV, satır tutarı iskontosuz yazılmış olsa bile NET tutardan hesaplanır.
      const beklenenKdv = (it.net_satir_tutari ?? it.mal_hizmet_tutari) * it.kdv_orani / 100;
      if (!otvli && !close(it.kdv_tutari, beklenenKdv, Math.max(TOLERANCE, Math.abs(beklenenKdv) * 0.001) + 0.01)) {
        kalemTutarli = false;
        // Küçük sapma birim bazında kuruş yuvarlamasıdır; büyüğü yanlış okunmuş oran ya da tutardır.
        const buyuk = !close(it.kdv_tutari, beklenenKdv, Math.max(0.1, Math.abs(beklenenKdv) * 0.005));
        (buyuk ? notlar : uyarilar).push(`${etiket}: tutar × KDV oranı (${beklenenKdv.toFixed(2)}) ≠ KDV (${it.kdv_tutari.toFixed(2)})`);
      }
    }
    if (denetlendi) {
      denetlenen++;
      if (kalemTutarli) tutarli++;
    }
  });
  if (denetlenen > 0) skor += Math.round((10 * tutarli) / denetlenen);

  // --- Zorunlu alanlar ve kimlik numarası doğrulaması ---
  for (const alan of ZORUNLU_ALANLAR) {
    if (fiyatsizIrsaliye && TUTAR_ALANLARI.includes(alan)) continue;
    if (fis && FISTE_OLMAYAN.includes(alan)) continue;
    if (header[alan] == null || header[alan] === '') uyarilar.push(`Eksik alan: ${alan}`);
  }
  for (const alan of ['satici_vkn_tckn', 'alici_vkn_tckn']) {
    if (header[alan] && !isValidVknTckn(header[alan])) {
      uyarilar.push(`${alan} kontrol basamağı geçersiz (${header[alan]})`);
      skor -= 3;
    }
  }

  skor = Math.max(0, Math.min(100, skor - notlar.length * 10));

  return {
    durum: notlar.length === 0 ? 'BASARILI' : 'SUPHELI',
    notlar,
    uyarilar,
    skor,
  };
}

module.exports = { validateDocument };
