'use strict';

// "Yeni sürüm var" şeridi ve Güncelle düğmesi. app.js'ten önce yüklenir.

const ASAMA_METNI = {
  indiriliyor: 'Yeni sürüm indiriliyor…',
  deneniyor: 'Yeni sürüm arşivinizin bir kopyasıyla deneniyor…',
  'yeniden-basliyor': 'Program yeniden başlatılıyor, bu sayfa kendiliğinden yenilenecek…',
};

async function guncellemeyiIzle() {
  let g;
  try { g = await api('/api/guncelleme'); } catch { setTimeout(guncellemeyiIzle, 30 * 60_000); return; }
  $('surum').textContent = `Sürüm ${g.kurulu}`;
  if (g.asama !== 'bosta') { guncellemeyiBekle(g.kurulu); return; }

  // Güncellemeden sonraki ilk açılışta sonuç bir kez söylenir.
  const son = g.son && g.son.tarih !== localStorage.getItem('guncellemeSonucu') ? g.son : null;
  if (son) {
    localStorage.setItem('guncellemeSonucu', son.tarih);
    if (son.sonuc === 'kuruldu') toast(`Program ${son.surum} sürümüne güncellendi.`);
  }
  const hata = g.hata || (son && son.sonuc !== 'kuruldu' ? `${son.surum} kurulamadı. ${son.mesaj}` : '');
  if (hata) guncellemeHatasi(hata, g);
  else yeniSurumSeridi(g);
  setTimeout(guncellemeyiIzle, 30 * 60_000);     // gün boyu açık kalan sekme de haberdar olsun
}

function yeniSurumSeridi(g) {
  const el = $('guncelleme');
  if (!g.yeni || sessionStorage.getItem('guncellemeSonra') === g.yeni.surum) { el.innerHTML = ''; return; }
  const sayfa = g.yeni.sayfa ? `<a href="${esc(g.yeni.sayfa)}" target="_blank" rel="noopener">${g.engel ? 'İndirme sayfası' : 'Neler değişti?'}</a>` : '';
  el.innerHTML = `<div><b>Yeni sürüm var: ${esc(g.yeni.surum)}</b> ${sayfa}
    ${g.engel ? `<span>${esc(g.engel)}</span>` : '<button type="button" data-guncelle>Güncelle</button>'}
    <button type="button" class="btn-sade" data-sonra>Sonra</button></div>`;
  const dugme = el.querySelector('[data-guncelle]');
  if (dugme) dugme.addEventListener('click', () => guncellemeyiBaslat(g));
  el.querySelector('[data-sonra]').addEventListener('click', () => {
    sessionStorage.setItem('guncellemeSonra', g.yeni.surum);
    el.innerHTML = '';
  });
}

function guncellemeHatasi(mesaj, g) {
  const el = $('guncelleme');
  el.innerHTML = `<div class="hata"><b>Güncelleme yapılamadı.</b> <span>${esc(mesaj)}</span> <button type="button" class="btn-sade">Tamam</button></div>`;
  el.querySelector('button').addEventListener('click', () => yeniSurumSeridi(g));
}

async function guncellemeyiBaslat(g) {
  if (yukleDevam) { toast('Önce PDF yüklemesinin bitmesini bekleyin.', true); return; }
  if ((modalKirliMi() || tarafKirliMi()) && !confirm(KAYDEDILMEMIS)) return;
  try {
    await api('/api/guncelleme', { method: 'POST' });
    guncellemeyiBekle(g.kurulu);
  } catch (err) { toast(err.message, true); }
}

/** Gidişi gösterir; program yeniden açılınca sayfayı yeniler. */
async function guncellemeyiBekle(onceki) {
  const el = $('guncelleme');
  let kapandi = false;
  for (const bitis = Date.now() + 20 * 60_000; Date.now() < bitis;) {
    let g = null;
    try { g = await api('/api/guncelleme'); } catch { kapandi = true; }
    if (g && (kapandi || g.kurulu !== onceki) && g.asama === 'bosta') {
      // Kaydedilmemiş değişiklik için zaten soruldu; ikinci uyarı çıkmasın.
      alanlar(document).forEach((i) => temizIsaretle([i]));
      location.reload();
      return;
    }
    if (g && g.asama === 'bosta') { guncellemeHatasi(g.hata || 'Bilinmeyen hata.', g); return; }
    const asama = g ? g.asama : 'yeniden-basliyor';
    el.innerHTML = `<div><b>${ASAMA_METNI[asama]}</b> <progress ${g && g.yuzde != null ? `max="100" value="${Number(g.yuzde)}"` : ''}></progress></div>`;
    await new Promise((r) => setTimeout(r, 700));
  }
  guncellemeHatasi('Program yanıt vermiyor. BASLAT.bat ile yeniden açın.', {});
}
