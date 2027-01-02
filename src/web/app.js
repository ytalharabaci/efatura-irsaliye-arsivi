'use strict';

const $ = (id) => document.getElementById(id);

// --- Yardımcılar ---------------------------------------------------------

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtPara(n) {
  return Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
// Bir hücre değeri: null/boş ise "-", değilse escape edilmiş metin
function hucre(v) {
  return v == null || v === '' ? '-' : esc(String(v));
}

const tarihBicimi = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
/** "2026-12-28" → "28.12.2026"; tanınmayan biçim olduğu gibi kalır. */
function tarihMetni(v) {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? new Date(v) : null;
  return t && !Number.isNaN(t.getTime()) ? tarihBicimi.format(t) : v;
}
const fmtTarih = (v) => hucre(tarihMetni(v));

// Veritabanı kodlarının ekrandaki karşılıkları
const ETIKET = {
  BASARILI: 'Başarılı', SUPHELI: 'Şüpheli', HATALI: 'Hatalı', TANINMAYAN: 'Tanınmadı', KORUNDU: 'Korundu', IPTAL: 'İptal',
  FATURA: 'Fatura', IRSALIYE: 'İrsaliye', FIS: 'Fiş', SLIP: 'Kart slibi',
};
const etiket = (kod) => ETIKET[kod] || String(kod ?? '-');
function durumRozeti(durum, baslik = '') {
  return `<span class="badge badge-${esc(durum)}"${baslik ? ` title="${esc(baslik)}"` : ''}>${esc(etiket(durum))}</span>`;
}
/** Arşivdeki belgenin rozeti: iptal edildiyse okuma durumu değil "İptal" yazar. */
const belgeRozeti = (d) => (d.iptal ? durumRozeti('IPTAL', 'İptal edildi; hiçbir hesaba girmez') : durumRozeti(d.parse_durumu));

// Okuma notlarında geçen alan kodlarının ekrandaki adları
const ALAN_ADI = {
  mal_hizmet_toplam_tutari: 'Mal/Hizmet Toplam', toplam_iskonto: 'Toplam İskonto', kdv_matrahi: 'KDV Matrahı',
  hesaplanan_kdv_toplam: 'Hesaplanan KDV', vergiler_dahil_toplam_tutar: 'Vergiler Dahil Toplam', odenecek_tutar: 'Ödenecek Tutar',
  duzenleme_tarihi: 'Düzenleme Tarihi', duzenleme_zamani: 'Düzenleme Zamanı', belge_no: 'Belge No', ettn: 'ETTN',
  senaryo: 'Senaryo', fatura_tipi: 'Fatura Tipi', satici_unvan: 'Satıcı Unvanı', satici_vkn_tckn: 'Satıcı VKN/TCKN',
  alici_unvan: 'Alıcı Unvanı', alici_vkn_tckn: 'Alıcı VKN/TCKN',
};
/** "≠ header odenecek_tutar (1200.00)" → "≠ belgedeki Ödenecek Tutar (1.200,00)". Kayıtlı not değişmez. */
function notMetni(notu) {
  if (!notu) return notu;
  return String(notu)
    .replace(/\bheader (?=[a-z_]+\b)/g, 'belgedeki ')
    .replace(/\b[a-z]+(?:_[a-z]+)+\b|\bettn\b/g, (k) => (Object.hasOwn(ALAN_ADI, k) ? ALAN_ADI[k] : k))
    .replace(/(?<![\d.,/-])\d+\.\d{2}(?![\d.,/-])/g, (n) => fmtPara(n));
}

/** Belge bağlantısı: klavyeyle açılır, Ctrl/orta tıkla yeni sekmede açılır. */
function belgeLinki(id, belgeNo) {
  return `<a class="belge-link" href="#belge-${esc(id)}" data-belge-id="${esc(id)}">${esc(belgeNo || '#' + id)}</a>`;
}
/** Satırın tamamını tıklanabilir yapar; yeni sekmede açma tarayıcıya bırakılır. */
function satiriBagla(tr, id) {
  tr.addEventListener('click', (e) => {
    if (e.target.closest('a')) {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
    }
    openDetail(id);
  });
}
function belgeSatirlariniBagla(el) {
  el.querySelectorAll('tr[data-id]').forEach((tr) => satiriBagla(tr, parseInt(tr.dataset.id, 10)));
}

/**
 * Aynı listeye ait isteklerde yalnız sonuncusu ekrana yazılır. Dönen fonksiyon
 * "bu istek hâlâ güncel mi?" sorusunu yanıtlar.
 */
const istekSirasi = {};
function yeniIstek(ad) {
  const sira = istekSirasi[ad] = (istekSirasi[ad] || 0) + 1;
  return () => istekSirasi[ad] === sira;
}
/** İlk yüklemede metin gösterir; yenilemede eski listeyi soluk olarak yerinde tutar. */
function yukleniyor(el, metin = 'Yükleniyor…') {
  if (el.querySelector('table')) el.classList.add('yenileniyor');
  else el.innerHTML = `<p class="info">${metin}</p>`;
}

/** Parse notundan veri kaynağı rozetleri: gömülü XML ve karekod (QR) doğrulaması. */
function kaynakRozetleri(notu) {
  if (!notu) return '';
  let html = '';
  if (notu.includes('UBL XML dosyası')) html += '<span class="badge badge-src" title="Alanlar belgenin resmi UBL-TR XML dosyasından okundu">📄 XML</span>';
  if (notu.includes('Gömülü UBL XML')) html += '<span class="badge badge-src" title="Alanlar PDF\'e gömülü resmi UBL-TR XML\'den okundu">📄 XML</span>';
  if (/\bQR\b/.test(notu)) html += '<span class="badge badge-src" title="Başlık alanları GİB karekodu ile doğrulandı">▣ QR</span>';
  if (notu.includes('Fotoğraftan yapay zeka')) html += '<span class="badge badge-ai" title="Fotoğraf yapay zeka ile okundu; kağıtla karşılaştırın">🤖 Fotoğraf</span>';
  return html;
}

/**
 * Item için net birim maliyeti ve belirlenen kar oranına göre KDV dahil / hariç satış fiyatını hesaplar.
 * Net Satır Tutarı = (Miktar × Birim Fiyat) - İskonto Tutarı
 * Gerçek Birim Maliyet = Net Satır Tutarı / Miktar
 * KDV Hariç Satış Fiyatı = Gerçek Birim Maliyet × (1 + KarOranı / 100)
 * KDV Dahil Satış Fiyatı = KDV Hariç Satış Fiyatı × (1 + KDV_Oranı / 100)
 */
function calculateSellingPrice(item, marginPercent) {
  if (!item || item.birim_fiyat == null) return null;

  const miktar = (item.miktar != null && item.miktar > 0) ? item.miktar : 1;
  const birimFiyat = item.birim_fiyat || 0;
  const iskontoTutari = item.iskonto_tutari || 0;
  const kdvOrani = item.kdv_orani || 0;

  const netSatirTutari = item.net_satir_tutari != null
    ? item.net_satir_tutari
    : Math.max(0, (miktar * birimFiyat) - iskontoTutari);

  const birimMaliyet = miktar > 0 ? (netSatirTutari / miktar) : (birimFiyat - iskontoTutari);
  const birimSatisKdvHaric = birimMaliyet * (1 + marginPercent / 100);
  const birimSatisKdvDahil = birimSatisKdvHaric * (1 + kdvOrani / 100);

  return {
    netSatirTutari,
    birimMaliyet,
    birimSatisKdvHaric,
    birimSatisKdvDahil,
  };
}

/**
 * Satış fiyatı hücresi. data-taban kâr oranı uygulanmamış KDV dahil fiyattır;
 * oran değişince hücreler sunucuya gitmeden yeniden hesaplanır.
 */
function satisHucresi(taban, birim = 'TL') {
  if (taban == null) return '<td class="num satis-fiyati">-</td>';
  return `<td class="num satis-fiyati" data-taban="${taban}" data-birim="${esc(birim)}">${satisMetni(taban, birim)}</td>`;
}
function satisMetni(taban, birim) { return fmtPara(taban * (1 + profitMargin / 100)) + (birim && birim !== 'TL' ? ` ${birim}` : ''); }
function kalemSatisHucresi(item, birim = paraBirimi(item)) {
  const calc = calculateSellingPrice(item, 0);
  return satisHucresi(calc ? calc.birimSatisKdvDahil : null, birim);
}

async function api(url, opts = {}) {
  const fetchOpts = { method: opts.method || 'GET' };
  if (opts.body !== undefined) {
    fetchOpts.headers = { 'Content-Type': 'application/json' };
    fetchOpts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, fetchOpts);
  let json = {};
  try { json = await res.json(); } catch { /* gövdesiz yanıt */ }
  if (!res.ok) {
    const detay = json.detaylar ? ` (${json.detaylar.join(', ')})` : '';
    const hata = new Error((json.error || `Sunucu hatası: ${res.status}`) + detay);
    hata.detaylar = json.detaylar || [];
    throw hata;
  }
  return json;
}

let toastTimer = null;
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = isError ? 'toast-error' : 'toast-ok';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'hidden'; el.textContent = ''; }, isError ? 5000 : 2500);
}

// --- Form alanları: değişiklik takibi ve hata gösterimi -------------------

const alanlar = (container) => [...container.querySelectorAll('[data-f]')];

/** Alan, forma yüklendiği (ya da son kaydedildiği) değerden farklı mı? */
function degistiMi(inp) {
  if (inp.tagName !== 'SELECT') return inp.value !== inp.defaultValue;
  const ilk = [...inp.options].findIndex((o) => o.defaultSelected);
  return inp.selectedIndex !== Math.max(0, ilk);
}
const degisenAlanlar = (container) => alanlar(container).filter(degistiMi);

// data-f="alan" girdilerini {alan: değer} nesnesine toplar.
// Boş string → null (alanı temizle anlamına gelir).
function alanDegerleri(girdiler) {
  const out = {};
  girdiler.forEach((inp) => {
    const v = inp.value.trim();
    out[inp.dataset.f] = v === '' ? null : v;
  });
  return out;
}

/** Kaydedilen alanların şimdiki değerini yeni başlangıç değeri yapar. */
function temizIsaretle(girdiler) {
  girdiler.forEach((inp) => {
    if (inp.tagName === 'SELECT') [...inp.options].forEach((o) => { o.defaultSelected = o.selected; });
    else inp.defaultValue = inp.value;
    inp.classList.remove('degisti');
  });
}

function hatayiKaldir(inp) {
  inp.removeAttribute('aria-invalid');
  inp.removeAttribute('aria-describedby');
  if (inp.nextElementSibling && inp.nextElementSibling.classList.contains('alan-hata')) inp.nextElementSibling.remove();
}
/** Sunucunun "alan: mesaj" hatalarını ilgili alanların altına yazar, ilkine odaklanır. */
let hataNo = 0;
function hatalariGoster(container, detaylar) {
  let ilk = null;
  for (const d of detaylar || []) {
    const [, ad, mesaj] = /^(\w+): (.*)$/.exec(d) || [];
    const inp = ad && container.querySelector(`[data-f="${ad}"]`);
    if (!inp) continue;
    hatayiKaldir(inp);
    const id = 'alan-hata-' + (++hataNo);
    inp.setAttribute('aria-invalid', 'true');
    inp.setAttribute('aria-describedby', id);
    inp.insertAdjacentHTML('afterend', `<small class="alan-hata" id="${id}">${esc(mesaj)}</small>`);
    ilk = ilk || inp;
  }
  if (ilk) ilk.focus();
}

document.addEventListener('input', (e) => {
  const inp = e.target;
  if (!inp.dataset || !inp.dataset.f) return;
  hatayiKaldir(inp);
  inp.classList.toggle('degisti', degistiMi(inp));
  kayitDurumunuGuncelle();
});

const KAYDEDILMEMIS = 'Kaydedilmemiş değişiklikler var. Kaydetmeden devam ederseniz kaybolur. Devam edilsin mi?';
const modalKirliMi = () => Boolean(currentDoc) && degisenAlanlar($('modal-icerik')).length > 0;
const tarafKirliMi = () => degisenAlanlar($('taraf-sonuc')).length > 0;

window.addEventListener('beforeunload', (e) => {
  if (modalKirliMi() || tarafKirliMi() || yukleDevam) e.preventDefault();
});

// --- Düzenleme modu ------------------------------------------------------

let editMode = localStorage.getItem('editMode') === '1';
const editToggle = $('edit-mode-toggle');
editToggle.checked = editMode;
document.body.classList.toggle('edit-mode', editMode);

function duzenlemeModu(acik) {
  editMode = acik;
  editToggle.checked = acik;
  localStorage.setItem('editMode', acik ? '1' : '0');
  document.body.classList.toggle('edit-mode', acik);
  if (currentDoc) openDetail(currentDoc.id);         // modalı yeni modda tazele
  if (aktifTab === 'taraflar') loadTaraflar(tarafPage);
}
editToggle.addEventListener('change', () => {
  if (tarafKirliMi() && !confirm(KAYDEDILMEMIS)) { editToggle.checked = editMode; return; }
  duzenlemeModu(editToggle.checked);
});

