'use strict';

// KDV özeti, cari hesap, irsaliye takibi ekranları ve ürün birleştirme.
// app.js'ten önce yüklenir; ortak yardımcılar ($, api, sutun…) oradadır ve
// yalnız işlevler çalışırken kullanılır. Olaylar muhasebeyiKur() ile bağlanır.

const AYLAR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const bugunMetni = () => new Date().toLocaleDateString('sv-SE');

/** Tutarın para birimi: TL dışındaysa ISO kodu. */
const paraBirimi = (x) => (x && x.para_birimi && x.para_birimi !== 'TRY' ? x.para_birimi : 'TL');
/** Tutar; dövizse kodu yanında yazılır, TL listede tekrarlanmaz. */
function tutarMetni(n, x) {
  if (n == null) return '-';
  const birim = paraBirimi(x);
  return fmtPara(n) + (birim === 'TL' ? '' : ` <small class="doviz">${esc(birim)}</small>`);
}

/** Listeyi yükler; yüklenme, hata ve yarışan istek durumlarını ortak yürütür. */
async function listeYukle(ad, adres, ciz) {
  const guncel = yeniIstek(ad);
  const el = $(SONUC_ALANI[ad]);
  yukleniyor(el);
  try {
    const json = await api(adres);
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    ciz(el, json);
  } catch (err) {
    if (!guncel()) return;
    el.classList.remove('yenileniyor');
    el.innerHTML = `<p class="error">Yüklenemedi: ${esc(err.message)}</p>`;
  }
}

// --- Firma ve cari ayarları ------------------------------------------------

/** Ayar formu; firma girilmeden açılan ekranlarda kendiliğinden görünür. */
async function ayarFormu(kap, sonra) {
  let a;
  try { a = await api('/api/ayarlar'); } catch (err) { toast(err.message, true); return; }
  const ilk = !a.firma_vkn.length;
  const secenekler = a.oneriler.filter((o) => !a.firma_vkn.includes(o.vkn)).slice(0, 4);
  kap.innerHTML = `
    <form class="ayar-formu">
      <h2>${ilk ? 'Önce firmanızı tanıtın' : 'Firma ve cari ayarları'}</h2>
      <p class="info">Bir faturanın alış mı satış mı olduğu, alıcı ya da satıcının sizin firmanız olmasından anlaşılır.</p>
      ${secenekler.length ? `<div class="oneriler"><span>Belgelerinizde en çok geçenler:</span>${secenekler.map((o) => `<button type="button" class="btn-cizgi" data-vkn="${esc(o.vkn)}">${esc(o.unvan)} (${esc(o.belge_sayisi)} belge)</button>`).join('')}</div>` : ''}
      <div class="form-satiri">
        <label class="filtre"><span>Firmanızın VKN’si (birden çoksa virgülle)</span>
          <input type="text" data-f="firma_vkn" value="${esc(a.firma_vkn.join(', '))}" autocomplete="off" spellcheck="false" inputmode="numeric" size="32" /></label>
        <label class="filtre"><span>Varsayılan vade (gün)</span>
          <input type="number" data-f="varsayilan_vade" value="${esc(a.varsayilan_vade)}" min="0" max="365" autocomplete="off" /></label>
        <label class="filtre"><span>Cari başlangıç tarihi (isteğe bağlı)</span>
          <input type="date" data-f="cari_baslangic" value="${esc(a.cari_baslangic || '')}" autocomplete="off" /></label>
        <button type="submit">Kaydet</button>
        ${ilk ? '' : '<button type="button" class="btn-gri" data-kapat>Kapat</button>'}
      </div>
      <p class="info">Başlangıç tarihi girilirse daha eski faturalar borç/alacak hesabına katılmaz. O günkü bakiyeyi firmanın dökümünde “Devreden borç/alacak” olarak ekleyin.</p>
    </form>`;
  const form = kap.querySelector('form');
  kap.querySelectorAll('[data-vkn]').forEach((b) => b.addEventListener('click', () => {
    form.querySelector('[data-f="firma_vkn"]').value = b.dataset.vkn;
  }));
  const kapat = kap.querySelector('[data-kapat]');
  if (kapat) kapat.addEventListener('click', () => { kap.innerHTML = ''; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/ayarlar', { method: 'PUT', body: alanDegerleri(alanlar(form)) });
      kap.innerHTML = '';
      toast('Ayarlar kaydedildi.');
      sonra();
    } catch (err) {
      hatalariGoster(form, err.detaylar);
      toast(err.message, true);
    }
  });
}

