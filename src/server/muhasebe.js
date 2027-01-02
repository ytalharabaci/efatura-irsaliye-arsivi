'use strict';

// KDV özeti, cari hesap ve irsaliye–fatura eşleştirmesi. Toplamlar kuruş
// (tam sayı) tutulur; yanıtlarda TL'ye çevrilir. Yalnız "Başarılı" belgeler
// hesaba girer; girmeyenler nedeniyle birlikte ayrıca listelenir.

const { urunAnahtari } = require('../ingest/fiyatTakibi');

const KDV_ORANLARI = [0, 1, 8, 10, 18, 20];
const YASAL_FATURA_GUNU = 7; // VUK 231/5: teslimden itibaren en geç 7 gün

const kurus = (x) => Math.round((x || 0) * 100);
const tl = (k) => k / 100;
const bugun = () => new Date().toLocaleDateString('sv-SE');
/** Takvimde olmayan tarih (elle girilmiş eski kayıt) ekranı düşürmesin: olduğu gibi kalır. */
const gunEkle = (tarih, gun) => {
  const t = Date.parse(tarih) + gun * 864e5;
  return Number.isNaN(t) ? tarih : new Date(t).toISOString().slice(0, 10);
};
const gunFarki = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const iadeMi = (tip) => /[İI]ADE/.test(String(tip || '').toLocaleUpperCase('tr-TR'));
const dovizMi = (para) => Boolean(para) && para !== 'TRY';

function ayarlariOku(db) {
  const a = Object.fromEntries(db.prepare('SELECT anahtar, deger FROM ayarlar').all().map((r) => [r.anahtar, r.deger]));
  const ayir = (s) => String(s || '').split(/[\s,;]+/).filter(Boolean);
  const panel = ayir(a.firma_vkn);
  const vade = parseInt(a.varsayilan_vade, 10);
  return {
    firma_vkn: panel.length ? panel : ayir(process.env.COMPANY_VKN),
    varsayilan_vade: Number.isFinite(vade) ? vade : 30,
    cari_baslangic: a.cari_baslangic || null,
  };
}

/** Kolonun firma VKN'lerinden biri olup olmadığını soran SQL parçası. */
function firmaSql(kolon, vknler) {
  return vknler.length
    ? { sql: `(${kolon} IS NOT NULL AND ${kolon} IN (${vknler.map(() => '?').join(', ')}))`, params: vknler }
    : { sql: '0', params: [] };
}

/**
 * Faturaları firmaya göre yönleriyle getirir; hesaba girmeyenleri ayırır.
 * fisler:true yazar kasa fişlerini alış olarak ekler (fişte alıcı yazmaz). Peşin
 * ödendiklerinden cariye, KDV belgesi olmayan kart slipleri hiçbirine girmez.
 */
