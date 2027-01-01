'use strict';

// İskonto / KDV matrahı / KDV hesaplarının TEK yeri. Kaynak ne olursa olsun
// (statik extractor, LLM parser'ı, gömülü XML, karekod) sonuç buradan geçer.
//
// Alan anlamları:
//   mal_hizmet_tutari : belgede YAZAN satır tutarı (dokunulmaz)
//   iskonto_tutari    : satıra düşen toplam iskonto — satır iskontosu + belge
//                       geneli iskontodan satırın payı
//   net_satir_tutari  : miktar × birim_fiyat − iskonto_tutari (KDV hariç net)
//   kdv_matrahi       : KDV'nin hesaplandığı tutar (net satırların toplamı)
//
// Entegratörler "Mal Hizmet Toplam Tutarı"nı kimi zaman iskontosuz, kimi
// zaman iskontolu yazar; "toplam − iskonto" ikinci durumda iskontoyu iki kez
// düşer. Bu yüzden matrah varsayımla değil, belgedeki diğer tutarlarla
// tutarlılığa göre seçilir.
//
// Fonksiyon idempotenttir: sonucu tekrar vermek değerleri değiştirmez.

const KDV_ORANLARI = [0, 1, 8, 10, 18, 20];
const TEVKIFAT_PAYLARI = [2, 3, 4, 5, 7, 9, 10]; // onda

function yuvarla(x) {
  return Math.round((x + Math.sign(x) * 1e-9) * 100) / 100;
}