/** Hesaba girmeyen belgeler sessizce atlanmaz, nedenleriyle listelenir. */
function sayilmayanKutusu(sayi, liste) {
  if (!sayi) return '';
  return `<details class="sayilmayan"><summary>${sayi.toLocaleString('tr-TR')} belge hesaba katılmadı</summary>
    <ul>${liste.map((s) => `<li data-id="${esc(s.id)}">${belgeLinki(s.id, s.belge_no)} · ${fmtTarih(s.tarih)} · ${hucre(s.satici)}: <b>${esc(s.neden)}</b></li>`).join('')}</ul>
    ${sayi > liste.length ? `<p class="info">İlk ${liste.length} belge gösteriliyor.</p>` : ''}</details>`;
}
function listeBelgeleriniBagla(el) {
  el.querySelectorAll('li[data-id], tr[data-id]').forEach((x) => satiriBagla(x, Number(x.dataset.id)));
}

// --- KDV özeti --------------------------------------------------------------

const KDV_TURU = { satis: 'Satış', alis_iade: 'Alıştan iade (sizin kestiğiniz)', alis: 'Alış', satis_iade: 'Satıştan iade (size kesilen)' };

function farkMetni(n) {
  if (!n) return '0,00';
  return n > 0 ? `<span class="fiyat-artti">${fmtPara(n)} ödenecek</span>` : `<span class="fiyat-dustu">${fmtPara(-n)} devreden</span>`;
}

function loadKdv() {
  const p = listeDurumu('kdv', 0);
  return listeYukle('kdv', '/api/kdv?' + new URLSearchParams(p), (el, k) => {
    if (k.firma_gerekli) { el.innerHTML = ''; ayarFormu($('kdv-ayar'), loadKdv); return; }
    if (!k.aylar.length) { el.innerHTML = `<p class="empty">Bu dönemde hesaba girecek fatura yok.</p>${sayilmayanKutusu(k.sayilmayan_sayisi, k.sayilmayan)}`; listeBelgeleriniBagla(el); return; }
    const hucreler = (a) => `
      <td class="num">${fmtPara(a.satis.matrah)}</td><td class="num">${fmtPara(a.hesaplanan)}</td>
      <td class="num">${fmtPara(a.alis.matrah)}</td><td class="num">${fmtPara(a.indirilecek)}</td>
      <td class="num">${farkMetni(a.fark)}</td><td class="num">${a.sorumlu ? fmtPara(a.sorumlu) : '-'}</td>`;
    el.innerHTML = `
      ${listeUstu('kdv', '/api/kdv', 'Fatura tarihine göre, TL. Ayrıntı için aya tıklayın.')}
      ${sayilmayanKutusu(k.sayilmayan_sayisi, k.sayilmayan)}
      <table>
        <thead><tr>
          <th>Dönem</th><th class="num">Satış Matrahı</th>
          <th class="num" title="Satış KDV’si (alıcının ödeyeceği tevkifat düşülmüş) + alıştan iade KDV’si">Hesaplanan KDV</th>
          <th class="num">Alış Matrahı</th><th class="num" title="Alış KDV’si + satıştan iade KDV’si">İndirilecek KDV</th>
          <th class="num" title="Hesaplanan − indirilecek. Önceki aydan devreden KDV dahil değildir.">Fark</th>
          <th class="num" title="Alış faturalarında tevkif ettiğiniz, 2 No’lu beyannameyle ödenen KDV">2 No’lu KDV</th>
        </tr></thead>
        <tbody>${k.aylar.map((a) => `<tr data-ay="${esc(a.ay)}"><td><button type="button" class="satir-dugme">${AYLAR[Number(a.ay.slice(5)) - 1]} ${esc(a.ay.slice(0, 4))}</button></td>${hucreler(a)}</tr>`).join('')}</tbody>
        ${k.aylar.length > 1 ? `<tfoot><tr><th>Toplam</th>${hucreler(k.toplam)}</tr></tfoot>` : ''}
      </table>
      <h2 class="ara-baslik">Orana göre</h2>
      <table class="dar-tablo">
        <thead><tr><th>Tür</th><th class="num">KDV %</th><th class="num">Matrah</th><th class="num">KDV</th></tr></thead>
        <tbody>${Object.keys(KDV_TURU).filter((t) => k.toplam[t].adet).map((t) => `
          ${k.oranlar.filter((o) => o.tur === t).map((o) => `<tr class="no-click"><td>${esc(KDV_TURU[t])}</td><td class="num">${o.oran == null
    ? '<span title="Kalem toplamı belge toplamını karşılamıyor ya da fark ÖTV/istisnadan geliyor">belirsiz</span>' : '%' + esc(String(o.oran).replace('.', ','))}</td><td class="num">${fmtPara(o.matrah)}</td><td class="num">${fmtPara(o.kdv)}</td></tr>`).join('')}
          <tr class="no-click ara-toplam"><td>${esc(KDV_TURU[t])} toplamı (${k.toplam[t].adet.toLocaleString('tr-TR')} fatura)</td><td></td><td class="num">${fmtPara(k.toplam[t].matrah)}</td><td class="num">${fmtPara(k.toplam[t].kdv)}</td></tr>
          ${k.toplam[t].tevkifat ? `<tr class="no-click"><td>${esc(KDV_TURU[t])}: tevkif edilen KDV</td><td></td><td></td><td class="num">${fmtPara(k.toplam[t].tevkifat)}</td></tr>` : ''}`).join('')}
        </tbody>
      </table>`;
    el.querySelectorAll('tr[data-ay]').forEach((tr) => tr.addEventListener('click', () => {
      const [yil, ay] = tr.dataset.ay.split('-');
      $('kdv-yil').value = yil;
      $('kdv-ay').value = String(Number(ay));
      loadKdv();
    }));
    listeBelgeleriniBagla(el);
  });
}