function faturalariGetir(db, { firma_vkn }, { baslangic, bitis, fisler = false } = {}) {
  const satici = firmaSql('s.vkn_tckn', firma_vkn);
  const alici = firmaSql('a.vkn_tckn', firma_vkn);
  const kosul = [fisler ? "d.belge_tipi IN ('FATURA', 'FIS')" : "d.belge_tipi = 'FATURA'", 'd.iptal = 0'];
  const params = [];
  // Tarihsiz belge dönemi bilinmediğinden elenmez, "hesaba katılmayan"da görünür.
  if (baslangic) { kosul.push('(d.duzenleme_tarihi IS NULL OR d.duzenleme_tarihi >= ?)'); params.push(baslangic); }
  if (bitis) { kosul.push('(d.duzenleme_tarihi IS NULL OR d.duzenleme_tarihi <= ?)'); params.push(bitis); }
  const satirlar = db.prepare(`
    SELECT d.id, d.belge_tipi, d.belge_no, d.duzenleme_tarihi, d.duzenleme_zamani, d.fatura_tipi, d.satici_id, d.alici_id, d.mal_hizmet_toplam_tutari,
           d.toplam_iskonto, d.kdv_matrahi, d.hesaplanan_kdv_toplam, d.vergiler_dahil_toplam_tutar, d.odenecek_tutar,
           d.para_birimi, d.doviz_kuru, d.tevkifat_tutari, d.vade_tarihi, d.parse_durumu, d.parse_notu,
           s.unvan as satici_unvan, a.unvan as alici_unvan,
           ${satici.sql} as satici_biz, ${alici.sql} as alici_biz
    FROM documents d
    LEFT JOIN taraflar s ON s.id = d.satici_id
    LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE ${kosul.join(' AND ')}
    ORDER BY d.duzenleme_tarihi, d.id
  `).all(...satici.params, ...alici.params, ...params);

  const gecerli = [];
  const sayilmayan = [];
  const gorulen = new Set();
  for (const d of satirlar) {
    const fis = d.belge_tipi === 'FIS';
    const neden = (() => {
      if (/Proforma/i.test(d.parse_notu || '')) return 'Proforma fatura';
      if (d.parse_durumu !== 'BASARILI') return d.parse_durumu === 'HATALI' ? 'Okunamadı' : 'Gözden geçirilmedi';
      if (!d.duzenleme_tarihi) return 'Tarihi yok';
      if (fis && d.satici_biz) return 'Kendi kestiğiniz fiş (satışı Z raporundan girilir)';
      if (!fis && !d.satici_biz && !d.alici_biz) return 'Alıcı da satıcı da firmanız değil';
      if (d.satici_biz && d.alici_biz) return 'Alıcı ve satıcı aynı firma';
      if (dovizMi(d.para_birimi) && !(d.doviz_kuru > 0)) return `Döviz kuru eksik (${d.para_birimi})`;
      const anahtar = d.belge_no && `${d.satici_id}|${d.belge_no}|${d.duzenleme_tarihi}|${fis ? d.duzenleme_zamani : ''}`; // fiş no her gün, her kasada baştan başlar
      if (anahtar && gorulen.has(anahtar)) return `Aynı ${fis ? 'fiş' : 'fatura'} arşivde iki kez var`;
      if (anahtar) gorulen.add(anahtar);
      return null;
    })();
    if (neden) {
      sayilmayan.push({ id: d.id, belge_no: d.belge_no, tarih: d.duzenleme_tarihi, neden, satici: d.satici_unvan, satici_id: d.satici_id, alici_id: d.alici_id });
      continue;
    }
    const kur = dovizMi(d.para_birimi) ? d.doviz_kuru : 1;
    gecerli.push({ ...d, kur, iade: iadeMi(d.fatura_tipi), giden: Boolean(d.satici_biz) });
  }
  return { gecerli, sayilmayan };
}

// --- KDV özeti ---

/** Belgenin matrah ve KDV'sini oranlara dağıtır; toplam her zaman başlıkla aynıdır. */
function oranlaraDagit(belge, kalemler, matrah, kdv) {
  const g = new Map();
  const ekle = (oran, m, k) => {
    const e = g.get(oran) || { matrah: 0, kdv: 0 };
    e.matrah += m; e.kdv += k;
    g.set(oran, e);
  };
  for (const k of kalemler) {
    const net = k.net_satir_tutari ?? k.mal_hizmet_tutari;
    if (k.kdv_orani == null || net == null) continue;
    ekle(k.kdv_orani, kurus(net * belge.kur), kurus((k.kdv_tutari ?? (net * k.kdv_orani) / 100) * belge.kur));
  }
  const toplam = (alan) => [...g.values()].reduce((t, e) => t + e[alan], 0);
  const fm = matrah - toplam('matrah');
  const fk = kdv - toplam('kdv');
  if (!fm && !fk) return g;
  // Kuruş yuvarlaması en büyük gruba yazılır. Büyük fark (kalemi eksik belge,
  // ÖTV, istisnalı satır) uydurulmaz: oranı belirsiz olarak ayrı görünür.
  const sinir = Math.max(200, Math.abs(matrah) * 0.001);
  if (g.size && Math.abs(fm) <= sinir && Math.abs(fk) <= sinir) {
    const buyuk = [...g.entries()].sort((a, b) => Math.abs(b[1].matrah) - Math.abs(a[1].matrah))[0][0];
    ekle(buyuk, fm, fk);
  } else if (!g.size && matrah) {
    const oran = KDV_ORANLARI.find((o) => Math.abs((matrah * o) / 100 - kdv) <= sinir);
    ekle(oran ?? null, fm, fk);
  } else {
    ekle(null, fm, fk);
  }
  return g;
}