function sayi(x) {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

/** n satırlık toplamda satır başı kuruş yuvarlamasını tolere eder. */
function toplamToleransi(n) {
  return Math.max(0.05, 0.01 * n);
}

/** Birim fiyat belgede yuvarlanmış olabilir: miktar büyüdükçe pay büyür. */
function satirToleransi(brut) {
  return Math.max(0.02, Math.abs(brut) * 0.0005);
}

/** Orana en yakın yasal KDV oranı; 0,3 puandan uzaksa null. */
function yasalOran(oran) {
  const aday = KDV_ORANLARI.reduce((a, b) => (Math.abs(b - oran) < Math.abs(a - oran) ? b : a));
  return Math.abs(aday - oran) <= 0.3 ? aday : null;
}

/** `tutar`ı ağırlıklara göre kuruşu kuruşuna dağıtır (artık en büyük satıra). */
function paylastir(tutar, agirliklar) {
  const toplam = agirliklar.reduce((s, x) => s + x, 0);
  if (!toplam) return agirliklar.map(() => 0);
  const paylar = agirliklar.map((a) => yuvarla((tutar * a) / toplam));
  const artik = yuvarla(tutar - paylar.reduce((s, x) => s + x, 0));
  if (artik) paylar[agirliklar.indexOf(Math.max(...agirliklar))] += artik;
  return paylar.map(yuvarla);
}

/**
 * @param {{ header: object, items: object[] }} result
 * @param {{ matrahKesin?: boolean }} [opts] - matrahKesin: header.kdv_matrahi
 *   makine kaynaklıdır (karekod/XML), yeniden seçilmez
 * @returns {{ header: object, items: object[], notlar: string[] }} yeni nesneler
 */
function hesaplaTutarlar(result, opts = {}) {
  const header = { ...result.header };
  const items = (result.items || []).map((it) => ({ ...it }));
  const notlar = [];
  const n = items.length;
  const TOL = toplamToleransi(n);
  const yakin = (a, b, tol = TOL) => a != null && b != null && Math.abs(a - b) <= tol + 1e-9;

  const mh = sayi(header.mal_hizmet_toplam_tutari);
  const belgeIskonto = Math.abs(sayi(header.toplam_iskonto) || 0);
  const dahil = sayi(header.vergiler_dahil_toplam_tutar);
  const odenecek = sayi(header.odenecek_tutar);
  const diger = sayi(header.diger_vergiler) || 0;
  let kdvToplam = sayi(header.hesaplanan_kdv_toplam);
  if (header.toplam_iskonto != null) header.toplam_iskonto = belgeIskonto;

  // --- 1. Satırların eksik hücreleri ---
  const s = items.map((it) => {
    const miktar = sayi(it.miktar);
    const fiyat = sayi(it.birim_fiyat);
    const o = {
      it,
      miktar,
      brut: miktar != null && fiyat != null ? yuvarla(miktar * fiyat) : null,
      isk: Math.abs(sayi(it.iskonto_tutari) || 0),
      tutar: sayi(it.mal_hizmet_tutari),
      oran: sayi(it.kdv_orani),
      kdv: sayi(it.kdv_tutari),
    };
    if (!o.isk && it.iskonto_orani > 0 && o.brut) o.isk = yuvarla((o.brut * it.iskonto_orani) / 100);
    if (o.tutar == null && o.brut != null) o.tutar = yuvarla(o.brut - o.isk);
    if (o.tutar == null && o.kdv != null && o.oran > 0) o.tutar = yuvarla((o.kdv * 100) / o.oran);
    if (o.brut == null && o.tutar != null) o.brut = yuvarla(o.tutar + o.isk);
    return o;
  });

  // --- 2. Satırda yazmayan iskonto: miktar × fiyat ile tutar arasındaki fark ---
  // Fark ancak belge toplamlarıyla doğrulanırsa iskonto sayılır; aksi halde
  // yanlış okunmuş bir miktar/fiyat "iskonto" diye gizlenmiş olurdu.
  const farklilar = s.filter((o) => !o.isk && o.tutar != null && o.brut != null
    && o.brut - o.tutar > satirToleransi(o.brut));
  if (farklilar.length) {
    const toplamFark = s.reduce((t, o) => t + (o.tutar != null && o.brut != null ? o.brut - o.tutar : 0), 0);
    const toplamTutar = s.reduce((t, o) => t + (o.tutar || 0), 0);
    const tol = Math.max(TOL, toplamFark * 0.0005);
    const dogrulandi = yakin(toplamFark, belgeIskonto, tol)
      || (mh != null && yakin(toplamTutar + toplamFark, mh, tol) && mh - toplamTutar > TOL);
    if (dogrulandi) {
      for (const o of farklilar) o.isk = yuvarla(o.brut - o.tutar);
    } else {
      // Perakende şablonlar birim fiyatı KDV DAHİL yazar: fark iskonto değil KDV'dir.
      const kdvDahil = farklilar.filter((o) => o.oran > 0
        && yakin(o.brut, o.tutar * (1 + o.oran / 100), satirToleransi(o.brut)));
      if (kdvDahil.length === farklilar.length && kdvDahil.every((o) => o.miktar)) {
        for (const o of kdvDahil) {
          o.it.birim_fiyat = Math.round((o.tutar / o.miktar) * 10000) / 10000;
          o.brut = o.tutar;
        }
        notlar.push('Birim fiyat belgede KDV dahil; KDV hariç değere çevrildi');
      }
    }
  }

  // --- 3. Satır neti ---
  for (const o of s) {
    const onceki = sayi(o.it.net_satir_tutari);
    const iskontolu = o.brut != null ? yuvarla(o.brut - o.isk) : null;
    if (o.isk && iskontolu != null) {
      const tol = satirToleransi(o.brut);
      if (yakin(onceki, iskontolu, tol)) o.net = onceki;
      else if (yakin(o.tutar, iskontolu, tol)) o.net = o.tutar;
      else if (yakin(o.tutar, o.brut, tol)) o.net = iskontolu; // satır tutarı iskontosuz yazılmış
      else o.net = o.tutar;
    } else {
      o.net = o.tutar;
    }
  }
  const netTam = n > 0 && s.every((o) => o.net != null);
  let netToplam = netTam ? yuvarla(s.reduce((t, o) => t + o.net, 0)) : null;

  // --- 4. KDV oranı: satırda yoksa KDV tutarından ya da belge genelinden ---
  const oranTamamla = (matrah) => {
    for (const o of s) {
      if (o.oran == null && o.kdv != null && o.net) o.oran = yasalOran((o.kdv / o.net) * 100);
    }
    if (kdvToplam == null || !matrah) return;
    const etkin = yasalOran((kdvToplam / matrah) * 100);
    if (etkin == null || !yakin((matrah * etkin) / 100, kdvToplam, Math.max(TOL, matrah * 0.0001))) return;
    for (const o of s) if (o.oran == null && o.kdv == null) o.oran = etkin;
  };

  // --- 5. KDV matrahı: belgedeki diğer tutarlarla en tutarlı aday ---
  let matrah = sayi(header.kdv_matrahi);
  // Satırların ağırlıklı ortalama oranı: tek ve çok oranlı belgede de geçerli.
  const oranli = netTam && netToplam && s.every((o) => o.oran != null);
  const ortOran = oranli ? s.reduce((t, o) => t + o.net * o.oran, 0) / netToplam / 100 : null;
  // ÖTV, KDV matrahına girer (ÖİV ve konaklama vergisi girmez). Hangisi olduğu
  // etiketten değil, belgedeki KDV tutarından anlaşılır.
  const otvli = diger > 0 && ortOran > 0 && kdvToplam != null
    && !yakin(netToplam * ortOran, kdvToplam) && yakin((netToplam + diger) * ortOran, kdvToplam);
  if (otvli) {
    if (!(opts.matrahKesin && matrah != null)) matrah = yuvarla(netToplam + diger);
    notlar.push(`ÖTV (${diger.toFixed(2)}) KDV matrahına dahil`);
  } else if (!(opts.matrahKesin && matrah != null)) {
    const adaylar = [
      matrah,
      dahil != null && kdvToplam != null ? yuvarla(dahil - kdvToplam - diger) : null,
      netToplam,
      mh != null ? yuvarla(mh - belgeIskonto) : null,
      mh,
    ];
    let enIyi = null;
    adaylar.forEach((m, i) => {
      if (m == null || m < 0) return;
      let puan = 0;
      if (kdvToplam != null && ortOran != null && yakin(m * ortOran, kdvToplam)) puan += 3;
      if (kdvToplam != null && dahil != null && yakin(m + kdvToplam + diger, dahil)) puan += 2;
      if (yakin(m, netToplam)) puan += 2;
      if (i === 0) puan += 2; // belgede yazan değer
      if (!enIyi || puan > enIyi.puan) enIyi = { m, puan };
    });
    if (enIyi) {
      const varsayilan = mh != null ? yuvarla(mh - belgeIskonto) : netToplam;
      matrah = enIyi.puan > 0 ? enIyi.m : varsayilan;
    }
  }

  // --- 6. Belge geneli iskontonun satırlara paylaştırılması ---
  // Satır netleri toplamı matrahtan tam olarak (satırlara yansımamış) iskonto
  // kadar büyükse fark, satır tutarlarıyla orantılı düşülür.
  if (netTam && matrah != null && belgeIskonto > 0 && netToplam - matrah > TOL) {
    const fark = yuvarla(netToplam - matrah);
    const satirIskontosu = s.reduce((t, o) => t + o.isk, 0);
    if (yakin(fark, belgeIskonto) || yakin(fark, belgeIskonto - satirIskontosu)) {
      paylastir(fark, s.map((o) => o.net)).forEach((pay, i) => {
        s[i].net = yuvarla(s[i].net - pay);
        s[i].isk = yuvarla(s[i].isk + pay);
      });
      netToplam = yuvarla(s.reduce((t, o) => t + o.net, 0));
      notlar.push(`Belge geneli iskonto (${fark.toFixed(2)}) kalemlere paylaştırıldı`);
    }
  }

  // --- 7. Satır KDV'si ---
  oranTamamla(matrah);
  const kdvTabani = (o) => (otvli ? o.net + (diger * o.net) / netToplam : o.net);
  const hesapKdv = s.map((o) => (o.net != null && o.oran != null ? yuvarla((kdvTabani(o) * o.oran) / 100) : null));
  s.forEach((o, i) => { if (o.kdv == null) o.kdv = hesapKdv[i]; });
  const kdvTam = n > 0 && s.every((o) => o.kdv != null);
  if (kdvTam) {
    const yazan = yuvarla(s.reduce((t, o) => t + o.kdv, 0));
    const hesaplanan = hesapKdv.every((k) => k != null) ? yuvarla(hesapKdv.reduce((t, k) => t + k, 0)) : null;
    if (kdvToplam == null && matrah != null
        && (dahil == null || yakin(matrah + yazan + diger, dahil))) {
      kdvToplam = yazan;
    } else if (kdvToplam != null && !yakin(yazan, kdvToplam) && yakin(hesaplanan, kdvToplam)) {
      // Satır KDV'si belge iskontosundan önceki tutara göre yazılmış.
      s.forEach((o, i) => { o.kdv = hesapKdv[i]; });
      notlar.push('Kalem KDV tutarları iskontolu matraha göre hesaplandı');
    }
  }

  // --- 8. Eksik genel toplam: yalnız ödenecek tutarla doğrulanıyorsa ---
  if (dahil == null && odenecek != null && matrah != null && kdvToplam != null) {
    const aday = yuvarla(matrah + kdvToplam + (otvli ? 0 : diger));
    if (yakin(aday, odenecek) || (belgeIskonto && yakin(aday - belgeIskonto, odenecek))) {
      header.vergiler_dahil_toplam_tutar = aday;
      if (!yakin(aday, odenecek)) notlar.push(`İndirim (${belgeIskonto.toFixed(2)}) KDV sonrası toplamdan düşülmüş; KDV matrahını etkilemez`);
    }
  }

  // --- 9. Tevkifat tutarı yazmıyorsa: tipi TEVKIFAT olan faturada ödenecek
  // tutardaki eksik, KDV'nin yasal tevkifat payına (2/10 … 10/10) eşitse odur. ---
  const eksik = dahil != null && odenecek != null ? yuvarla(dahil - odenecek) : 0;
  if (!sayi(header.tevkifat_tutari) && eksik > 0.05 && kdvToplam > 0 && /TEVK[Iİ]FAT/i.test(header.fatura_tipi || '')
      && TEVKIFAT_PAYLARI.some((p) => yakin((kdvToplam * p) / 10, eksik))) {
    header.tevkifat_tutari = eksik;
  }

  if (header.toplam_iskonto == null && netTam) header.toplam_iskonto = yuvarla(s.reduce((t, o) => t + o.isk, 0));
  header.kdv_matrahi = matrah != null ? yuvarla(matrah) : null;
  header.hesaplanan_kdv_toplam = kdvToplam;
  for (const o of s) {
    o.it.mal_hizmet_tutari = o.tutar;
    if (o.it.birim_fiyat == null && o.miktar && o.brut != null) {
      o.it.birim_fiyat = Math.round((o.brut / o.miktar) * 10000) / 10000;
    }
    o.it.iskonto_tutari = o.isk;
    o.it.iskonto_orani = o.isk && o.brut ? yuvarla((o.isk / o.brut) * 100) : (sayi(o.it.iskonto_orani) || 0);
    o.it.net_satir_tutari = o.net ?? null;
    o.it.kdv_orani = o.oran;
    o.it.kdv_tutari = o.kdv;
  }
  return { ...result, header, items, notlar };
}

/**
 * Panelden düzeltilen kalemin türetilmiş alanlarını (iskonto, tutar, net, KDV)
 * tutarlı tutar. Kullanıcının bu istekte değiştirdiği alan asla ezilmez;
 * yalnız ona bağlı olan ve önceden tutarlı ya da boş olan alanlar yenilenir.
 *
 * @param {object} eski - DB'deki kalem (yeni kalemde {})
 * @param {object} alanlar - doğrulanmış istek alanları
 * @returns {object} DB'ye yazılacak alanlar
 */
function kalemGuncelle(eski, alanlar) {
  const y = { ...eski, ...alanlar };
  const degisti = (k) => k in alanlar && sayi(alanlar[k]) !== sayi(eski[k]);
  const carp = (o) => (sayi(o.miktar) != null && sayi(o.birim_fiyat) != null ? yuvarla(o.miktar * o.birim_fiyat) : null);
  const yakin = (a, b) => a != null && b != null && Math.abs(a - b) <= satirToleransi(b);
  const brutEski = carp(eski);
  const brut = carp(y);
  const iskEski = sayi(eski.iskonto_tutari) || 0;
  const brutDegisti = degisti('miktar') || degisti('birim_fiyat');

  if (degisti('iskonto_tutari')) {
    if (!degisti('iskonto_orani')) y.iskonto_orani = brut && y.iskonto_tutari ? yuvarla((y.iskonto_tutari / brut) * 100) : 0;
  } else if (degisti('iskonto_orani')
      || (brutDegisti && y.iskonto_orani > 0 && yakin(iskEski, (brutEski * y.iskonto_orani) / 100))) {
    if (brut != null) y.iskonto_tutari = yuvarla((brut * (y.iskonto_orani || 0)) / 100);
  }
  const isk = sayi(y.iskonto_tutari) || 0;
  const iskDegisti = isk !== iskEski;

  if (!degisti('mal_hizmet_tutari') && brut != null) {
    const tutarEski = sayi(eski.mal_hizmet_tutari);
    if (tutarEski == null) y.mal_hizmet_tutari = yuvarla(brut - isk);
    else if (brutDegisti || iskDegisti) {
      // Belge, satır tutarını iskontosuz mu iskontolu mu yazmış? Biçim korunur.
      if (yakin(tutarEski, brutEski)) y.mal_hizmet_tutari = brut;
      else if (yakin(tutarEski, brutEski - iskEski)) y.mal_hizmet_tutari = yuvarla(brut - isk);
    }
  }

  const netEski = sayi(eski.net_satir_tutari);
  if (!degisti('net_satir_tutari')) {
    if (brut != null && (brutDegisti || iskDegisti || (netEski == null && isk))) y.net_satir_tutari = yuvarla(brut - isk);
    else if (netEski == null || degisti('mal_hizmet_tutari')) {
      const tutar = sayi(y.mal_hizmet_tutari);
      y.net_satir_tutari = isk && yakin(tutar, brut) ? yuvarla(brut - isk) : tutar;
    }
  }

  const net = sayi(y.net_satir_tutari);
  const oran = sayi(y.kdv_orani);
  if (!degisti('kdv_tutari') && net != null && oran != null) {
    const kdvEski = sayi(eski.kdv_tutari);
    const tutarliydi = netEski != null && yakin(kdvEski, (netEski * sayi(eski.kdv_orani)) / 100);
    if (kdvEski == null || degisti('kdv_orani') || (net !== netEski && tutarliydi)) y.kdv_tutari = yuvarla((net * oran) / 100);
  }

  const cikti = { ...alanlar };
  for (const k of ['iskonto_orani', 'iskonto_tutari', 'net_satir_tutari', 'kdv_tutari', 'mal_hizmet_tutari']) {
    if (sayi(y[k]) !== sayi(eski[k])) cikti[k] = y[k] ?? null;
  }
  return cikti;
}

module.exports = { hesaplaTutarlar, kalemGuncelle, yasalOran, paylastir, yuvarla, toplamToleransi, KDV_ORANLARI };