// --- Cari hesap -------------------------------------------------------------

const HAREKET = {
  ALIS: 'Alış faturası', SATIS: 'Satış faturası', ALIS_IADE: 'Alıştan iade', SATIS_IADE: 'Satıştan iade',
  ODEME: 'Ödeme', TAHSILAT: 'Tahsilat', DEVIR_BORC: 'Devreden borç', DEVIR_ALACAK: 'Devreden alacak',
};
function bakiyeMetni(n) {
  if (!n) return '0,00';
  return n > 0 ? `${fmtPara(n)} <small>borcumuz</small>` : `${fmtPara(-n)} <small>alacağımız</small>`;
}
const gecikmeMetni = (n) => (n ? `<span class="fiyat-artti">${fmtPara(n)}</span>` : '-');

function loadCari(page = 0) {
  const p = listeDurumu('cari', page);
  const dokum = Boolean(p.firma);
  $('cari-liste-suzgec').classList.toggle('hidden', dokum);
  $('cari-dokum-suzgec').classList.toggle('hidden', !dokum);
  $('cari-pagination').innerHTML = '';
  if (dokum) return cariDokumu(Number(p.firma), p);
  return listeYukle('cari', '/api/cari?' + new URLSearchParams({ ...p, limit: PAGE_SIZE, offset: page * PAGE_SIZE }), (el, c) => {
    if (c.firma_gerekli) { el.innerHTML = ''; ayarFormu($('cari-ayar'), () => loadCari(0)); return; }
    const t = c.toplam;
    const kutu = (baslik, n, geciken) => `<div><dt>${baslik}</dt><dd>${fmtPara(n)} TL</dd>${geciken ? `<p>Vadesi geçen: <b>${fmtPara(geciken)} TL</b></p>` : ''}</div>`;
    el.innerHTML = `
      <dl class="toplam-kutulari">${kutu('Toplam borcumuz', t.borc, t.geciken_borc)}${kutu('Toplam alacağımız', t.alacak, t.geciken_alacak)}</dl>
      ${listeUstu('cari', '/api/cari', `${c.total.toLocaleString('tr-TR')} firma.${c.cari_baslangic ? ` ${esc(tarihMetni(c.cari_baslangic))} tarihinden itibaren.` : ''} Ödeme eklemek ve dökümü görmek için firmaya tıklayın.`)}
      ${sayilmayanKutusu(c.sayilmayan_sayisi, c.sayilmayan)}
      ${c.data.length ? `<table>
        <thead><tr>${sutun('cari', 'unvan', 'Firma')}${sutun('cari', 'bakiye', 'Bakiye', { num: true })}${sutun('cari', 'geciken', 'Vadesi Geçen', { num: true })}
          ${sutun('cari', 'vade', 'En Eski Açık Vade')}${sutun('cari', 'son', 'Son Hareket', { azalan: true })}</tr></thead>
        <tbody>${c.data.map((s) => `
          <tr data-firma="${s.id}">
            <td><button type="button" class="satir-dugme">${esc(s.unvan)}</button>${s.sayilmayan ? ` <small class="uyari-not" title="Bu firmanın hesaba katılmayan belgesi var">${esc(s.sayilmayan)} belge eksik</small>` : ''}</td>
            <td class="num">${bakiyeMetni(s.bakiye)}</td><td class="num">${gecikmeMetni(s.geciken)}</td>
            <td class="tarih">${fmtTarih(s.en_eski_vade)}</td><td class="tarih">${fmtTarih(s.son_hareket)}</td>
          </tr>`).join('')}</tbody>
      </table>` : '<p class="empty">Gösterilecek firma yok.</p>'}`;
    el.querySelectorAll('tr[data-firma]').forEach((tr) => tr.addEventListener('click', () => {
      $('cari-firma').value = tr.dataset.firma;
      loadCari(0);
      window.scrollTo(0, 0);
    }));
    listeBelgeleriniBagla(el);
    renderPagination($('cari-pagination'), c.total, page, loadCari);
  });
}