// --- Kâr Oranı Yönetimi ----------------------------------------------------
let profitMargin = parseFloat(localStorage.getItem('profitMargin')) || 0;
const marginInput = $('profit-margin-input');
if (marginInput) {
  marginInput.value = profitMargin;
  marginInput.addEventListener('input', () => {
    let val = parseFloat(marginInput.value);
    if (isNaN(val) || val < 0) val = 0;
    profitMargin = val;
    localStorage.setItem('profitMargin', profitMargin);
    document.querySelectorAll('[data-taban]').forEach((td) => { td.textContent = satisMetni(Number(td.dataset.taban), td.dataset.birim); });
  });
}

// --- Liste durumu ve adres çubuğu -----------------------------------------
// Sekme, süzgeç, sıralama ve sayfa adreste tutulur: F5 kaldığı yerden açar,
// Geri/İleri çalışır, adres paylaşılabilir. Açık belge "#belge-12" ile gösterilir.

const SEKMELER = ['belgeler', 'kalem-arama', 'fiyatlar', 'kdv', 'cari', 'irsaliyeler', 'taraflar', 'yukle', 'gozden-gecir'];
// Her listenin adresteki alanları ve karşılık gelen girdi
const ALANLAR = {
  belgeler: {
    tarih_baslangic: 'f-tarih-bas', tarih_bitis: 'f-tarih-bit', belge_tipi: 'f-tip', parse_durumu: 'f-durum',
    satici: 'f-satici', alici: 'f-alici', belge_no: 'f-belge-no',
  },
  'kalem-arama': { q: 'kalem-q' },
  fiyatlar: { q: 'fiyat-q', esik: 'fiyat-esik', degisen: 'fiyat-degisen' },
  kdv: { yil: 'kdv-yil', ay: 'kdv-ay' },
  cari: { q: 'cari-q', durum: 'cari-durum', firma: 'cari-firma', baslangic: 'cari-bas', bitis: 'cari-bit' },
  irsaliyeler: { q: 'irsaliye-q', durum: 'irsaliye-durum', taraf: 'irsaliye-taraf' },
  taraflar: { q: 'taraf-q' },
  yukle: {},
  'gozden-gecir': {},
};
const VARSAYILAN = { 'fiyat-esik': '5', 'irsaliye-durum': 'bekleyen' };     // sunucunun varsayılanıyla aynı
// Son yüklenen durum; toplam, belge penceresindeki "3 / 70" için tutulur
const listeler = Object.fromEntries(SEKMELER.map((ad) => [ad, { sayfa: 0, suzgec: {}, sirala: '', yon: '', toplam: 0 }]));

/** Sekmenin girdilerini {alan: değer} olarak okur; boş ve varsayılan değerler yer almaz. */
function suzgecOku(ad) {
  const f = {};
  for (const [alan, id] of Object.entries(ALANLAR[ad])) {
    const el = $(id);
    const v = el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value.trim();
    if (v && v !== VARSAYILAN[id]) f[alan] = v;
  }
  return f;
}
function suzgecYaz(ad, oku) {
  for (const [alan, id] of Object.entries(ALANLAR[ad])) {
    const el = $(id);
    const v = oku(alan) || '';
    if (el.type === 'checkbox') el.checked = v === '1';
    else el.value = v || VARSAYILAN[id] || '';
  }
}

/** Listenin sunucuya giden süzgeç ve sıralama parametreleri (sayfasız). */
function sorgu(ad) {
  const { suzgec, sirala, yon } = listeler[ad];
  return { ...suzgec, ...(sirala && { sirala, yon }) };
}

function listeAdresi() {
  const p = new URLSearchParams();
  if (aktifTab !== 'belgeler') p.set('sekme', aktifTab);
  for (const [k, v] of Object.entries(sorgu(aktifTab))) p.set(k, v);
  if (listeler[aktifTab].sayfa) p.set('sayfa', listeler[aktifTab].sayfa + 1);
  const s = p.toString();
  return s ? '?' + s : '';
}

let gecmiseEkleme = false;     // adresten durum kurulurken yeni geçmiş kaydı açılmaz
function adresiYaz() {
  const adres = listeAdresi();
  if (adres === location.search) return;
  if (currentDoc) history.replaceState(history.state, '', location.pathname + adres + location.hash);
  else history[gecmiseEkleme ? 'replaceState' : 'pushState'](null, '', location.pathname + adres);
}

/** Liste yüklenirken çağrılır: girdileri okur, sayfayı saklar, adresi günceller. */
function listeDurumu(ad, sayfa) {
  Object.assign(listeler[ad], { sayfa, suzgec: suzgecOku(ad) });
  if (ad === aktifTab) adresiYaz();
  return sorgu(ad);
}

const YUKLEYICI = {
  belgeler: (p) => loadBelgeler(p),
  'kalem-arama': (p) => { if ($('kalem-q').value.trim() || $('kalem-sonuc').querySelector('table')) loadKalemArama(p); },
  fiyatlar: (p) => loadFiyatlar(p),
  kdv: () => loadKdv(),
  cari: (p) => loadCari(p),
  irsaliyeler: (p) => loadIrsaliyeler(p),
  taraflar: (p) => { if (!tarafKirliMi()) loadTaraflar(p); },     // yarım kalan düzeltme korunur
  yukle: () => loadLlmDurum(),
  'gozden-gecir': (p) => loadGozdenGecir(p),
};

/** Adresteki durumu ekrana uygular (ilk açılış, Geri/İleri). */
function adresiUygula() {
  const p = new URLSearchParams(location.search);
  const ad = SEKMELER.includes(p.get('sekme')) ? p.get('sekme') : 'belgeler';
  suzgecYaz(ad, (alan) => p.get(alan));
  const sayfa = Math.max(0, (parseInt(p.get('sayfa'), 10) || 1) - 1);
  Object.assign(listeler[ad], { sayfa, sirala: p.get('sirala') || '', yon: p.get('yon') === 'azalan' ? 'azalan' : 'artan' });
  gecmiseEkleme = true;
  sekmeGoster(ad);
  YUKLEYICI[ad](sayfa);
  adresiYaz();
  gecmiseEkleme = false;
}

const adrestekiBelge = () => Number((/^#belge-(\d+)$/.exec(location.hash) || [])[1]) || null;
let geriYoksay = false;        // pencereyi kapatmak için kendi yaptığımız geri gidiş
window.addEventListener('popstate', () => {
  if (geriYoksay) {
    geriYoksay = false;
    gecmiseEkleme = true;
    adresiYaz();               // pencere açıkken sayfa değiştiyse adresi eşitle
    gecmiseEkleme = false;
    return;
  }
  const belge = adrestekiBelge();
  if (currentDoc && belge !== currentDoc.id) {
    if (modalMesgul || (modalKirliMi() && !confirm(KAYDEDILMEMIS))) {
      history.pushState({ belge: true }, '', location.pathname + listeAdresi() + '#belge-' + currentDoc.id);
      return;
    }
    pencereyiKapat();
  }
  if (listeAdresi() !== location.search) adresiUygula();
  if (belge && !currentDoc) openDetail(belge);
});

// --- Sıralanabilir sütun başlıkları ---------------------------------------

const SONUC_ALANI = {
  belgeler: 'belgeler-sonuc', 'kalem-arama': 'kalem-sonuc', fiyatlar: 'fiyat-sonuc', taraflar: 'taraf-sonuc', 'gozden-gecir': 'gozden-sonuc',
  kdv: 'kdv-sonuc', cari: 'cari-sonuc', irsaliyeler: 'irsaliye-sonuc',
};
/** Sayı ve tarih sütunları ilk tıkta büyükten küçüğe, metinler A'dan Z'ye sıralanır. */
function sutun(ad, alan, baslik, { num = false, azalan = num, ipucu = '' } = {}) {
  const { sirala, yon } = listeler[ad];
  const etkin = sirala === alan;
  return `<th${num ? ' class="num"' : ''}${etkin ? ` aria-sort="${yon === 'azalan' ? 'descending' : 'ascending'}"` : ''}${ipucu ? ` title="${esc(ipucu)}"` : ''}>`
    + `<button type="button" class="sirala" data-sirala="${alan}" data-ilk="${azalan ? 'azalan' : 'artan'}">${esc(baslik)}<span aria-hidden="true">${etkin ? (yon === 'azalan' ? '▼' : '▲') : '↕'}</span></button></th>`;
}
for (const [ad, alanId] of Object.entries(SONUC_ALANI)) {
  const el = $(alanId);
  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-sirala]');
    if (!btn) return;
    if (ad === 'taraflar' && tarafKirliMi() && !confirm(KAYDEDILMEMIS)) return;
    const { sirala: alan, ilk } = btn.dataset;
    const d = listeler[ad];
    // ilk yön → ters yön → sıralamasız
    if (d.sirala !== alan) Object.assign(d, { sirala: alan, yon: ilk });
    else if (d.yon === ilk) d.yon = ilk === 'azalan' ? 'artan' : 'azalan';
    else Object.assign(d, { sirala: '', yon: '' });
    await { belgeler: loadBelgeler, 'kalem-arama': loadKalemArama, fiyatlar: loadFiyatlar, taraflar: loadTaraflar, 'gozden-gecir': loadGozdenGecir, cari: loadCari, irsaliyeler: loadIrsaliyeler }[ad](0);
    const yeni = el.querySelector(`button[data-sirala="${alan}"]`);
    if (yeni) yeni.focus({ preventScroll: true });
  });
}

/** Liste üstü: özet metni ve aynı süzgeçle Excel bağlantısı. */
function listeUstu(ad, yol, metin) {
  return `<div class="liste-ust"><p class="info">${metin}</p>
    <a class="btn-excel" href="${yol}/disa-aktar.xlsx?${esc(new URLSearchParams(sorgu(ad)).toString())}" download title="Yalnız bu sayfayı değil, süzgece uyan tüm kayıtları indirir">Excel’e Aktar</a></div>`;
}
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a.btn-excel');
  if (!a) return;
  const url = new URL(a.href);
  url.searchParams.set('kar', profitMargin);     // satış fiyatı sütunu ekrandakiyle aynı çıksın
  a.href = url.pathname + url.search;
});

// --- Tab yönetimi --------------------------------------------------------

let aktifTab = 'belgeler';
function sekmeGoster(ad) {
  aktifTab = ad;
  document.querySelectorAll('.tab-btn').forEach((b) => {
    const secili = b.dataset.tab === ad;
    b.classList.toggle('active', secili);
    if (secili) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + ad));
}
function sekmeAc(ad) {
  sekmeGoster(ad);
  adresiYaz();
  YUKLEYICI[ad](listeler[ad].sayfa);
}
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => sekmeAc(btn.dataset.tab));
});

// --- Klavye kısayolları ---------------------------------------------------

const ARAMA_KUTUSU = { belgeler: 'f-satici', 'kalem-arama': 'kalem-q', fiyatlar: 'fiyat-q', cari: 'cari-q', irsaliyeler: 'irsaliye-q', taraflar: 'taraf-q' };
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey) return;
  const yaziyor = e.target.matches && e.target.matches('input, select, textarea');
  const ctrl = e.ctrlKey || e.metaKey;

  if (ctrl && e.key.toLowerCase() === 's') {
    const btn = currentDoc ? $('modal-icerik').querySelector('[data-action="tumunu-kaydet"]')
      : e.target.closest && e.target.closest('tr.edit-row') && e.target.closest('tr.edit-row').querySelector('[data-action="taraf-kaydet"]');
    if (currentDoc || btn) e.preventDefault();      // tarayıcının "sayfayı kaydet" penceresi açılmasın
    if (btn && !modalMesgul) btn.click();
    return;
  }
  if (ctrl && e.key === 'Enter' && currentDoc) {
    const btn = $('modal-icerik').querySelector('[data-action="kaydet-sonraki"]');
    if (btn && !modalMesgul) { e.preventDefault(); btn.click(); }
    return;
  }
  if (ctrl || yaziyor) return;

  if (currentDoc) {
    if (!editMode && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      belgeyeGec(e.key === 'ArrowRight' ? 1 : -1);
    }
    return;
  }
  if (e.key === '/' && ARAMA_KUTUSU[aktifTab]) {
    e.preventDefault();
    $(ARAMA_KUTUSU[aktifTab]).select();
    $(ARAMA_KUTUSU[aktifTab]).focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const satirlar = [...document.querySelectorAll('.tab.active tbody a.belge-link, .tab.active tbody .satir-dugme')];
    if (!satirlar.length) return;
    e.preventDefault();
    const i = satirlar.indexOf(document.activeElement);
    const j = i === -1 ? 0 : Math.min(satirlar.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    satirlar[j].focus();
  }
});