const KATEGORI = (b) => (b.giden ? (b.iade ? 'alis_iade' : 'satis') : (b.iade ? 'satis_iade' : 'alis'));
const bosKategori = () => ({ adet: 0, matrah: 0, kdv: 0, tevkifat: 0 });
const bosDonem = () => ({ satis: bosKategori(), alis_iade: bosKategori(), alis: bosKategori(), satis_iade: bosKategori() });

/**
 * Ay ay KDV özeti. Satış KDV'sinden alıcının ödeyeceği tevkifat düşülür.
 * Alışta tevkifat edilen KDV 2 No'lu beyannameyle ödenir, sonra tamamı indirilir.
 */
function kdvOzeti(db, ayarlar, aralik) {
  const { gecerli, sayilmayan } = faturalariGetir(db, ayarlar, { ...aralik, fisler: true });
  const kalemSorgusu = db.prepare('SELECT net_satir_tutari, mal_hizmet_tutari, kdv_orani, kdv_tutari FROM items WHERE document_id = ?');
  const aylar = new Map();
  const genel = bosDonem();
  const oranlar = new Map();
  for (const b of gecerli) {
    const ay = b.duzenleme_tarihi.slice(0, 7);
    if (!aylar.has(ay)) aylar.set(ay, bosDonem());
    const tur = KATEGORI(b);
    const matrah = kurus((b.kdv_matrahi ?? (b.mal_hizmet_toplam_tutari || 0) - (b.toplam_iskonto || 0)) * b.kur);
    const kdv = kurus((b.hesaplanan_kdv_toplam || 0) * b.kur);
    const tevkifat = kurus((b.tevkifat_tutari || 0) * b.kur);
    for (const k of [aylar.get(ay)[tur], genel[tur]]) {
      k.adet++; k.matrah += matrah; k.kdv += kdv; k.tevkifat += tevkifat;
    }
    for (const [oran, e] of oranlaraDagit(b, kalemSorgusu.all(b.id), matrah, kdv)) {
      const anahtar = `${tur}|${oran ?? ''}`;
      const o = oranlar.get(anahtar) || { tur, oran, matrah: 0, kdv: 0 };
      o.matrah += e.matrah; o.kdv += e.kdv;
      oranlar.set(anahtar, o);
    }
  }
  const cikti = (d) => {
    const hesaplanan = d.satis.kdv - d.satis.tevkifat + d.alis_iade.kdv - d.alis_iade.tevkifat;
    const indirilecek = d.alis.kdv + d.satis_iade.kdv - d.satis_iade.tevkifat;
    const k = Object.fromEntries(Object.entries(d).map(([ad, x]) => [ad, { adet: x.adet, matrah: tl(x.matrah), kdv: tl(x.kdv), tevkifat: tl(x.tevkifat) }]));
    return { ...k, hesaplanan: tl(hesaplanan), indirilecek: tl(indirilecek), fark: tl(hesaplanan - indirilecek), sorumlu: tl(d.alis.tevkifat) };
  };
  const SIRA = ['satis', 'alis_iade', 'alis', 'satis_iade'];
  return {
    aylar: [...aylar.keys()].sort().reverse().map((ay) => ({ ay, ...cikti(aylar.get(ay)) })),
    toplam: cikti(genel),
    oranlar: [...oranlar.values()]
      .sort((a, b) => SIRA.indexOf(a.tur) - SIRA.indexOf(b.tur) || (a.oran ?? 999) - (b.oran ?? 999))
      .map((o) => ({ ...o, matrah: tl(o.matrah), kdv: tl(o.kdv) })),
    sayilmayan,
  };
}

// --- Cari hesap ---

// Bakiye > 0: biz borçluyuz. Alınan fatura borcu artırır, kesilen azaltır
// (iade faturasında da yön aynıdır: kim kestiyse o alacaklanır).
const HAREKET_YONU = { ODEME: -1, TAHSILAT: 1, DEVIR_BORC: 1, DEVIR_ALACAK: -1 };