function cariDokumu(id, p) {
  return listeYukle('cari', `/api/cari/${id}?` + new URLSearchParams(p), (el, d) => {
    const g = d.guncel;
    const t = d.toplam;
    const ozet = [
      t.alis || t.alis_kdv ? `net alış ${fmtPara(t.alis)} + KDV ${fmtPara(t.alis_kdv)} TL` : '',
      t.satis || t.satis_kdv ? `net satış ${fmtPara(t.satis)} + KDV ${fmtPara(t.satis_kdv)} TL` : '',
    ].filter(Boolean).join('; ');
    el.innerHTML = `
      <h2 class="firma-baslik">${esc(d.taraf.unvan)} ${d.taraf.vkn_tckn ? `<small>${esc(d.taraf.vkn_tckn)}</small>` : ''}</h2>
      <dl class="toplam-kutulari">
        <div><dt>Güncel bakiye</dt><dd>${bakiyeMetni(g.bakiye)}</dd></div>
        <div><dt>Vadesi geçen</dt><dd>${g.geciken ? gecikmeMetni(g.geciken) : 'Yok'}</dd>${g.en_eski_vade ? `<p>En eski açık vade: ${fmtTarih(g.en_eski_vade)}</p>` : ''}</div>
        <div><dt><label for="cari-vade-gunu">Bu firmanın vadesi (gün)</label></dt><dd><input type="number" id="cari-vade-gunu" min="0" max="365" value="${d.taraf.vade_gunu ?? ''}" placeholder="${esc(d.varsayilan_vade)}" autocomplete="off" /></dd><p>Faturada vade yazıyorsa o geçerlidir.</p></div>
      </dl>
      <form class="filters" id="odeme-formu">
        <label class="filtre"><span>İşlem</span><select data-f="yon">
          <option value="ODEME">Ödeme yaptım</option><option value="TAHSILAT">Tahsilat aldım</option>
          <option value="DEVIR_BORC">Devreden borcum</option><option value="DEVIR_ALACAK">Devreden alacağım</option></select></label>
        <label class="filtre"><span>Tarih</span><input type="date" data-f="tarih" value="${bugunMetni()}" autocomplete="off" /></label>
        <label class="filtre"><span>Tutar (TL)</span><input type="text" data-f="tutar" inputmode="decimal" autocomplete="off" placeholder="Örn. 1.250,50…" /></label>
        <label class="filtre"><span>Açıklama</span><input type="text" data-f="aciklama" autocomplete="off" size="30" placeholder="Örn. havale…" /></label>
        <button type="submit">Ekle</button>
      </form>
      ${listeUstu('cari', `/api/cari/${id}`, `${d.hareketler.length.toLocaleString('tr-TR')} hareket${ozet ? `; ${ozet}` : ''}.`)}
      ${sayilmayanKutusu(d.sayilmayan.length, d.sayilmayan)}
      <table>
        <thead><tr><th>Tarih</th><th>İşlem</th><th>Belge No / Açıklama</th><th>Vade</th>
          <th class="num" title="Ödemeniz, satış faturanız ya da iadeniz">Borç</th><th class="num" title="Firmanın size kestiği fatura ya da sizin tahsilatınız">Alacak</th><th class="num">Bakiye</th><th><span class="gizli-metin">İşlem</span></th></tr></thead>
        <tbody>
          ${p.baslangic ? `<tr class="no-click ara-toplam"><td class="tarih">${fmtTarih(p.baslangic)}</td><td colspan="5">Önceki dönemden devir</td><td class="num">${bakiyeMetni(d.devir)}</td><td></td></tr>` : ''}
          ${d.hareketler.map((h) => `<tr ${h.belge_id ? `data-id="${h.belge_id}"` : 'class="no-click"'}>
            <td class="tarih">${fmtTarih(h.tarih)}</td><td>${esc(HAREKET[h.tur] || h.tur)}</td>
            <td>${h.belge_id ? belgeLinki(h.belge_id, h.belge_no) : hucre(h.aciklama)}</td>
            <td class="tarih">${h.belge_id ? fmtTarih(h.vade) : '-'}</td>
            <td class="num">${h.borc == null ? '' : fmtPara(h.borc)}</td><td class="num">${h.alacak == null ? '' : fmtPara(h.alacak)}</td>
            <td class="num">${bakiyeMetni(h.bakiye)}</td>
            <td class="row-actions">${h.odeme_id ? `<button type="button" class="btn-kirmizi" data-odeme="${h.odeme_id}" aria-label="${esc(`${tarihMetni(h.tarih)} ${HAREKET[h.tur]} kaydını sil`)}">Sil</button>` : ''}</td>
          </tr>`).join('') || '<tr class="no-click"><td colspan="8" class="empty">Bu aralıkta hareket yok.</td></tr>'}
        </tbody>
        <tfoot><tr><th colspan="4">Dönem toplamı</th><td class="num">${fmtPara(t.borc)}</td><td class="num">${fmtPara(t.alacak)}</td><td class="num">${bakiyeMetni(d.bakiye)}</td><td></td></tr></tfoot>
      </table>`;
    listeBelgeleriniBagla(el);

    const form = el.querySelector('#odeme-formu');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const dugme = form.querySelector('button');
      dugme.disabled = true;          // çift tıklama iki kayıt açmasın
      try {
        await api(`/api/cari/${id}/odemeler`, { method: 'POST', body: alanDegerleri(alanlar(form)) });
        toast('Kayıt eklendi.');
        loadCari(0);
      } catch (err) {
        dugme.disabled = false;
        hatalariGoster(form, err.detaylar);
        toast(err.message, true);
      }
    });
    el.querySelector('#cari-vade-gunu').addEventListener('change', async (e) => {
      try {
        await api(`/api/cari/${id}/vade`, { method: 'PUT', body: { vade_gunu: e.target.value.trim() || null } });
        toast('Vade güncellendi.');
        loadCari(0);
      } catch (err) { toast(err.message, true); }
    });
    el.querySelectorAll('[data-odeme]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Bu kayıt silinsin mi? Geri alınamaz.')) return;
      try {
        await api(`/api/cari/odemeler/${b.dataset.odeme}`, { method: 'DELETE' });
        toast('Kayıt silindi.');
        loadCari(0);
      } catch (err) { toast(err.message, true); }
    }));
  });
}