// --- Belgeler sekmesi ----------------------------------------------------

let currentPage = 0;
const PAGE_SIZE = 50;

async function loadBelgeler(page = 0) {
  currentPage = page;
  const el = $('belgeler-sonuc');
  const guncel = yeniIstek('belgeler');
  araliklariIsaretle();
  yukleniyor(el);
  const params = new URLSearchParams({ ...listeDurumu('belgeler', page), limit: PAGE_SIZE, offset: page * PAGE_SIZE });
  try {
    const json = await api('/api/documents?' + params);
    if (!guncel()) return;
    if (!json.data.length && json.total) { loadBelgeler(Math.ceil(json.total / PAGE_SIZE) - 1); return; }  // son sayfa boşaldı
    el.classList.remove('yenileniyor');
    listeler.belgeler.toplam = json.total;
    renderBelgeler(json, page);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    $('pagination').innerHTML = '';
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

function renderBelgeler({ total, data }, page) {
  const el = $('belgeler-sonuc');
  if (!data.length) {
    el.innerHTML = '<p class="empty">Sonuç bulunamadı.</p>';
    $('pagination').innerHTML = '';
    return;
  }

  el.innerHTML = `
    ${listeUstu('belgeler', '/api/documents', `${total.toLocaleString('tr-TR')} belge bulundu.`)}
    <table>
      <thead>
        <tr>
          ${sutun('belgeler', 'id', '#', { azalan: true })}${sutun('belgeler', 'tarih', 'Tarih', { azalan: true })}${sutun('belgeler', 'tip', 'Tip')}${sutun('belgeler', 'belge_no', 'Belge No')}
          ${sutun('belgeler', 'satici', 'Satıcı')}${sutun('belgeler', 'alici', 'Alıcı')}
          ${sutun('belgeler', 'tutar', 'Ödenecek Tutar', { num: true })}${sutun('belgeler', 'durum', 'Durum', { ipucu: 'Önce hatalı, sonra şüpheli belgeler' })}
        </tr>
      </thead>
      <tbody>
        ${data.map((d) => `
          <tr data-id="${d.id}">
            <td>${d.id}</td>
            <td class="tarih">${fmtTarih(d.duzenleme_tarihi)}</td>
            <td>${esc(etiket(d.belge_tipi))}</td>
            <td>${belgeLinki(d.id, d.belge_no)}</td>
            <td>${hucre(d.satici_unvan)}</td>
            <td>${hucre(d.alici_unvan)}</td>
            <td class="num">${tutarMetni(d.odenecek_tutar, d)}</td>
            <td>
              ${belgeRozeti(d)}
              ${d.parse_notu && d.parse_notu.includes('Yapay Zeka') ? '<span class="badge badge-ai" title="Yapay Zeka (LLM) ile özel üretilmiş parser kullanıldı">🤖 AI Parser</span>' : ''}${kaynakRozetleri(d.parse_notu)}
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  belgeSatirlariniBagla(el);

  renderPagination($('pagination'), total, page, loadBelgeler);
}

// Pencereli sayfalama: 1 … (aktif±2) … son — binlerce sayfada buton patlaması olmaz
function renderPagination(el, total, page, onPage) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) { el.innerHTML = ''; return; }

  const nums = new Set([0, 1, pages - 2, pages - 1]);
  for (let i = page - 2; i <= page + 2; i++) if (i >= 0 && i < pages) nums.add(i);
  const sirali = [...nums].filter((i) => i >= 0 && i < pages).sort((a, b) => a - b);

  const parts = [`<button ${page === 0 ? 'disabled' : ''} data-p="${page - 1}" aria-label="Önceki sayfa">‹</button>`];
  let prev = -1;
  for (const i of sirali) {
    if (prev !== -1 && i - prev > 1) parts.push('<span class="page-gap">…</span>');
    parts.push(`<button ${i === page ? 'class="active" aria-current="page"' : ''} data-p="${i}" aria-label="Sayfa ${i + 1}">${i + 1}</button>`);
    prev = i;
  }
  parts.push(`<button ${page >= pages - 1 ? 'disabled' : ''} data-p="${page + 1}" aria-label="Sonraki sayfa">›</button>`);
  el.innerHTML = parts.join('');
  el.querySelectorAll('button[data-p]').forEach((b) => {
    b.addEventListener('click', () => {
      onPage(parseInt(b.dataset.p, 10));
      window.scrollTo(0, 0);
    });
  });
}

$('btn-ara').addEventListener('click', () => loadBelgeler(0));
$('btn-temizle').addEventListener('click', () => {
  suzgecYaz('belgeler', () => '');
  loadBelgeler(0);
});
document.querySelectorAll('#tab-belgeler .filters input, #tab-belgeler .filters select').forEach((el) => {
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadBelgeler(0); });
});

// Tarih, tip ve durum seçilince "Ara" beklenmez. Tarih elle yazılırken yıl
// "0002, 0020…" diye ara değerler alır; bunlar aranmaz.
let suzgecSaati = null;
const suzgecDegisti = () => JSON.stringify(suzgecOku('belgeler')) !== JSON.stringify(listeler.belgeler.suzgec);
['f-tarih-bas', 'f-tarih-bit', 'f-tip', 'f-durum'].forEach((id) => {
  $(id).addEventListener('change', () => {
    araliklariIsaretle();
    clearTimeout(suzgecSaati);
    suzgecSaati = setTimeout(() => {
      const yarim = ['f-tarih-bas', 'f-tarih-bit'].some((t) => $(t).value && $(t).value < '1990');
      if (!yarim && suzgecDegisti()) loadBelgeler(0);
    }, 300);
  });
});

// Hazır tarih aralıkları
const gunMetni = (y, a, g) => new Date(Date.UTC(y, a, g)).toISOString().slice(0, 10);
function tarihAraligi(ad) {
  const b = new Date();
  const [y, a] = [b.getFullYear(), b.getMonth()];
  return {
    'bu-ay': [gunMetni(y, a, 1), gunMetni(y, a + 1, 0)],
    'gecen-ay': [gunMetni(y, a - 1, 1), gunMetni(y, a, 0)],
    'son-90': [gunMetni(y, a, b.getDate() - 89), gunMetni(y, a, b.getDate())],
    'bu-yil': [gunMetni(y, 0, 1), gunMetni(y, 11, 31)],
    'gecen-yil': [gunMetni(y - 1, 0, 1), gunMetni(y - 1, 11, 31)],
  }[ad];
}
function araliklariIsaretle() {
  document.querySelectorAll('[data-aralik]').forEach((btn) => {
    const [bas, bit] = tarihAraligi(btn.dataset.aralik);
    btn.setAttribute('aria-pressed', String($('f-tarih-bas').value === bas && $('f-tarih-bit').value === bit));
  });
}
document.querySelectorAll('[data-aralik]').forEach((btn) => {
  btn.addEventListener('click', () => {
    // Seçili aralığa yeniden basmak onu kaldırır
    const secili = btn.getAttribute('aria-pressed') === 'true';
    const [bas, bit] = secili ? ['', ''] : tarihAraligi(btn.dataset.aralik);
    $('f-tarih-bas').value = bas;
    $('f-tarih-bit').value = bit;
    loadBelgeler(0);
  });
});

// Satıcı/alıcı adı önerileri
['f-satici', 'f-alici'].forEach((id) => {
  const inp = $(id);
  let saat = null;
  inp.addEventListener('input', (e) => {
    clearTimeout(saat);
    // Öneri seçilince (tuş basımı değil) hemen ara
    if (!e.inputType || e.inputType === 'insertReplacementText') { loadBelgeler(0); return; }
    const q = inp.value.trim();
    if (q.length < 2) return;
    saat = setTimeout(async () => {
      const guncel = yeniIstek('oneri-' + id);
      try {
        const { data } = await api('/api/taraflar?' + new URLSearchParams({ q, limit: 10 }));
        if (guncel()) inp.list.innerHTML = [...new Set(data.map((t) => t.unvan))].map((u) => `<option value="${esc(u)}"></option>`).join('');
      } catch { /* öneri olmadan da aranabilir */ }
    }, 200);
  });
});

// --- Kalem arama ---------------------------------------------------------