/** @returns taraf id → hareketler (tarih sırasında) ve hesaba girmeyen belgeler */
function cariHareketleri(db, ayarlar, tarafId = null) {
  const bas = ayarlar.cari_baslangic;
  const { gecerli, sayilmayan } = faturalariGetir(db, ayarlar, { baslangic: bas });
  const vadeGunleri = new Map(db.prepare('SELECT id, vade_gunu FROM taraflar').all().map((t) => [t.id, t.vade_gunu]));
  const hesaplar = new Map();
  const ekle = (id, h) => {
    if (tarafId != null && id !== tarafId) return;
    if (!hesaplar.has(id)) hesaplar.set(id, []);
    hesaplar.get(id).push(h);
  };
  for (const b of gecerli) {
    const id = b.giden ? b.alici_id : b.satici_id;
    const tutar = kurus((b.odenecek_tutar ?? b.vergiler_dahil_toplam_tutar ?? 0) * b.kur);
    if (id == null || !tutar) {
      sayilmayan.push({ id: b.id, belge_no: b.belge_no, tarih: b.duzenleme_tarihi, neden: id == null ? 'Karşı firma okunamadı' : 'Tutarı yok', satici: b.satici_unvan, satici_id: b.satici_id, alici_id: b.alici_id });
      continue;
    }
    ekle(id, {
      tur: b.giden ? (b.iade ? 'ALIS_IADE' : 'SATIS') : (b.iade ? 'SATIS_IADE' : 'ALIS'),
      tarih: b.duzenleme_tarihi, tutar: (b.giden ? -1 : 1) * tutar, belge_id: b.id, belge_no: b.belge_no,
      vade: b.vade_tarihi || gunEkle(b.duzenleme_tarihi, vadeGunleri.get(id) ?? ayarlar.varsayilan_vade),
      matrah: kurus((b.kdv_matrahi ?? (b.mal_hizmet_toplam_tutari || 0) - (b.toplam_iskonto || 0)) * b.kur),
      kdv: kurus((b.hesaplanan_kdv_toplam || 0) * b.kur),
    });
  }
  for (const o of db.prepare('SELECT * FROM odemeler WHERE (? IS NULL OR tarih >= ?)').all(bas, bas)) {
    ekle(o.taraf_id, { tur: o.yon, tarih: o.tarih, tutar: HAREKET_YONU[o.yon] * kurus(o.tutar), odeme_id: o.id, aciklama: o.aciklama, vade: o.tarih });
  }
  for (const l of hesaplar.values()) l.sort((a, b) => a.tarih.localeCompare(b.tarih) || (a.belge_id ?? 1e15) - (b.belge_id ?? 1e15) || (a.odeme_id ?? 0) - (b.odeme_id ?? 0));
  return { hesaplar, sayilmayan };
}

/**
 * Açık kalan tutarın ne kadarının vadesi geçmiş? Ödemeler vadesi en eski
 * faturayı kapatır sayılır: açık bakiye en yeni vadeden geriye dağıtılır.
 * Açık kalan ödeme ya da tahsilat avanstır: karşılığında fatura beklenir,
 * vadesi yoktur. Önce faturalar sayılır, artan tutar avans kalır.
 */
function vadeDurumu(hareketler, gun = bugun()) {
  const bakiye = hareketler.reduce((t, h) => t + h.tutar, 0);
  let kalan = Math.abs(bakiye);
  let geciken = 0;
  let enEski = null;
  const ayniYon = hareketler.filter((h) => h.tutar * bakiye > 0 && h.tur !== 'ODEME' && h.tur !== 'TAHSILAT').sort((a, b) => b.vade.localeCompare(a.vade));
  for (const h of ayniYon) {
    if (!kalan) break;
    const acik = Math.min(kalan, Math.abs(h.tutar));
    kalan -= acik;
    enEski = h.vade;
    if (h.vade < gun) geciken += acik;
  }
  return { bakiye, geciken, en_eski_vade: enEski };
}

function cariListesi(db, ayarlar) {
  const { hesaplar, sayilmayan } = cariHareketleri(db, ayarlar);
  const gun = bugun();
  const eksik = new Map();
  for (const s of sayilmayan) for (const id of new Set([s.satici_id, s.alici_id])) if (id != null) eksik.set(id, (eksik.get(id) || 0) + 1);
  const taraflar = db.prepare('SELECT id, unvan, vkn_tckn, vade_gunu FROM taraflar').all();
  const firma = new Set(ayarlar.firma_vkn);
  const satirlar = [];
  for (const t of taraflar) {
    if (firma.has(t.vkn_tckn)) continue;
    const h = hesaplar.get(t.id);
    if (!h) continue;
    const v = vadeDurumu(h, gun);
    satirlar.push({
      id: t.id, unvan: t.unvan, vkn_tckn: t.vkn_tckn, vade_gunu: t.vade_gunu,
      bakiye: tl(v.bakiye), geciken: tl(v.geciken), en_eski_vade: v.en_eski_vade,
      son_hareket: h[h.length - 1].tarih, hareket_sayisi: h.length, sayilmayan: eksik.get(t.id) || 0,
    });
  }
  const topla = (f) => tl(satirlar.reduce((t, s) => t + kurus(f(s)), 0));
  return {
    satirlar,
    toplam: {
      borc: topla((s) => Math.max(0, s.bakiye)), alacak: topla((s) => Math.max(0, -s.bakiye)),
      geciken_borc: topla((s) => (s.bakiye > 0 ? s.geciken : 0)), geciken_alacak: topla((s) => (s.bakiye < 0 ? s.geciken : 0)),
    },
    sayilmayan,
  };
}