// --- İrsaliye takibi ----------------------------------------------------------

const IRSALIYE_DURUMU = { BEKLIYOR: 'Faturası yok', OLASI: 'Olası eşleşme', FATURALI: 'Faturalandı', TAKIP_DISI: 'Takip dışı' };
const IRSALIYE_ROZETI = { BEKLIYOR: 'HATALI', OLASI: 'SUPHELI', FATURALI: 'BASARILI', TAKIP_DISI: 'TANINMAYAN' };

function loadIrsaliyeler(page = 0) {
  const p = listeDurumu('irsaliyeler', page);
  return listeYukle('irsaliyeler', '/api/irsaliyeler?' + new URLSearchParams({ ...p, limit: PAGE_SIZE, offset: page * PAGE_SIZE }), (el, j) => {
    if (!j.data.length && j.total) { loadIrsaliyeler(Math.ceil(j.total / PAGE_SIZE) - 1); return; }
    renderPagination($('irsaliye-pagination'), j.total, page, loadIrsaliyeler);
    const s = j.sayilar;
    const ozet = `${s.toplam.toLocaleString('tr-TR')} irsaliyeden ${s.bekleyen.toLocaleString('tr-TR')} tanesinin faturası görünmüyor${s.geciken ? `; ${s.geciken.toLocaleString('tr-TR')} tanesi 7 günü geçmiş` : ''}.`;
    if (!j.data.length) { el.innerHTML = `<p class="empty">${s.toplam ? (p.durum || p.q || p.taraf ? 'Bu süzgece uyan irsaliye yok.' : 'Faturası eksik irsaliye yok.') : 'Arşivde irsaliye yok.'}</p>`; return; }
    const islem = (i) => {
      if (i.durum === 'OLASI') return `<button type="button" data-is="bagla" data-no="${esc(i.fatura_no || '')}">${esc(i.fatura_no || '')} ile Eşleştir</button><button type="button" class="btn-gri" data-is="no">Başka Fatura</button>`;
      if (i.durum === 'BEKLIYOR') return '<button type="button" data-is="no">Fatura No Gir</button><button type="button" class="btn-gri" data-is="bagla" data-no="-" title="Numune, konsinye, iade gibi faturası beklenmeyen irsaliyeler için">Takip Etme</button>';
      return i.kaynak === 'elle' ? '<button type="button" class="btn-gri" data-is="bagla" data-no="">Geri Al</button>' : '';
    };
    el.innerHTML = `
      ${listeUstu('irsaliyeler', '/api/irsaliyeler', ozet)}
      <table>
        <thead><tr>${sutun('irsaliyeler', 'belge_no', 'İrsaliye No')}${sutun('irsaliyeler', 'tarih', 'Tarih', { azalan: true })}${sutun('irsaliyeler', 'satici', 'Satıcı')}${sutun('irsaliyeler', 'alici', 'Alıcı')}
          ${sutun('irsaliyeler', 'gun', 'Geçen Gün', { num: true })}<th>Durum</th><th>Fatura</th><th>İşlem</th></tr></thead>
        <tbody>${j.data.map((i) => `
          <tr data-id="${i.id}">
            <td>${belgeLinki(i.id, i.belge_no)}</td><td class="tarih">${fmtTarih(i.tarih)}</td><td>${hucre(i.satici)}</td><td>${hucre(i.alici)}</td>
            <td class="num">${i.gecen_gun == null ? '-' : i.gecikti ? `<span class="fiyat-artti" title="Fatura, teslimden sonra en geç 7 gün içinde düzenlenmeliydi">${esc(i.gecen_gun)}</span>` : esc(i.gecen_gun)}</td>
            <td><span class="badge badge-${IRSALIYE_ROZETI[i.durum]}">${IRSALIYE_DURUMU[i.durum]}</span></td>
            <td>${i.fatura_id ? belgeLinki(i.fatura_id, i.fatura_no) : hucre(i.fatura_no)}${i.fatura_no && !i.fatura_id ? ' <small>arşivde yok</small>' : ''}</td>
            <td class="row-actions">${islem(i)}</td>
          </tr>`).join('')}</tbody>
      </table>`;
    el.querySelectorAll('tr[data-id]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        const a = e.target.closest('a');
        if (a && (e.ctrlKey || e.metaKey || e.shiftKey)) return;
        if (a) e.preventDefault();
        if (!e.target.closest('.row-actions')) openDetail(Number(a ? a.dataset.belgeId : tr.dataset.id));
      });
      const kaydet = async (no) => {
        try {
          await api(`/api/irsaliyeler/${tr.dataset.id}/fatura`, { method: 'PUT', body: { fatura_no: no || null } });
          toast(no === '-' ? 'İrsaliye takipten çıkarıldı.' : no ? 'Fatura bağlandı.' : 'Geri alındı.');
          loadIrsaliyeler(page);
        } catch (err) { toast(err.message, true); }
      };
      tr.querySelectorAll('[data-is]').forEach((b) => b.addEventListener('click', () => {
        if (b.dataset.is === 'bagla') { kaydet(b.dataset.no); return; }
        const hucreEl = b.parentElement;
        hucreEl.innerHTML = '<form class="satir-formu"><input type="text" aria-label="Fatura no" autocomplete="off" spellcheck="false" placeholder="Örn. ABC2026…" /><button type="submit">Kaydet</button></form>';
        const inp = hucreEl.querySelector('input');
        inp.focus();
        hucreEl.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (inp.value.trim()) kaydet(inp.value.trim()); });
      }));
    });
  });
}