$('btn-kalem-ara').addEventListener('click', () => loadKalemArama(0));
$('kalem-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadKalemArama(0); });

const TOPLAM_ADI = {
  ALIS: 'Alış', ALIS_IADE: 'Alıştan iade', SATIS: 'Satış', SATIS_IADE: 'Satıştan iade', FATURA: 'Fatura', IADE: 'İade', FIS: 'Fiş', IRSALIYE: 'İrsaliye', IPTAL: 'İptal belge',
};
/** Alış, satış, iade ve döviz toplamları karıştırılmadan ayrı yazılır (KDV hariç). */
function kalemToplamlari(toplamlar) {
  return toplamlar.map((t) => (t.tutar === null
    ? `${TOPLAM_ADI[t.tur]}: ${t.adet.toLocaleString('tr-TR')} kalem (toplama girmez)`
    : `${TOPLAM_ADI[t.tur]}: <b>${fmtPara(t.tutar)} ${esc(paraBirimi(t))}</b>`)).join(' · ');
}

async function loadKalemArama(page = 0) {
  const guncel = yeniIstek('kalem');
  const parametreler = listeDurumu('kalem-arama', page);
  const q = $('kalem-q').value.trim();
  const el = $('kalem-sonuc');
  if (q.length < 2) { el.classList.remove('yenileniyor'); el.innerHTML = '<p class="info">En az 2 karakter girin.</p>'; $('kalem-pagination').innerHTML = ''; return; }

  yukleniyor(el, 'Aranıyor…');
  try {
    const json = await api('/api/items?' + new URLSearchParams({ ...parametreler, limit: PAGE_SIZE, offset: page * PAGE_SIZE }));
    if (!guncel()) return;
    listeler['kalem-arama'].toplam = json.total;
    el.classList.remove('yenileniyor');
    if (!json.data.length) { el.innerHTML = '<p class="empty">Sonuç bulunamadı.</p>'; $('kalem-pagination').innerHTML = ''; return; }

    el.innerHTML = `
      ${listeUstu('kalem-arama', '/api/items', `${json.total.toLocaleString('tr-TR')} kalem bulundu. ${kalemToplamlari(json.toplamlar)}`)}
      <table>
        <thead>
          <tr>
            ${sutun('kalem-arama', 'belge_no', 'Belge No')}${sutun('kalem-arama', 'tarih', 'Tarih', { azalan: true })}${sutun('kalem-arama', 'satici', 'Satıcı')}${sutun('kalem-arama', 'aciklama', 'Açıklama')}
            ${sutun('kalem-arama', 'miktar', 'Miktar', { num: true })}${sutun('kalem-arama', 'birim_fiyat', 'Birim Fiyat', { num: true })}<th class="num">İskonto</th>
            <th class="num" title="Net Birim Maliyet (KDV Hariç İskontolu)">Birim Maliyet</th>
            <th class="num">KDV%</th>${sutun('kalem-arama', 'tutar', 'Tutar', { num: true })}
            <th class="num satis-fiyati" title="Kâr oranına ve KDV dahil net maliyete göre hesaplanır">Satış Fiyatı (KDV Dahil)</th>
          </tr>
        </thead>
        <tbody>
          ${json.data.map((i) => {
            const calc = calculateSellingPrice(i, 0);
            const birimMaliyetStr = calc ? fmtPara(calc.birimMaliyet) : '-';
            const iskontoStr = i.iskonto_tutari ? fmtPara(i.iskonto_tutari) : '-';
            return `
              <tr data-id="${i.document_id}">
                <td>${belgeLinki(i.document_id, i.belge_no)}${i.belge_tipi === 'IRSALIYE' ? ' <small>irsaliye</small>' : i.belge_tipi === 'FIS' ? ' <small>fiş</small>' : ''}${i.iptal ? ' <small>iptal</small>' : ''}</td>
                <td class="tarih">${fmtTarih(i.duzenleme_tarihi)}</td>
                <td>${hucre(i.satici_unvan)}</td>
                <td>${hucre(i.aciklama)}</td>
                <td class="num">${i.miktar != null ? esc(String(i.miktar)) : '-'} ${hucre(i.birim) === '-' ? '' : hucre(i.birim)}</td>
                <td class="num">${tutarMetni(i.birim_fiyat, i)}</td>
                <td class="num">${iskontoStr}</td>
                <td class="num">${birimMaliyetStr}</td>
                <td class="num">${i.kdv_orani != null ? '%' + esc(String(i.kdv_orani)) : '-'}</td>
                <td class="num">${tutarMetni(i.net_satir_tutari ?? i.mal_hizmet_tutari, i)}</td>
                ${kalemSatisHucresi(i)}
              </tr>`;
          }).join('')}
        </tbody>
      </table>`;

    belgeSatirlariniBagla(el);
    renderPagination($('kalem-pagination'), json.total, page, loadKalemArama);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    $('kalem-pagination').innerHTML = '';
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

// --- Fiyat takibi sekmesi -------------------------------------------------

$('btn-fiyat-ara').addEventListener('click', () => loadFiyatlar(0));
$('fiyat-degisen').addEventListener('change', () => loadFiyatlar(0));
$('fiyat-esik').addEventListener('change', () => loadFiyatlar(0));
$('fiyat-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadFiyatlar(0); });

function degisimRozeti(o) {
  if (o.degisim_yuzde == null) return '-';
  const yon = o.degisim_yuzde > 0 ? '▲' : (o.degisim_yuzde < 0 ? '▼' : '');
  const sinif = o.uyari ? (o.degisim_yuzde > 0 ? 'fiyat-artti' : 'fiyat-dustu') : '';
  return `<span class="${sinif}">${yon} %${fmtPara(Math.abs(o.degisim_yuzde))}</span>`;
}

async function loadFiyatlar(page = 0) {
  const guncel = yeniIstek('fiyat');
  const el = $('fiyat-sonuc');
  yukleniyor(el);
  try {
    const params = { ...listeDurumu('fiyatlar', page), limit: PAGE_SIZE, offset: page * PAGE_SIZE };
    const json = await api('/api/fiyatlar?' + new URLSearchParams(params));
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    if (!json.data.length) {
      el.innerHTML = '<p class="empty">Gösterilecek alış fiyatı yok.</p>';
      $('fiyat-pagination').innerHTML = '';
      return;
    }
    const fiyat = (g) => (g ? `${fmtPara(g.fiyat)}<br><small>${fmtTarih(g.tarih)}</small>` : '-');
    el.innerHTML = `
      ${listeUstu('fiyatlar', '/api/fiyatlar', `${json.total.toLocaleString('tr-TR')} ürün; ${json.uyari_sayisi.toLocaleString('tr-TR')} üründe fiyat en az %${esc(json.esik)} değişmiş.`)}
      <table>
        <thead><tr>
          <th class="secim"><span class="gizli-metin">Birleştirmek için seç</span></th>${sutun('fiyatlar', 'urun', 'Ürün')}<th>Birim</th>${sutun('fiyatlar', 'satici', 'Son Satıcı')}${sutun('fiyatlar', 'alis', 'Alış', { num: true })}
          ${sutun('fiyatlar', 'onceki', 'Önceki Fiyat', { num: true })}${sutun('fiyatlar', 'son', 'Son Fiyat', { num: true })}${sutun('fiyatlar', 'degisim', 'Değişim', { num: true })}
          ${sutun('fiyatlar', 'en_dusuk', 'En Düşük', { num: true })}
          <th class="num satis-fiyati" title="Son alış fiyatı × kâr oranı × KDV">Satış Fiyatı (KDV Dahil)</th>
        </tr></thead>
        <tbody>
          ${json.data.map((o, n) => `
            <tr data-fiyat="${n}">
              <td class="secim"><input type="checkbox" data-sec aria-label="${esc(o.aciklama)} ürününü birleştirmek için seç" ${seciliUrunler.has(o.anahtar) ? 'checked' : ''} /></td>
              <td><button type="button" class="satir-dugme" aria-expanded="false">${hucre(o.aciklama)}</button>${o.urun_id ? ` <span class="badge badge-src">${esc(o.uyeler.length)} ad birleşik</span>` : ''}</td><td>${hucre(o.birim)}</td><td>${hucre(o.son.satici)}</td>
              <td class="num">${esc(o.alis_sayisi)}</td>
              <td class="num">${fiyat(o.onceki)}</td><td class="num">${fiyat(o.son)}</td>
              <td class="num">${degisimRozeti(o)}</td>
              <td class="num" title="${o.en_dusuk.satici ? esc(o.en_dusuk.satici) : ''}">${fiyat(o.en_dusuk)}</td>
              ${satisHucresi(o.son.fiyat * (1 + (o.kdv_orani || 0) / 100))}
            </tr>`).join('')}
        </tbody>
      </table>`;
    el.querySelectorAll('tr[data-fiyat]').forEach((tr) => {
      const ozet = json.data[Number(tr.dataset.fiyat)];
      tr.addEventListener('click', (e) => { if (!e.target.closest('.secim')) fiyatGecmisi(tr, ozet); });
      tr.querySelector('[data-sec]').addEventListener('change', (e) => urunSecimi(ozet, e.target.checked));
    });
    renderPagination($('fiyat-pagination'), json.total, page, loadFiyatlar);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    $('fiyat-pagination').innerHTML = '';
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

/** Satırın altında o ürünün alış geçmişini açar/kapatır. */
function fiyatGecmisi(tr, ozet) {
  const dugme = tr.querySelector('.satir-dugme');
  const acik = tr.nextElementSibling;
  if (acik && acik.classList.contains('fiyat-gecmis')) { acik.remove(); dugme.setAttribute('aria-expanded', 'false'); return; }
  dugme.setAttribute('aria-expanded', 'true');
  const satir = document.createElement('tr');
  satir.className = 'no-click fiyat-gecmis';
  const birlesik = Boolean(ozet.urun_id);
  satir.innerHTML = `<td colspan="10">${birlesik ? `<p class="row-actions birlesik-not">Miktar ve fiyatlar ${hucre(ozet.birim)} birimine çevrilmiştir. <button type="button" class="btn-gri" data-ayir>Birleştirmeyi Geri Al</button></p>` : ''}<table>
    <thead><tr><th>Tarih</th><th>Satıcı</th>${birlesik ? '<th>Faturadaki Ad</th>' : ''}<th>Belge No</th><th class="num">Miktar</th><th class="num">Net Birim Fiyat</th></tr></thead>
    <tbody>${ozet.gecmis.map((g) => `
      <tr data-belge="${esc(g.document_id)}"><td class="tarih">${fmtTarih(g.tarih)}</td><td>${hucre(g.satici)}</td>${birlesik ? `<td>${hucre(g.aciklama)}</td>` : ''}<td>${belgeLinki(g.document_id, g.belge_no)}</td>
      <td class="num">${esc(g.miktar.toLocaleString('tr-TR'))}</td><td class="num">${fmtPara(g.fiyat)}</td></tr>`).join('')}
    </tbody></table></td>`;
  if (birlesik) satir.querySelector('[data-ayir]').addEventListener('click', () => urunuAyir(ozet));
  satir.querySelectorAll('tr[data-belge]').forEach((s) => satiriBagla(s, Number(s.dataset.belge)));
  tr.after(satir);
}

// --- Taraflar sekmesi ----------------------------------------------------

/** Liste yenilenince açık düzenleme satırları kapanır; kaydedilmemiş varsa önce sorulur. */
function taraflariYenile(page) {
  if (tarafKirliMi() && !confirm(KAYDEDILMEMIS)) return;
  loadTaraflar(page);
}
$('btn-taraf-ara').addEventListener('click', () => taraflariYenile(0));
$('taraf-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') taraflariYenile(0); });

let tarafPage = 0;

const tarafCache = new Map();

/** Taraf kaydı ortaktır: birden çok belgeyi etkileyecek düzeltme önce onaylanır. */
function tarafOnayi(unvan, belgeSayisi) {
  return belgeSayisi < 2
    || confirm(`“${unvan}” kaydındaki düzeltme ${belgeSayisi.toLocaleString('tr-TR')} belgeyi etkileyecek. Kaydedilsin mi?`);
}

async function loadTaraflar(page = 0) {
  tarafPage = page;
  const guncel = yeniIstek('taraf');
  const el = $('taraf-sonuc');
  yukleniyor(el);
  const parametreler = listeDurumu('taraflar', page);
  try {
    const json = await api('/api/taraflar?' + new URLSearchParams({ ...parametreler, limit: PAGE_SIZE, offset: page * PAGE_SIZE }));
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    tarafCache.clear();
    json.data.forEach((t) => tarafCache.set(t.id, t));
    if (!json.data.length) { el.innerHTML = '<p class="empty">Kayıtlı taraf yok.</p>'; $('taraf-pagination').innerHTML = ''; return; }

    el.innerHTML = `
      ${listeUstu('taraflar', '/api/taraflar', `${json.total.toLocaleString('tr-TR')} taraf.`)}
      <table>
        <thead>
          <tr><th class="secim-sutunu"><span class="gizli-metin">Seç</span></th>${sutun('taraflar', 'unvan', 'Unvan')}${sutun('taraflar', 'vkn', 'VKN/TCKN')}${sutun('taraflar', 'vergi_dairesi', 'Vergi Dairesi')}<th>E-Posta</th><th>Telefon</th>${sutun('taraflar', 'belge', 'Belge', { num: true })}${editMode ? '<th>İşlem</th>' : ''}</tr>
        </thead>
        <tbody>
          ${json.data.map((t) => tarafSatiri(t)).join('')}
        </tbody>
      </table>`;
    renderPagination($('taraf-pagination'), json.total, page, taraflariYenile);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    $('taraf-pagination').innerHTML = '';
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

function tarafSatiri(t) {
  return `
    <tr data-taraf-id="${t.id}" class="no-click">
      <td><input type="checkbox" data-taraf-sec ${seciliTaraflar.has(t.id) ? 'checked' : ''} aria-label="${esc(t.unvan)} birleştirmek için seç" /></td>
      <td>${hucre(t.unvan)}</td>
      <td>${hucre(t.vkn_tckn)}</td>
      <td>${hucre(t.vergi_dairesi)}</td>
      <td>${hucre(t.eposta)}</td>
      <td>${hucre(t.telefon)}</td>
      <td class="num">${(t.satici_belge_sayisi || 0) + (t.alici_belge_sayisi || 0)}</td>
      ${editMode ? `<td class="row-actions"><button class="btn-kucuk" data-action="taraf-duzenle">Düzenle</button></td>` : ''}
    </tr>`;
}

function tarafDuzenleSatiri(t) {
  const inp = (f, v, ph, w) =>
    `<input type="text" data-f="${f}" value="${v == null ? '' : esc(String(v))}" placeholder="${ph}" aria-label="${ph}" autocomplete="off" style="width:${w}px" />`;
  return `
    <tr data-taraf-id="${t.id}" class="edit-row no-click">
      <td></td>
      <td>${inp('unvan', t.unvan, 'Unvan (zorunlu)', 220)}</td>
      <td>${inp('vkn_tckn', t.vkn_tckn, 'VKN/TCKN', 110)}</td>
      <td>${inp('vergi_dairesi', t.vergi_dairesi, 'Vergi dairesi', 140)}</td>
      <td>${inp('eposta', t.eposta, 'E-posta', 150)}</td>
      <td>${inp('telefon', t.telefon, 'Telefon', 110)}</td>
      <td class="num">${(t.satici_belge_sayisi || 0) + (t.alici_belge_sayisi || 0)}</td>
      <td class="row-actions">
        <button class="btn-kucuk btn-yesil" data-action="taraf-kaydet">Kaydet</button>
        <button class="btn-kucuk btn-gri" data-action="taraf-iptal">İptal</button>
      </td>
    </tr>`;
}

// Taraf tablosu olay delegasyonu
$('taraf-sonuc').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const tr = btn.closest('tr[data-taraf-id]');
  const id = parseInt(tr.dataset.tarafId, 10);

  if (btn.dataset.action === 'taraf-duzenle') {
    const t = tarafCache.get(id);
    if (!t) return;
    tr.outerHTML = tarafDuzenleSatiri(t);
    $('taraf-sonuc').querySelector(`tr[data-taraf-id="${id}"] input`).focus();
  } else if (btn.dataset.action === 'taraf-iptal') {
    tr.outerHTML = tarafSatiri(tarafCache.get(id));
  } else if (btn.dataset.action === 'taraf-kaydet') {
    const t = tarafCache.get(id);
    const degisen = degisenAlanlar(tr);
    if (!degisen.length) { tr.outerHTML = tarafSatiri(t); return; }
    if (!tarafOnayi(t.unvan, (t.satici_belge_sayisi || 0) + (t.alici_belge_sayisi || 0))) return;
    btn.disabled = true;
    try {
      const yeni = await api(`/api/taraflar/${id}`, { method: 'PATCH', body: alanDegerleri(degisen) });
      tarafCache.set(id, { ...t, ...yeni });
      tr.outerHTML = tarafSatiri(tarafCache.get(id));   // diğer açık satırlara dokunulmaz
      toast('Taraf güncellendi.');
    } catch (err) {
      btn.disabled = false;
      hatalariGoster(tr, err.detaylar);
      toast(err.message, true);
    }
  }
});

// --- Aynı firmanın kayıtlarını birleştirme ---

const seciliTaraflar = new Map();      // id → taraf; sayfa ve arama değişince korunur
const tarafBelgeSayisi = (t) => (t.satici_belge_sayisi || 0) + (t.alici_belge_sayisi || 0);

$('taraf-sonuc').addEventListener('change', (e) => {
  if (!e.target.matches('[data-taraf-sec]')) return;
  const t = tarafCache.get(Number(e.target.closest('tr').dataset.tarafId));
  if (e.target.checked) seciliTaraflar.set(t.id, t); else seciliTaraflar.delete(t.id);
  tarafBirlestirmeCubugu();
});

function tarafBirlestirmeCubugu() {
  const el = $('taraf-birlestir');
  const n = seciliTaraflar.size;
  if (!n) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="secim-cubugu"><span>${n} kayıt seçildi${n < 2 ? '. Birleştirmek için aynı firmanın diğer kaydını da seçin; aramanız seçimi bozmaz.' : ''}</span>
    <button type="button" data-is="birlestir" ${n < 2 ? 'disabled' : ''}>Aynı Firma Olarak Birleştir</button><button type="button" class="btn-gri" data-is="temizle">Seçimi Kaldır</button></div>`;
}

function tarafSeciminiTemizle() {
  seciliTaraflar.clear();
  tarafBirlestirmeCubugu();
  document.querySelectorAll('[data-taraf-sec]').forEach((c) => { c.checked = false; });
}

function tarafBirlestirmeFormu() {
  // VKN'li ve belgesi çok olan kayıt önerilir
  const l = [...seciliTaraflar.values()].sort((a, b) => Boolean(b.vkn_tckn) - Boolean(a.vkn_tckn) || tarafBelgeSayisi(b) - tarafBelgeSayisi(a));
  const farkliVkn = new Set(l.map((t) => t.vkn_tckn).filter(Boolean)).size > 1;
  $('taraf-birlestir').innerHTML = `<form class="ayar-formu">
    <h2>Hangi kayıt kalsın?</h2>
    ${farkliVkn ? '<p class="edit-uyari">Seçilen kayıtların VKN’leri farklı. Ayrı şirketler olabilirler; yalnız biri yanlış okunduysa birleştirin.</p>' : ''}
    <ul class="uye-listesi">${l.map((t, i) => `<li><label><input type="radio" name="hedef" value="${t.id}" ${i ? '' : 'checked'} /> <b>${esc(t.unvan)}</b> ${t.vkn_tckn ? esc(t.vkn_tckn) : 'VKN yok'}, ${tarafBelgeSayisi(t).toLocaleString('tr-TR')} belge</label></li>`).join('')}</ul>
    <p class="info">Diğer kayıtların belgeleri ve ödemeleri kalan kayda taşınır, sonra silinirler. Geri alınamaz.</p>
    <div class="form-satiri"><button type="submit">Birleştir</button><button type="button" class="btn-gri" data-is="vazgec">Vazgeç</button></div>
  </form>`;
  $('taraf-birlestir').querySelector('input').focus();
}

$('taraf-birlestir').addEventListener('click', (e) => {
  const is = e.target.dataset.is;
  if (is === 'birlestir') tarafBirlestirmeFormu();
  else if (is === 'temizle') tarafSeciminiTemizle();
  else if (is === 'vazgec') tarafBirlestirmeCubugu();
});
$('taraf-birlestir').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (tarafKirliMi() && !confirm(KAYDEDILMEMIS)) return;
  const hedef_id = Number(new FormData(e.target).get('hedef'));
  const dugme = e.target.querySelector('[type=submit]');
  dugme.disabled = true;
  try {
    const t = await api('/api/taraflar/birlestir', { method: 'POST', body: { hedef_id, kaynak_idler: [...seciliTaraflar.keys()].filter((id) => id !== hedef_id) } });
    toast(`Kayıtlar “${t.unvan}” altında birleştirildi.`);
    tarafSeciminiTemizle();
    loadTaraflar(0);
  } catch (err) {
    dugme.disabled = false;
    toast(err.message, true);
  }
});

// --- Belge Yükle sekmesi ----------------------------------------------------

async function loadLlmDurum() {
  try {
    const { activeLlm } = await api('/api/extractors');
    $('llm-durum').textContent = activeLlm.usable
      ? `Yapay zeka desteği açık: ${activeLlm.providerName}, model ${activeLlm.model}`
      : 'Yapay zeka desteği kapalı (API anahtarı tanımlı değil)';
  } catch { /* bilgi amaçlı */ }
}

const dropZone = $('drop-zone');
const fileInput = $('file-input');

dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  yukleDosyalar([...fileInput.files]);
  fileInput.value = '';
});

// Dosya pencerenin neresine bırakılırsa bırakılsın yakalanır; aksi halde
// tarayıcı PDF'i açar ve panelden çıkılır.
const dosyaSurukleniyor = (e) => Boolean(e.dataTransfer) && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragover', (e) => {
  if (!dosyaSurukleniyor(e)) return;
  e.preventDefault();
  dropZone.classList.add('drag');
});
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dropZone.classList.remove('drag'); });
window.addEventListener('drop', (e) => {
  if (!dosyaSurukleniyor(e)) return;
  e.preventDefault();
  dropZone.classList.remove('drag');
  const dosyalar = [...e.dataTransfer.files];
  if (currentDoc) { toast('Önce açık belgeyi kapatın, sonra dosyayı bırakın.', true); return; }
  if (aktifTab !== 'yukle') sekmeAc('yukle');
  yukleDosyalar(dosyalar);
});

let yukleDevam = false;

async function yukleDosyalar(files) {
  const pdfler = files.filter((f) => /\.(?:pdf|xml|zip|jpe?g|png|webp)$/i.test(f.name) || /^(?:application\/pdf|image\/(?:jpeg|png|webp))$/.test(f.type));
  const atlanan = files.length - pdfler.length;
  if (!pdfler.length) { toast('PDF, XML, zip ya da fotoğraf (JPG, PNG) seçilmedi.', true); return; }
  if (yukleDevam) { toast('Önceki yükleme hâlâ sürüyor, bekleyin.', true); return; }
  yukleDevam = true;

  const el = $('yukle-sonuc');
  el.innerHTML = `
    ${atlanan ? `<p class="info">${atlanan} dosya atlandı: yalnız PDF, XML, zip, JPG, PNG ve WebP okunur.</p>` : ''}
    <table>
      <thead><tr><th>Dosya</th><th>Sonuç</th><th>Belge No</th><th class="num">Kalem</th><th>Not</th></tr></thead>
      <tbody id="yukle-tbody"></tbody>
    </table>`;
  const tbody = $('yukle-tbody');

  const sonuclar = [];
  for (const f of pdfler) {
    const tr = document.createElement('tr');
    tbody.appendChild(tr);
    sonuclar.push(...await dosyaYukle(f, tr));
  }
  yuklemeBitti(pdfler.length, sonuclar);
}

/** Dosya ve belge sayısı ayrı söylenir: bir PDF'te ya da zip'te birden çok fatura olabilir. */
function yuklemeBitti(dosyaSayisi, durumlar) {
  yukleDevam = false;
  const kayitli = durumlar.filter((d) => d === 'BASARILI' || d === 'SUPHELI').length;
  const korunan = durumlar.filter((d) => d === 'KORUNDU').length;
  const sorunlu = durumlar.length - kayitli - korunan;
  toast(`${dosyaSayisi} dosyadan ${kayitli} belge kaydedildi`
    + (korunan ? `, arşivdeki ${korunan} belge korundu` : '')
    + (sorunlu ? `, ${sorunlu} belge okunamadı` : '') + '.', sorunlu > 0 && kayitli === 0);
  loadBelgeler(0);
  refreshGozdenBadge();
}

/**
 * Tek PDF'i gönderir, sonucu tr satırına (ve birden çok belge varsa ardına
 * eklenen satırlara) yazar. Belge durumlarını döndürür.
 */
async function dosyaYukle(f, tr, uzerineYaz = false) {
  tr.className = 'no-click';
  tr.innerHTML = `<td>${esc(f.name)}</td><td colspan="4" class="info">Okunuyor…</td>`;
  try {
    const res = await fetch('/api/upload?filename=' + encodeURIComponent(f.name) + (uzerineYaz ? '&uzerine_yaz=1' : ''), {
      method: 'POST',
      headers: { 'Content-Type': f.type.startsWith('image/') ? f.type : 'application/octet-stream' },
      body: f,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && !json.durum) throw new Error(json.error || `Sunucu hatası: ${res.status}`);

    // Bir PDF'te birden fazla fatura olabilir — her belge ayrı satır olur.
    const belgeler = json.belgeler && json.belgeler.length ? json.belgeler : [json];
    const satirlar = [];
    belgeler.forEach((belge, idx) => {
      // Dinleyicisiz yeni satır: aynı satıra ikinci yüklemede tıklama üst üste binmesin
      const satir = document.createElement('tr');
      const isAi = belge.is_dynamic_parser || (belge.mesaj && belge.mesaj.includes('Yapay Zeka'));
      const aiBadge = isAi ? '<span class="badge badge-ai" title="Yapay Zeka (LLM) tarafından özel parser yazıldı">🤖 AI Parser</span>' : '';
      const badge = durumRozeti(belge.durum, belge.skor != null ? `Güven skoru: ${belge.skor}/100` : '') + aiBadge + kaynakRozetleri(belge.mesaj);
      const dosyaAdMetni = json.atlanan_dosya != null ? `${f.name} › ${belge.dosya}` : belgeler.length > 1 ? `${f.name} (#${idx + 1})` : f.name;
      satir.innerHTML = `
        <td>${esc(dosyaAdMetni)}</td>
        <td>${badge}</td>
        <td>${belge.document_id ? belgeLinki(belge.document_id, belge.belge_no) : hucre(belge.belge_no)}</td>
        <td class="num">${belge.kalem_sayisi != null ? belge.kalem_sayisi : '-'}</td>
        <td>${hucre(notMetni(belge.mesaj))}</td>`;
      if (belge.document_id) satiriBagla(satir, belge.document_id);
      else satir.className = 'no-click';
      satirlar.push(satir);
    });
    tr.replaceWith(...satirlar);

    // Elle düzeltilmiş belge: üzerine yazma yalnız kullanıcı isterse. Dosya
    // başına tek düğme, çünkü aynı PDF'teki tüm belgeler birlikte işlenir.
    const ilkKorunan = belgeler.findIndex((b) => b.durum === 'KORUNDU' && !b.pdf_kayitli);
    if (ilkKorunan !== -1) {
      const dugme = document.createElement('button');
      dugme.type = 'button';
      dugme.className = 'btn-kucuk btn-kirmizi';
      dugme.textContent = 'Düzeltmeleri Sil ve Yeniden Oku';
      dugme.addEventListener('click', (e) => { e.stopPropagation(); uzerineYazarakYukle(f, satirlar); });
      const hucreNot = satirlar[ilkKorunan].lastElementChild;
      hucreNot.classList.add('row-actions', 'korundu-not');
      hucreNot.append(' ', dugme);
    }
    return belgeler.map((b) => b.durum);
  } catch (err) {
    tr.innerHTML = `<td>${esc(f.name)}</td><td>${durumRozeti('HATALI')}</td><td colspan="3">${esc(err.message)}</td>`;
    return ['HATALI'];
  }
}

async function uzerineYazarakYukle(f, satirlar) {
  if (yukleDevam) { toast('Önceki yükleme hâlâ sürüyor, bekleyin.', true); return; }
  if (!confirm(`“${f.name}” yeniden okunacak ve bu dosyadaki belgelerde elle yaptığınız düzeltmeler silinecek. Bu işlem geri alınamaz. Devam edilsin mi?`)) return;
  yukleDevam = true;
  const [tr, ...digerleri] = satirlar;
  digerleri.forEach((s) => s.remove());
  const yeni = document.createElement('tr');
  tr.replaceWith(yeni);
  yuklemeBitti(1, await dosyaYukle(f, yeni, true));
}

// --- Gözden geçir sekmesi ------------------------------------------------

let gozdenPage = 0;

async function loadGozdenGecir(page = 0) {
  gozdenPage = page;
  const guncel = yeniIstek('gozden');
  const el = $('gozden-sonuc');
  yukleniyor(el);
  try {
    const { total, data } = await api('/api/documents?' + new URLSearchParams({
      ...listeDurumu('gozden-gecir', page), parse_durumu: 'SUPHELI,HATALI', limit: PAGE_SIZE, offset: page * PAGE_SIZE,
    }));
    if (!guncel()) return;
    if (!data.length && total) { loadGozdenGecir(Math.ceil(total / PAGE_SIZE) - 1); return; }  // son sayfa boşaldı
    el.classList.remove('yenileniyor');
    listeler['gozden-gecir'].toplam = total;
    guncelleGozdenBadge(total);
    renderPagination($('gozden-pagination'), total, page, loadGozdenGecir);
    if (!data.length) { el.innerHTML = '<p class="empty">Harika! Gözden geçirilecek belge yok.</p>'; return; }

    el.innerHTML = `
      <p class="info">${total.toLocaleString('tr-TR')} belge gözden geçirme bekliyor.</p>
      <table>
        <thead><tr>${sutun('gozden-gecir', 'id', '#', { azalan: true })}${sutun('gozden-gecir', 'tarih', 'Tarih', { azalan: true })}${sutun('gozden-gecir', 'belge_no', 'Belge No')}${sutun('gozden-gecir', 'satici', 'Satıcı')}<th>Kaynak Dosya</th>${sutun('gozden-gecir', 'durum', 'Durum', { ipucu: 'Önce hatalı, sonra şüpheli belgeler' })}<th>Not</th></tr></thead>
        <tbody>
          ${data.map((d) => `
            <tr data-id="${d.id}">
              <td>${d.id}</td>
              <td class="tarih">${fmtTarih(d.duzenleme_tarihi)}</td>
              <td>${belgeLinki(d.id, d.belge_no)}</td>
              <td>${hucre(d.satici_unvan)}</td>
              <td class="kaynak">${hucre(d.kaynak_dosya)}</td>
              <td>
                ${durumRozeti(d.parse_durumu)}
                ${d.parse_notu && d.parse_notu.includes('Yapay Zeka') ? '<span class="badge badge-ai" title="Yapay Zeka (LLM) ile özel üretilmiş parser kullanıldı">🤖 AI Parser</span>' : ''}${kaynakRozetleri(d.parse_notu)}
              </td>
              <td>${hucre(notMetni(d.parse_notu))}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;

    belgeSatirlariniBagla(el);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    $('gozden-pagination').innerHTML = '';
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

function guncelleGozdenBadge(sayi) {
  const b = $('gozden-badge');
  if (sayi > 0) { b.textContent = sayi; b.classList.remove('hidden'); }
  else b.classList.add('hidden');
}

async function refreshGozdenBadge() {
  try {
    const { total } = await api('/api/documents?' + new URLSearchParams({ parse_durumu: 'SUPHELI,HATALI', limit: 1 }));
    guncelleGozdenBadge(total);
  } catch { /* rozet kritik değil */ }
}

// --- Belge detay modal ---------------------------------------------------

let currentDoc = null;
let modalMesgul = false;      // kayıt sürerken pencere kapatılamaz
let modalOncesiOdak = null;

async function openDetail(id) {
  const guncel = yeniIstek('detay');
  const ilkAcilis = $('modal-overlay').classList.contains('hidden');
  if (ilkAcilis) {
    modalOncesiOdak = document.activeElement;
    gezinmeKur(id);
  }
  try {
    const d = await api(`/api/documents/${id}`);
    if (!guncel()) return;
    const ayniBelge = currentDoc && currentDoc.id === d.id;
    currentDoc = d;
    $('modal-icerik').innerHTML = aracCubugu(d) + (editMode ? renderDetailEdit(d) : renderDetail(d));
    $('modal-overlay').classList.remove('hidden');
    pdfPaneli();
    arkaPlaniKilitle(true);
    if (!ayniBelge) $('modal-overlay').scrollTop = 0;
    $('modal').focus({ preventScroll: true });

    // Geri tuşu pencereyi kapatır. Yeni sekmede açılan bağlantıda ek kayıt gerekmez.
    const adres = location.pathname + location.search + '#belge-' + d.id;
    if (ilkAcilis && !adrestekiBelge()) history.pushState({ belge: true }, '', adres);
    else history.replaceState(history.state, '', adres);
  } catch (err) {
    toast(err.message, true);
  }
}

// --- Önceki / sonraki belge ---

let gezinme = null;            // pencerenin açıldığı listedeki belge sırası

function listedekiBelgeler() {
  return [...new Set([...document.querySelectorAll('.tab.active a.belge-link')].map((a) => Number(a.dataset.belgeId)))];
}
function gezinmeKur(id) {
  const ids = listedekiBelgeler();
  const { sayfa, toplam } = listeler[aktifTab];
  const sayfali = aktifTab === 'belgeler' || aktifTab === 'gozden-gecir';
  gezinme = ids.includes(id) && ids.length > 1
    ? { ids, sekme: aktifTab, onceki: sayfali ? sayfa * PAGE_SIZE : 0, toplam: sayfali ? Math.max(toplam, ids.length) : ids.length }
    : null;
}

/** Listedeki önceki/sonraki belgeyi açar; geçilemezse false döner. */
async function belgeyeGec(yon) {
  if (modalMesgul || !gezinme || !currentDoc) return false;
  if (modalKirliMi() && !confirm(KAYDEDILMEMIS)) return false;
  const i = gezinme.ids.indexOf(currentDoc.id) + yon;
  if (gezinme.ids[i]) { await openDetail(gezinme.ids[i]); return true; }

  modalMesgul = true;
  try {
    if (gezinme.sekme === 'gozden-gecir' && yon > 0) {
      // Düzeltilen belgeler listeden çıktıkça sayfalar kayar; kalanlar yeniden sorulur
      const { data } = await api('/api/documents?' + new URLSearchParams({ ...sorgu('gozden-gecir'), parse_durumu: 'SUPHELI,HATALI', limit: 500 }));
      const yeni = data.map((d) => d.id).filter((id) => !gezinme.ids.includes(id));
      gezinme.ids.push(...yeni);
    } else if (gezinme.sekme === 'belgeler') {
      const sayfa = listeler.belgeler.sayfa + yon;
      if (sayfa >= 0 && sayfa * PAGE_SIZE < listeler.belgeler.toplam) {
        await loadBelgeler(sayfa);
        const ids = listedekiBelgeler();
        if (ids.length) {
          Object.assign(gezinme, { ids, onceki: sayfa * PAGE_SIZE });
          modalMesgul = false;
          await openDetail(yon > 0 ? ids[0] : ids[ids.length - 1]);
          return true;
        }
      }
    }
  } catch (err) {
    toast(err.message, true);
    return false;
  } finally {
    modalMesgul = false;
  }
  if (gezinme.ids[i]) { await openDetail(gezinme.ids[i]); return true; }
  toast(yon > 0 ? 'Listenin sonuna geldiniz.' : 'Listenin başındasınız.');
  return false;
}

/** Pencerenin üst çubuğu: listede gezinme, PDF ve düzenleme düğmeleri. */
function aracCubugu(d) {
  const sira = gezinme ? gezinme.onceki + gezinme.ids.indexOf(d.id) + 1 : 0;
  return `
    <div class="arac-cubugu">
      ${gezinme ? `
        <button type="button" class="btn-sade" data-action="onceki-belge" title="Listedeki önceki belge (←)">‹ Önceki</button>
        <span class="sira">${sira.toLocaleString('tr-TR')} / ${Math.max(gezinme.toplam, sira).toLocaleString('tr-TR')}</span>
        <button type="button" class="btn-sade" data-action="sonraki-belge" title="Listedeki sonraki belge (→)">Sonraki ›</button>` : ''}
      <span class="bosluk"></span>
      ${d.pdf_var
    ? `<button type="button" class="btn-sade" data-action="pdf-goster" aria-pressed="${pdfAcikMi()}">${pdfDugmesi(d)}</button>`
    : d.kaynak_xml
      ? `<a class="belge-link" href="/api/documents/${d.id}/pdf" title="Bu belge XML dosyasından okundu. PDF’ini de yüklerseniz burada görüntülenir.">XML’i indir</a>`
      : '<span class="info-kucuk">Kaynak dosya diskte bulunamadı</span>'}
      ${d.parse_durumu === 'SUPHELI' && !d.iptal ? '<button type="button" class="btn-yesil" data-action="onayla" title="Kaynak belgeyle karşılaştırdıysanız ve değerler doğruysa durumu Başarılı yapar">Belge Doğru, Onayla</button>' : ''}
      ${editMode ? '' : '<button type="button" data-action="duzenle" title="Düzenleme modunu açar">Düzenle</button>'}
    </div>`;
}

// --- Kaynak PDF paneli ---
// Düzenlerken açık, okurken kapalı başlar; tercih iki durum için ayrı saklanır.

const pdfAnahtari = () => (editMode ? 'pdfDuzenle' : 'pdfOku');
const pdfAcikMi = () => (localStorage.getItem(pdfAnahtari()) ?? (editMode ? '1' : '0')) === '1';

const kaynakAdi = (d) => (d.kaynak_resim ? 'Fotoğrafı' : 'PDF’i');
const pdfDugmesi = (d) => `${kaynakAdi(d)} ${pdfAcikMi() ? 'Gizle' : 'Göster'}`;

function pdfPaneli() {
  const panel = $('pdf-panel');
  const acik = Boolean(currentDoc && currentDoc.pdf_var && pdfAcikMi());
  $('modal-overlay').classList.toggle('pdf-acik', acik);
  panel.classList.toggle('hidden', !acik);
  if (!acik) { panel.innerHTML = ''; delete panel.dataset.belge; return; }
  // Kaydettikten sonra form yenilenir ama PDF yerinde (aynı sayfada) kalır
  if (panel.dataset.belge === String(currentDoc.id)) return;
  panel.dataset.belge = currentDoc.id;
  const adres = `/api/documents/${currentDoc.id}/pdf`;
  panel.innerHTML = `${currentDoc.kaynak_resim
    ? `<div class="kaynak-resim"><img src="${adres}" alt="Belgenin fotoğrafı" /></div>`
    : `<iframe src="${adres}#view=FitH" title="Kaynak PDF"></iframe>`}
    <a class="belge-link" href="${adres}" target="_blank" rel="noopener">${kaynakAdi(currentDoc)} yeni sekmede aç</a>`;
}

/** Pencere açıkken arkadaki sayfa kaymaz, tıklanmaz ve Tab ile gezilmez. */
function arkaPlaniKilitle(kilitli) {
  document.body.classList.toggle('modal-acik', kilitli);
  document.querySelectorAll('header, .tab, footer').forEach((el) => { el.inert = kilitli; });
}

/** Kullanıcının kapatma isteği: kaydedilmemiş değişiklik varsa önce sorulur. */
function kapatmayiDene() {
  if (modalMesgul) return;
  if (modalKirliMi() && !confirm(KAYDEDILMEMIS)) return;
  closeModal();
}
$('modal-kapat').addEventListener('click', kapatmayiDene);
// Basış da boşlukta başlamalı: metin seçerken dışarı taşan fare pencereyi kapatmasın
let boslugaBasildi = false;
$('modal-overlay').addEventListener('mousedown', (e) => { boslugaBasildi = e.target.id === 'modal-overlay'; });
$('modal-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'modal-overlay' && boslugaBasildi) kapatmayiDene();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('modal-overlay').classList.contains('hidden')) kapatmayiDene();
});

/** Pencereyi kapatır ve adresi listeye döndürür. */
function closeModal() {
  pencereyiKapat();
  if (!adrestekiBelge()) return;
  if (history.state && history.state.belge) { geriYoksay = true; history.back(); }
  else history.replaceState(null, '', location.pathname + location.search);
}
function pencereyiKapat() {
  const id = currentDoc && currentDoc.id;
  yeniIstek('detay');         // yoldaki yanıt pencereyi yeniden açmasın
  $('modal-overlay').classList.add('hidden');
  $('modal-icerik').innerHTML = '';
  currentDoc = null;
  gezinme = null;
  pdfPaneli();
  arkaPlaniKilitle(false);
  // Son bakılan belgenin satırına, yoksa pencere açılmadan önceki öğeye dönülür
  const hedef = document.querySelector(`.tab.active a[data-belge-id="${id}"]`)
    || (modalOncesiOdak && modalOncesiOdak !== document.body && modalOncesiOdak.isConnected ? modalOncesiOdak : null);
  if (hedef) hedef.focus({ preventScroll: true });
}

// Listeleri sessizce tazele (modal işlemlerinden sonra)
function refreshArkaplan() {
  loadBelgeler(currentPage);
  if (aktifTab === 'gozden-gecir') loadGozdenGecir(gozdenPage);
  else refreshGozdenBadge();
  if (['kdv', 'cari', 'irsaliyeler', 'fiyatlar'].includes(aktifTab)) YUKLEYICI[aktifTab](listeler[aktifTab].sayfa);
}

// --- Salt-okunur detay ---

function renderDetail(d) {
  const field = (label, val) => val != null && val !== ''
    ? `<div><dt>${esc(label)}</dt><dd>${esc(String(val))}</dd></div>` : '';
  const tutar = (label, val) => field(label, val != null ? `${fmtPara(val)} ${paraBirimi(d)}` : null);
  const baglanti = (label, liste) => (liste.length
    ? `<div><dt>${esc(label)}</dt><dd>${liste.map((x) => (x.id ? belgeLinki(x.id, x.belge_no) : `${esc(x.belge_no)} <small>arşivde yok</small>`)).join(', ')}</dd></div>` : '');
  const f = d.fatura_durumu;

  const isAiParsed = Boolean(d.parse_notu && d.parse_notu.includes('Yapay Zeka'));

  return `
    <h2 class="modal-baslik" id="modal-baslik">${esc(etiket(d.belge_tipi))} — ${esc(d.belge_no || d.ettn || '#' + d.id)}
      ${belgeRozeti(d)}
      ${isAiParsed ? '<span class="badge badge-ai" title="Yapay Zeka (LLM) ile özel üretilmiş parser kullanıldı">🤖 AI Parser</span>' : ''}${kaynakRozetleri(d.parse_notu)}
    </h2>
    ${isAiParsed ? (d.parse_notu.includes('doğrudan çıkarım')
    ? '<div class="ai-parsed-banner">🤖 <b>Yapay Zeka Doğrudan Çıkarım:</b> Bu belge yerel LLM tarafından doğrudan okunmuştur; alanları kontrol etmeniz önerilir.</div>'
    : '<div class="ai-parsed-banner">🤖 <b>Yapay Zeka Özel Parser:</b> Bu PDF standart şablonlar tarafından okunamadığı için Yapay Zeka (LLM) tarafından özel Parser (çıkartıcı kod) üretilerek ayrıştırılmıştır.</div>') : ''}
    <dl class="ozet">
      ${field('Düzenleme Tarihi', tarihMetni(d.duzenleme_tarihi))}
      ${field('Düzenleme Zamanı', d.duzenleme_zamani)}
      ${field('Senaryo', d.senaryo)}
      ${field('Fatura Tipi', d.fatura_tipi)}
      ${field('Vade', tarihMetni(d.vade_tarihi))}
      ${baglanti('İrsaliye', d.irsaliyeler || [])}
      ${f ? (f.fatura_no ? baglanti(f.durum === 'OLASI' ? 'Olası Fatura' : 'Fatura', [{ id: f.fatura_id, belge_no: f.fatura_no }]) : field('Fatura', IRSALIYE_DURUMU[f.durum])) : ''}
      ${field('ETTN', d.ettn)}
      ${field('Okuma Notu', notMetni(d.parse_notu))}
    </dl>

    <div class="uc-sutun">
    <section><h3 class="detail-section-title">Satıcı</h3>
    <dl class="detay-liste">
      ${field('Unvan', d.satici_unvan)}
      ${field('VKN/TCKN', d.satici_vkn_tckn)}
      ${field('Vergi Dairesi', d.satici_vergi_dairesi)}
      ${field('Adres', d.satici_adres)}
      ${field('E-Posta', d.satici_eposta)}
      ${field('Telefon', d.satici_telefon)}
    </dl></section>

    <section><h3 class="detail-section-title">Alıcı</h3>
    <dl class="detay-liste">
      ${field('Unvan', d.alici_unvan)}
      ${field('VKN/TCKN', d.alici_vkn_tckn)}
      ${field('Vergi Dairesi', d.alici_vergi_dairesi)}
      ${field('Adres', d.alici_adres)}
      ${field('E-Posta', d.alici_eposta)}
      ${field('Telefon', d.alici_telefon)}
    </dl></section>

    <section><h3 class="detail-section-title">Tutarlar</h3>
    <dl class="detay-liste tutarlar">
      ${tutar('Mal/Hizmet Toplam', d.mal_hizmet_toplam_tutari)}
      ${tutar('Toplam İskonto', d.toplam_iskonto || null)}
      ${tutar('KDV Matrahı (Net)', d.kdv_matrahi)}
      ${tutar('Hesaplanan KDV', d.hesaplanan_kdv_toplam)}
      ${tutar('Diğer Vergiler', d.diger_vergiler || null)}
      ${tutar('Vergiler Dahil Toplam', d.vergiler_dahil_toplam_tutar)}
      ${tutar('KDV Tevkifatı', d.tevkifat_tutari || null)}
      ${tutar('Stopaj', d.stopaj_tutari || null)}
      ${d.doviz_kuru ? field('Döviz Kuru', d.doviz_kuru.toLocaleString('tr-TR', { maximumFractionDigits: 6 }) + ' TL') : ''}
      ${tutar('Ödenecek Tutar', d.odenecek_tutar)}
    </dl></section>
    </div>

    ${d.notlar ? `<p class="detail-section-title">Notlar</p><p class="notlar">${esc(d.notlar)}</p>` : ''}

    <h3 class="detail-section-title">Kalemler (${d.items.length})</h3>
    ${d.items.length ? `
      <div class="tablo-kaydir"><table>
        <thead>
          <tr>
            <th>#</th><th>Açıklama</th><th class="num">Miktar</th><th>Birim</th>
            <th class="num">Birim Fiyat</th><th class="num">İskonto</th>
            <th class="num" title="Net Birim Maliyet (KDV Hariç İskontolu)">Birim Maliyet</th>
            <th class="num">KDV%</th><th class="num">KDV Tutarı</th><th class="num">Net Satır Tutarı</th>
            <th class="num satis-fiyati" title="Kâr oranına ve KDV dahil net maliyete göre hesaplanır">Satış Fiyatı (KDV Dahil)</th>
          </tr>
        </thead>
        <tbody>
          ${d.items.map((i) => {
            const calc = calculateSellingPrice(i, 0);
            const birimMaliyetStr = calc ? fmtPara(calc.birimMaliyet) : '-';
            const iskontoStr = i.iskonto_tutari ? fmtPara(i.iskonto_tutari) : '-';
            const netSatirStr = calc ? fmtPara(calc.netSatirTutari) : (i.mal_hizmet_tutari != null ? fmtPara(i.mal_hizmet_tutari) : '-');
            return `
              <tr class="no-click">
                <td>${hucre(i.sira_no)}</td>
                <td>${hucre(i.aciklama)}</td>
                <td class="num">${i.miktar != null ? esc(String(i.miktar)) : '-'}</td>
                <td>${hucre(i.birim)}</td>
                <td class="num">${i.birim_fiyat != null ? fmtPara(i.birim_fiyat) : '-'}</td>
                <td class="num">${iskontoStr}</td>
                <td class="num">${birimMaliyetStr}</td>
                <td class="num">${i.kdv_orani != null ? '%' + esc(String(i.kdv_orani)) : '-'}</td>
                <td class="num">${i.kdv_tutari != null ? fmtPara(i.kdv_tutari) : '-'}</td>
                <td class="num">${netSatirStr}</td>
                ${kalemSatisHucresi(i, paraBirimi(d))}
              </tr>`;
          }).join('')}
        </tbody>
      </table></div>` : '<p class="empty">Kalem bulunamadı.</p>'}

    ${d.kaynak_dosya ? `<p class="kaynak-dosya">Kaynak: ${esc(d.kaynak_dosya)}</p>` : ''}
  `;
}

// --- Düzenlenebilir detay ---

/** Girdi kutusu değeri: sayılar Türkçe ondalık virgülle, gruplamasız. */
function girdiDegeri(val) {
  if (val == null) return '';
  return esc(typeof val === 'number' ? String(val).replace('.', ',') : String(val));
}

function inputAlan(label, f, val, opts = {}) {
  const tip = opts.tip || 'text';
  const v = girdiDegeri(val);
  return `
    <label class="edit-alan">
      <span>${esc(label)}</span>
      <input type="${tip}" data-f="${f}" value="${v}" autocomplete="off" ${opts.ph ? `placeholder="${esc(opts.ph)}"` : ''} />
    </label>`;
}

function renderDetailEdit(d) {
  const durumSecenek = ['BASARILI', 'SUPHELI', 'HATALI']
    .map((s) => `<option value="${s}" ${d.parse_durumu === s ? 'selected' : ''}>${etiket(s)}</option>`).join('');
  const tipSecenek = ['FATURA', 'IRSALIYE', 'FIS', 'SLIP']
    .map((s) => `<option value="${s}" ${d.belge_tipi === s ? 'selected' : ''}>${etiket(s)}</option>`).join('');

  return `
    <h2 class="modal-baslik" id="modal-baslik">${esc(etiket(d.belge_tipi))} ${esc(d.belge_no || '#' + d.id)} düzenleniyor
      ${belgeRozeti(d)}
    </h2>

    ${d.parse_notu && d.parse_durumu !== 'BASARILI' ? `<div class="edit-sorun"><b>Kontrol edilecek:</b> ${esc(notMetni(d.parse_notu))}</div>` : ''}
    <div class="edit-uyari">Değişiklikler “Tümünü Kaydet” ile veritabanına yazılır. Değişen alanlar sarı görünür.</div>

    <div id="edit-header">
      <p class="detail-section-title">Belge Başlığı</p>
      <div class="edit-grid">
        <label class="edit-alan"><span>Belge Tipi</span><select data-f="belge_tipi">${tipSecenek}</select></label>
        ${inputAlan('Belge No', 'belge_no', d.belge_no)}
        ${inputAlan('ETTN', 'ettn', d.ettn)}
        ${inputAlan('Düzenleme Tarihi', 'duzenleme_tarihi', d.duzenleme_tarihi, { tip: 'date' })}
        ${inputAlan('Düzenleme Zamanı', 'duzenleme_zamani', d.duzenleme_zamani, { ph: 'Örn. 14:30:00…' })}
        ${inputAlan('Senaryo', 'senaryo', d.senaryo)}
        ${inputAlan('Fatura Tipi', 'fatura_tipi', d.fatura_tipi)}
        ${inputAlan('Para Birimi', 'para_birimi', d.para_birimi, { ph: 'TRY' })}
        ${inputAlan('Döviz Kuru (TL)', 'doviz_kuru', d.doviz_kuru, { ph: 'Yalnız dövizli belgede…' })}
        ${inputAlan('Vade Tarihi', 'vade_tarihi', d.vade_tarihi, { tip: 'date' })}
        ${inputAlan('Mal/Hizmet Toplam', 'mal_hizmet_toplam_tutari', d.mal_hizmet_toplam_tutari)}
        ${inputAlan('Toplam İskonto', 'toplam_iskonto', d.toplam_iskonto)}
        ${inputAlan('KDV Matrahı', 'kdv_matrahi', d.kdv_matrahi)}
        ${inputAlan('Hesaplanan KDV', 'hesaplanan_kdv_toplam', d.hesaplanan_kdv_toplam)}
        ${inputAlan('Diğer Vergiler (ÖTV, ÖİV…)', 'diger_vergiler', d.diger_vergiler)}
        ${inputAlan('Vergiler Dahil Toplam', 'vergiler_dahil_toplam_tutar', d.vergiler_dahil_toplam_tutar)}
        ${inputAlan('KDV Tevkifatı', 'tevkifat_tutari', d.tevkifat_tutari)}
        ${inputAlan('Stopaj', 'stopaj_tutari', d.stopaj_tutari)}
        ${inputAlan('Ödenecek Tutar', 'odenecek_tutar', d.odenecek_tutar)}
        ${d.belge_tipi === 'FATURA' ? inputAlan('İrsaliye No (virgülle)', 'irsaliye_nolari', d.irsaliye_nolari) : ''}
        <label class="edit-alan"><span>Okuma Durumu</span><select data-f="parse_durumu">${durumSecenek}</select></label>
        ${inputAlan('Okuma Notu', 'parse_notu', d.parse_notu)}
        ${inputAlan('Notlar', 'notlar', d.notlar)}
      </div>
    </div>

    ${tarafEditBlok('Satıcı', 'satici', d)}
    ${tarafEditBlok('Alıcı', 'alici', d)}

    <p class="detail-section-title">Kalemler (<span class="kalem-sayisi">${d.items.length}</span>)</p>
    <div class="tablo-kaydir"><table id="edit-items-table">
      <thead>
        <tr><th>#</th><th>Açıklama</th><th>Miktar</th><th>Birim</th><th>Birim Fiyat</th><th>İsk.%</th><th>İskonto</th><th>Tutar</th><th class="num" title="İskonto düşülmüş, KDV hariç; kaydedince hesaplanır">Net</th><th>KDV%</th><th>KDV Tutarı</th><th class="satis-fiyati" title="Kâr oranına göre tarayıcıda hesaplanır; kayıtlı veri değildir">Satış Fiyatı</th><th>İşlem</th></tr>
      </thead>
      <tbody>
        ${d.items.map((i) => kalemSatiri(i)).join('')}
      </tbody>
    </table></div>
    <button type="button" class="btn-kucuk" data-action="kalem-ekle" style="margin-top:8px">+ Kalem Ekle</button>

    <div class="edit-eylemler">
      <button type="button" class="btn-yesil" data-action="tumunu-kaydet" title="Ctrl+S">Tümünü Kaydet</button>
      ${gezinme ? '<button type="button" class="btn-yesil" data-action="kaydet-sonraki" title="Ctrl+Enter. Kaydeder ve doğrular; tutarlar tutuyorsa listedeki sonraki belgeyi açar.">Kaydet, Doğrula, Sonrakine Geç</button>' : ''}
      <button type="button" data-action="revalidate" title="Varsa değişiklikleri kaydeder; kalem toplamlarını başlıktaki tutarlarla karşılaştırıp okuma durumunu günceller">✓ Yeniden Doğrula</button>
      <span id="kayit-durumu" role="status"></span>
      <button type="button" class="btn-gri" data-action="iptal" title="İptal edilen belge arşivde kalır ama KDV, cari, fiyat ve irsaliye takibine girmez">${d.iptal ? 'İptali Geri Al' : 'İptal Edildi Olarak İşaretle'}</button>
      <button type="button" class="btn-kirmizi" data-action="belge-sil">Belgeyi Sil</button>
    </div>

    ${d.kaynak_dosya ? `<p class="kaynak-dosya">Kaynak: ${esc(d.kaynak_dosya)}</p>` : ''}
  `;
}

function tarafEditBlok(baslik, prefix, d) {
  const tarafId = d[prefix + '_id'];
  if (!tarafId) {
    return `
    <div data-yeni-taraf="${prefix}">
      <p class="detail-section-title">${baslik} <span class="info-kucuk">(okunamadı, elle girin; VKN kayıtlıysa mevcut taraf bağlanır)</span></p>
      <div class="edit-grid">
        ${inputAlan('Unvan', 'unvan', null)}
        ${inputAlan('VKN/TCKN', 'vkn_tckn', null)}
        ${inputAlan('Vergi Dairesi', 'vergi_dairesi', null)}
        ${inputAlan('Adres', 'adres', null)}
      </div>
    </div>`;
  }
  return `
    <div data-taraf-blok="${tarafId}" data-unvan="${esc(d[prefix + '_unvan'] ?? '')}" data-belge-sayisi="${d[prefix + '_belge_sayisi']}">
      <p class="detail-section-title">${baslik} <span class="info-kucuk">(ortak kayıt: düzeltme ${d[prefix + '_belge_sayisi'].toLocaleString('tr-TR')} belgeye yansır)</span></p>
      <div class="edit-grid">
        ${inputAlan('Unvan', 'unvan', d[prefix + '_unvan'])}
        ${inputAlan('VKN/TCKN', 'vkn_tckn', d[prefix + '_vkn_tckn'])}
        ${inputAlan('Vergi Dairesi', 'vergi_dairesi', d[prefix + '_vergi_dairesi'])}
        ${inputAlan('Adres', 'adres', d[prefix + '_adres'])}
        ${inputAlan('E-Posta', 'eposta', d[prefix + '_eposta'])}
        ${inputAlan('Telefon', 'telefon', d[prefix + '_telefon'])}
      </div>
    </div>`;
}

function kalemSatiri(i) {
  const inp = (f, v, w, ad) =>
    `<input type="text" data-f="${f}" value="${girdiDegeri(v)}" aria-label="${ad}" autocomplete="off" style="width:${w}px" />`;
  return `
    <tr data-item-id="${i.id || ''}" class="no-click">
      <td>${inp('sira_no', i.sira_no, 36, 'Sıra no')}</td>
      <td>${inp('aciklama', i.aciklama, 220, 'Açıklama')}</td>
      <td>${inp('miktar', i.miktar, 60, 'Miktar')}</td>
      <td>${inp('birim', i.birim, 60, 'Birim')}</td>
      <td>${inp('birim_fiyat', i.birim_fiyat, 80, 'Birim fiyat')}</td>
      <td>${inp('iskonto_orani', i.iskonto_orani, 50, 'İskonto oranı')}</td>
      <td>${inp('iskonto_tutari', i.iskonto_tutari, 70, 'İskonto tutarı')}</td>
      <td>${inp('mal_hizmet_tutari', i.mal_hizmet_tutari, 80, 'Tutar')}</td>
      <td class="num">${i.net_satir_tutari != null ? fmtPara(i.net_satir_tutari) : '-'}</td>
      <td>${inp('kdv_orani', i.kdv_orani, 45, 'KDV oranı')}</td>
      <td>${inp('kdv_tutari', i.kdv_tutari, 75, 'KDV tutarı')}</td>
      ${kalemSatisHucresi(i)}
      <td class="row-actions">
        <button type="button" class="btn-kucuk btn-kirmizi" data-action="kalem-sil">Sil</button>
      </td>
    </tr>`;
}

// --- Düzenleme formunu kaydetme -------------------------------------------

function kayitDurumunuGuncelle() {
  const el = $('kayit-durumu');
  if (!el) return;
  const n = degisenAlanlar($('modal-icerik')).length;
  el.textContent = n ? `${n} alanda kaydedilmemiş değişiklik var` : '';
}

/**
 * Formdaki tüm değişiklikleri kaydeder (başlık, taraflar, kalemler). Yalnız
 * değişen alanlar gönderilir. Bir bölüm reddedilirse önceki bölümler kaydedilmiş
 * kalır, reddedilen ve sonrakiler formda "değişmiş" olarak durur.
 * @returns {Promise<'kaydedildi'|'degisiklik-yok'|'durdu'>}
 */
async function degisiklikleriKaydet() {
  const docId = currentDoc.id;
  const icerik = $('modal-icerik');
  const isler = [];

  const baslik = $('edit-header');
  const baslikAlanlari = degisenAlanlar(baslik);
  if (baslikAlanlari.length) {
    isler.push({
      kap: baslik, girdiler: baslikAlanlari,
      gonder: () => api(`/api/documents/${docId}`, { method: 'PATCH', body: alanDegerleri(baslikAlanlari) }),
    });
  }

  for (const blok of icerik.querySelectorAll('[data-taraf-blok]')) {
    const girdiler = degisenAlanlar(blok);
    if (!girdiler.length) continue;
    if (!tarafOnayi(blok.dataset.unvan, Number(blok.dataset.belgeSayisi))) return 'durdu';
    isler.push({
      kap: blok, girdiler,
      gonder: () => api(`/api/taraflar/${blok.dataset.tarafBlok}`, { method: 'PATCH', body: alanDegerleri(girdiler) }),
    });
  }

  for (const blok of icerik.querySelectorAll('[data-yeni-taraf]')) {
    if (!degisenAlanlar(blok).length) continue;
    const govde = alanDegerleri(alanlar(blok));
    if (!govde.unvan) {
      hatalariGoster(blok, ['unvan: boş olamaz']);
      toast('Unvan boş olamaz.', true);
      return 'durdu';
    }
    isler.push({
      kap: blok, girdiler: alanlar(blok),
      gonder: async () => {
        const taraf = await api(`/api/documents/${docId}/taraf`, { method: 'POST', body: { rol: blok.dataset.yeniTaraf, ...govde } });
        // Sonraki bölüm hata verirse yeniden kaydetmede ikinci kez eklenmesin
        delete blok.dataset.yeniTaraf;
        blok.dataset.tarafBlok = taraf.id;
        blok.dataset.unvan = taraf.unvan;
        blok.dataset.belgeSayisi = 1;
      },
    });
  }

  for (const tr of icerik.querySelectorAll('tr[data-item-id]')) {
    const girdiler = degisenAlanlar(tr);
    if (!girdiler.length) continue;
    isler.push({
      kap: tr, girdiler,
      gonder: async () => {
        if (tr.dataset.itemId) {
          await api(`/api/items/${tr.dataset.itemId}`, { method: 'PATCH', body: alanDegerleri(girdiler) });
        } else {
          const kalem = await api(`/api/documents/${docId}/items`, { method: 'POST', body: alanDegerleri(alanlar(tr)) });
          tr.dataset.itemId = kalem.id;
        }
      },
    });
  }

  if (!isler.length) return 'degisiklik-yok';

  let hata = null;
  let kaydedilen = 0;
  modalMesgul = true;
  icerik.inert = true;        // kayıt sürerken yazılan değer kaybolmasın
  for (const is of isler) {
    try {
      await is.gonder();
      temizIsaretle(is.girdiler);
      kaydedilen++;
    } catch (err) {
      hata = { err, kap: is.kap };
      break;
    }
  }
  icerik.inert = false;
  modalMesgul = false;
  kayitDurumunuGuncelle();
  if (kaydedilen) refreshArkaplan();
  if (hata) {
    hatalariGoster(hata.kap, hata.err.detaylar);
    toast(`${kaydedilen ? 'Bir kısmı kaydedildi, kalanı kaydedilemedi' : 'Kaydedilemedi'}: ${hata.err.message}`, true);
    return 'durdu';
  }
  return 'kaydedildi';
}

// Modal içi olay delegasyonu (düzenleme modu eylemleri)
$('modal-icerik').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || !currentDoc) return;
  const docId = currentDoc.id;
  const action = btn.dataset.action;

  try {
    if (action === 'duzenle') {
      duzenlemeModu(true);

    } else if (action === 'onceki-belge' || action === 'sonraki-belge') {
      await belgeyeGec(action === 'sonraki-belge' ? 1 : -1);

    } else if (action === 'pdf-goster') {
      localStorage.setItem(pdfAnahtari(), pdfAcikMi() ? '0' : '1');
      pdfPaneli();
      btn.textContent = pdfDugmesi(currentDoc);
      btn.setAttribute('aria-pressed', String(pdfAcikMi()));

    } else if (action === 'tumunu-kaydet') {
      const sonuc = await degisiklikleriKaydet();
      if (sonuc === 'degisiklik-yok') toast('Kaydedilecek değişiklik yok.');
      if (sonuc !== 'kaydedildi') return;
      toast('Değişiklikler kaydedildi.');
      await openDetail(docId);

    } else if (action === 'kalem-ekle') {
      const tbody = $('edit-items-table').querySelector('tbody');
      const siralar = [...tbody.querySelectorAll('[data-f="sira_no"]')].map((i) => parseInt(i.value, 10) || 0);
      tbody.insertAdjacentHTML('beforeend', kalemSatiri({ id: '', sira_no: Math.max(0, ...siralar) + 1 }));
      tbody.lastElementChild.querySelector('[data-f="aciklama"]').focus();

    } else if (action === 'kalem-sil') {
      const tr = btn.closest('tr[data-item-id]');
      if (tr.dataset.itemId) {
        if (!confirm('Bu kalem silinsin mi?')) return;
        await api(`/api/items/${tr.dataset.itemId}`, { method: 'DELETE' });
        currentDoc.items = currentDoc.items.filter((i) => String(i.id) !== tr.dataset.itemId);
        $('modal-icerik').querySelector('.kalem-sayisi').textContent = currentDoc.items.length;
        toast('Kalem silindi.');
        refreshArkaplan();
      }
      // Form yeniden çizilmez: diğer alanlardaki kaydedilmemiş değişiklikler kalır
      tr.remove();
      $('modal').focus({ preventScroll: true });
      kayitDurumunuGuncelle();

    } else if (action === 'revalidate' || action === 'kaydet-sonraki') {
      if (await degisiklikleriKaydet() === 'durdu') return;
      const sonuc = await api(`/api/documents/${docId}/revalidate`, { method: 'POST' });
      toast(sonuc.parse_durumu === 'BASARILI'
        ? 'Doğrulama başarılı: tutarlar tutuyor.'
        : `${etiket(sonuc.parse_durumu)}: ${notMetni(sonuc.notlar.join('; '))}`, sonuc.parse_durumu !== 'BASARILI');
      refreshArkaplan();
      // Tutarlar tutmuyorsa belgede kalınır; atlamak için "Sonraki" kullanılır
      if (action === 'kaydet-sonraki' && sonuc.parse_durumu === 'BASARILI' && await belgeyeGec(1)) return;
      await openDetail(docId);

    } else if (action === 'onayla') {
      if (editMode && await degisiklikleriKaydet() === 'durdu') return;
      await api(`/api/documents/${docId}`, { method: 'PATCH', body: { parse_durumu: 'BASARILI' } });
      toast('Belge onaylandı.');
      refreshArkaplan();
      if (aktifTab === 'gozden-gecir' && await belgeyeGec(1)) return;
      await openDetail(docId);

    } else if (action === 'iptal') {
      if (await degisiklikleriKaydet() === 'durdu') return;
      const iptal = !currentDoc.iptal;
      await api(`/api/documents/${docId}/iptal`, { method: 'PUT', body: { iptal } });
      toast(iptal ? 'Belge iptal edildi olarak işaretlendi; hesaplara girmeyecek.' : 'İptal işareti kaldırıldı.');
      refreshArkaplan();
      await openDetail(docId);

    } else if (action === 'belge-sil') {
      if (!confirm(`#${docId} numaralı belge ve tüm kalemleri kalıcı olarak silinecek. Panelden yüklediyseniz dosyası da kaldırılır ve 30 gün sonra tamamen silinir. Emin misiniz?`)) return;
      const { pdf_tasindi } = await api(`/api/documents/${docId}`, { method: 'DELETE' });
      toast(pdf_tasindi ? 'Belge ve dosyası silindi.' : 'Belge silindi.');
      closeModal();
      refreshArkaplan();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

// --- İlk yükleme ---------------------------------------------------------

muhasebeyiKur();
guncellemeyiIzle();
adresiUygula();
refreshGozdenBadge();
if (adrestekiBelge()) openDetail(adrestekiBelge());     // yeni sekmede açılan belge bağlantısı