/** Firmanın dönem dökümü: devir, yürüyen bakiyeli hareketler, dönem toplamları. */
function cariEkstre(db, ayarlar, tarafId, { baslangic, bitis } = {}) {
  const { hesaplar, sayilmayan } = cariHareketleri(db, ayarlar, tarafId);
  const tum = hesaplar.get(tarafId) || [];
  let bakiye = 0;
  let devir = 0;
  const hareketler = [];
  const t = { borc: 0, alacak: 0, alis: 0, alis_kdv: 0, satis: 0, satis_kdv: 0 };
  for (const h of tum) {
    if (bitis && h.tarih > bitis) break;
    bakiye += h.tutar;
    if (baslangic && h.tarih < baslangic) { devir = bakiye; continue; }
    if (h.tutar > 0) t.alacak += h.tutar; else t.borc -= h.tutar;
    // Net alış/satış: iadeler düşülmüş, KDV hariç
    const tur = { ALIS: ['alis', 1], ALIS_IADE: ['alis', -1], SATIS: ['satis', 1], SATIS_IADE: ['satis', -1] }[h.tur];
    if (tur) { t[tur[0]] += tur[1] * h.matrah; t[`${tur[0]}_kdv`] += tur[1] * h.kdv; }
    hareketler.push({
      ...h, tutar: tl(h.tutar), matrah: h.matrah == null ? null : tl(h.matrah), kdv: h.kdv == null ? null : tl(h.kdv),
      borc: h.tutar < 0 ? tl(-h.tutar) : null, alacak: h.tutar > 0 ? tl(h.tutar) : null, bakiye: tl(bakiye),
    });
  }
  const v = vadeDurumu(tum);
  return {
    devir: tl(devir), hareketler, bakiye: tl(bakiye),
    toplam: Object.fromEntries(Object.entries(t).map(([k, x]) => [k, tl(x)])),
    guncel: { bakiye: tl(v.bakiye), geciken: tl(v.geciken), en_eski_vade: v.en_eski_vade },
    sayilmayan: sayilmayan.filter((s) => s.satici_id === tarafId || s.alici_id === tarafId),
  };
}

// --- İrsaliye – fatura eşleştirmesi ---

const ayirNo = (s) => String(s || '').split(/[\s,;]+/).filter(Boolean);

/**
 * Her irsaliyenin fatura durumu:
 *   FATURALI  faturanın üzerinde irsaliye no yazıyor ya da elle bağlandı
 *   OLASI     aynı taraflar, sonraki 30 gün, irsaliyedeki her kalem faturada var
 *   BEKLIYOR  faturası bulunamadı · TAKIP_DISI  faturası beklenmiyor (elle)
 */