// --- Ürün birleştirme (Fiyat Takibi) -------------------------------------------

const seciliUrunler = new Map();      // anahtar → fiyat özeti; sayfa ve arama değişince korunur

function urunSecimi(ozet, secili) {
  if (secili) seciliUrunler.set(ozet.anahtar, ozet); else seciliUrunler.delete(ozet.anahtar);
  birlestirmeCubugu();
}

function birlestirmeCubugu() {
  const el = $('urun-birlestir');
  const n = seciliUrunler.size;
  if (!n) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="secim-cubugu"><span>${n} ürün seçildi${n < 2 ? '. Birleştirmek için aynı ürünün başka adını da seçin.' : ''}</span>
    <button type="button" id="secim-birlestir" ${n < 2 ? 'disabled' : ''}>Aynı Ürün Olarak Birleştir</button><button type="button" class="btn-gri" id="secim-temizle">Seçimi Kaldır</button></div>`;
  el.querySelector('#secim-birlestir').addEventListener('click', birlestirmeFormu);
  el.querySelector('#secim-temizle').addEventListener('click', secimiTemizle);
}
function secimiTemizle() {
  seciliUrunler.clear();
  birlestirmeCubugu();
  document.querySelectorAll('#fiyat-sonuc [data-sec]').forEach((c) => { c.checked = false; });
}

function birlestirmeFormu() {
  const el = $('urun-birlestir');
  const urunler = [...seciliUrunler.values()];
  const mevcut = urunler.find((u) => u.urun_id) || urunler[0];
  const uyeler = urunler.flatMap((u) => u.uyeler.map((x) => ({ ...x, urunBirimi: u.birim })));
  const ayni = (a, b) => String(a || '').toLocaleLowerCase('tr-TR').trim() === String(b || '').toLocaleLowerCase('tr-TR').trim();
  el.innerHTML = `<form class="ayar-formu">
    <h2>Ürünleri birleştir</h2>
    <div class="form-satiri">
      <label class="filtre"><span>Ürün adı</span><input type="text" data-f="ad" value="${esc(mevcut.aciklama)}" size="50" autocomplete="off" /></label>
      <label class="filtre"><span>Karşılaştırma birimi</span><input type="text" data-f="birim" value="${esc(mevcut.birim || '')}" size="10" autocomplete="off" /></label>
    </div>
    <p class="info">Her satır için faturadaki 1 birimin kaç karşılaştırma birimi ettiğini yazın. Örneğin 1 koli 12 adetse 12.</p>
    <ul class="uye-listesi">${uyeler.map((u, n) => `<li><label>1 ${esc(u.birim || 'birim')} <b>${esc(u.aciklama)}</b> = <input type="text" inputmode="decimal" data-uye="${n}" autocomplete="off" size="6"
      value="${ayni(u.urunBirimi, mevcut.birim) ? esc(String(u.katsayi).replace('.', ',')) : ''}" /> <span class="hedef-birim"></span></label></li>`).join('')}</ul>
    <div class="form-satiri"><button type="submit">Birleştir</button><button type="button" class="btn-gri" data-vazgec>Vazgeç</button></div>
  </form>`;
  const form = el.querySelector('form');
  const birim = form.querySelector('[data-f="birim"]');
  const birimiYaz = () => form.querySelectorAll('.hedef-birim').forEach((s) => { s.textContent = birim.value.trim() || 'birim'; });
  birimiYaz();
  birim.addEventListener('input', birimiYaz);
  (form.querySelector('[data-uye][value=""]') || form.querySelector('[data-f="ad"]')).focus();
  form.querySelector('[data-vazgec]').addEventListener('click', birlestirmeCubugu);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bos = [...form.querySelectorAll('[data-uye]')].find((i) => !i.value.trim());
    if (bos) { toast('Birimi farklı olan ürün için karşılığını yazın.', true); bos.focus(); return; }
    try {
      await api('/api/urunler', {
        method: 'POST',
        body: { ...alanDegerleri(alanlar(form)), uyeler: uyeler.map((u, n) => ({ anahtar: u.anahtar, katsayi: form.querySelector(`[data-uye="${n}"]`).value.trim() })) },
      });
      toast('Ürünler birleştirildi.');
      secimiTemizle();
      loadFiyatlar(0);
    } catch (err) {
      hatalariGoster(form, err.detaylar);
      toast(err.message, true);
    }
  });
}

async function urunuAyir(ozet) {
  if (!confirm(`“${ozet.aciklama}” yeniden ayrı ürünlere bölünsün mü? Faturalar değişmez.`)) return;
  try {
    await api(`/api/urunler/${ozet.urun_id}`, { method: 'DELETE' });
    toast('Birleştirme geri alındı.');
    secimiTemizle();
    loadFiyatlar(0);
  } catch (err) { toast(err.message, true); }
}

// --- Olaylar -------------------------------------------------------------------

function muhasebeyiKur() {
  const yil = new Date().getFullYear();
  $('kdv-yil').insertAdjacentHTML('beforeend', Array.from({ length: 8 }, (_, i) => `<option value="${yil - i}">${yil - i}</option>`).join(''));
  $('kdv-ay').insertAdjacentHTML('beforeend', AYLAR.map((a, i) => `<option value="${i + 1}">${a}</option>`).join(''));
  $('kdv-yil').addEventListener('change', () => { if (!$('kdv-yil').value) $('kdv-ay').value = ''; loadKdv(); });
  $('kdv-ay').addEventListener('change', () => { if ($('kdv-ay').value && !$('kdv-yil').value) $('kdv-yil').value = String(yil); loadKdv(); });
  $('btn-kdv-ayar').addEventListener('click', () => ayarFormu($('kdv-ayar'), loadKdv));

  $('btn-cari-ayar').addEventListener('click', () => ayarFormu($('cari-ayar'), () => loadCari(0)));
  $('btn-cari-ara').addEventListener('click', () => loadCari(0));
  $('cari-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadCari(0); });
  $('cari-durum').addEventListener('change', () => loadCari(0));
  $('btn-cari-geri').addEventListener('click', () => {
    for (const id of ['cari-firma', 'cari-bas', 'cari-bit']) $(id).value = '';
    loadCari(0);
  });
  for (const id of ['cari-bas', 'cari-bit']) $(id).addEventListener('change', () => { if (!$(id).value || $(id).value >= '1990') loadCari(0); });

  $('btn-irsaliye-ara').addEventListener('click', () => loadIrsaliyeler(0));
  $('irsaliye-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadIrsaliyeler(0); });
  for (const id of ['irsaliye-durum', 'irsaliye-taraf']) $(id).addEventListener('change', () => loadIrsaliyeler(0));
}