function irsaliyeDurumlari(db, ayarlar, id = null) {
  const satici = firmaSql('s.vkn_tckn', ayarlar.firma_vkn);
  const alici = firmaSql('a.vkn_tckn', ayarlar.firma_vkn);
  const irsaliyeler = db.prepare(`
    SELECT d.id, d.belge_no, d.duzenleme_tarihi, d.satici_id, d.alici_id, d.fatura_no, d.parse_durumu,
           s.unvan as satici_unvan, a.unvan as alici_unvan, ${satici.sql} as giden, ${alici.sql} as gelen
    FROM documents d LEFT JOIN taraflar s ON s.id = d.satici_id LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE d.belge_tipi = 'IRSALIYE' AND ((? IS NULL AND d.iptal = 0) OR d.id = ?)
    ORDER BY d.duzenleme_tarihi DESC, d.id DESC
  `).all(...satici.params, ...alici.params, id, id);
  if (!irsaliyeler.length) return [];

  const faturalar = db.prepare(`
    SELECT id, belge_no, duzenleme_tarihi, satici_id, alici_id, irsaliye_nolari FROM documents
    WHERE belge_tipi = 'FATURA' AND iptal = 0 AND parse_durumu <> 'HATALI' AND COALESCE(parse_notu, '') NOT LIKE '%Proforma%'
    ORDER BY duzenleme_tarihi, id
  `).all();
  const noyaGore = new Map();
  const belgeNoya = new Map();
  const taraflaraGore = new Map();
  const koy = (m, k, v) => { if (m.has(k)) m.get(k).push(v); else m.set(k, [v]); };
  for (const f of faturalar) {
    for (const no of ayirNo(f.irsaliye_nolari)) koy(noyaGore, no, f);
    if (f.belge_no) koy(belgeNoya, f.belge_no, f);
    if (f.satici_id != null && f.alici_id != null) koy(taraflaraGore, `${f.satici_id}|${f.alici_id}`, f);
  }
  const kalemSorgusu = db.prepare('SELECT aciklama, miktar FROM items WHERE document_id = ?');
  const onbellek = new Map();
  const kalemler = (belgeId) => {
    if (!onbellek.has(belgeId)) {
      const m = new Map();
      for (const k of kalemSorgusu.all(belgeId)) {
        const ad = urunAnahtari(k.aciklama, '');
        if (ad) m.set(ad, (m.get(ad) || 0) + (k.miktar || 0));
      }
      onbellek.set(belgeId, m);
    }
    return onbellek.get(belgeId);
  };
  const uyumlu = (i, f) => i.satici_id == null || f.satici_id == null || i.satici_id === f.satici_id;
  const gun = bugun();

  return irsaliyeler.map((i) => {
    const sonuc = (durum, f, kaynak) => ({
      id: i.id, belge_no: i.belge_no, tarih: i.duzenleme_tarihi, satici: i.satici_unvan, alici: i.alici_unvan,
      yon: i.gelen ? 'GELEN' : i.giden ? 'GIDEN' : null, parse_durumu: i.parse_durumu, durum, kaynak,
      fatura_id: f?.id ?? null, fatura_no: f?.belge_no ?? null, fatura_tarihi: f?.duzenleme_tarihi ?? null,
      gecen_gun: i.duzenleme_tarihi ? gunFarki(i.duzenleme_tarihi, gun) : null,
      gecikti: (durum === 'BEKLIYOR' || durum === 'OLASI') && i.duzenleme_tarihi != null && gunFarki(i.duzenleme_tarihi, gun) > YASAL_FATURA_GUNU,
    });
    if (i.fatura_no === '-') return sonuc('TAKIP_DISI', null, 'elle');
    if (i.fatura_no) {
      const f = (belgeNoya.get(i.fatura_no) || []).find((x) => uyumlu(i, x));
      return sonuc('FATURALI', f || { belge_no: i.fatura_no }, 'elle');
    }
    const kesin = i.belge_no && (noyaGore.get(i.belge_no) || []).find((f) => uyumlu(i, f));
    if (kesin) return sonuc('FATURALI', kesin, 'fatura');

    const bizim = kalemler(i.id);
    const olasi = bizim.size && i.duzenleme_tarihi && (taraflaraGore.get(`${i.satici_id}|${i.alici_id}`) || []).find((f) => {
      // Faturada başka irsaliye numaraları yazıyorsa bu irsaliyenin faturası değildir.
      if (f.irsaliye_nolari || !f.duzenleme_tarihi) return false;
      const fark = gunFarki(i.duzenleme_tarihi, f.duzenleme_tarihi);
      if (fark < 0 || fark > 30) return false;
      const onun = kalemler(f.id);
      return [...bizim].every(([ad, miktar]) => onun.has(ad) && onun.get(ad) >= miktar - 1e-6);
    });
    return olasi ? sonuc('OLASI', olasi, 'kalem') : sonuc('BEKLIYOR', null, null);
  });
}

module.exports = {
  ayarlariOku, firmaSql, kdvOzeti, cariListesi, cariEkstre, vadeDurumu, irsaliyeDurumlari, ayirNo, iadeMi, dovizMi, bugun, HAREKET_YONU,
};
