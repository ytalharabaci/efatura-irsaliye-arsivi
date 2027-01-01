'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hesaplaTutarlar, kalemGuncelle, paylastir } = require('../src/ingest/tutarHesap');

const toplam = (items, alan) => Math.round(items.reduce((t, i) => t + i[alan], 0) * 100) / 100;

test('belge geneli iskonto kalemlere kuruşu kuruşuna paylaştırılır, KDV netten hesaplanır', () => {
  const r = hesaplaTutarlar({
    header: { mal_hizmet_toplam_tutari: 1000, toplam_iskonto: 100, hesaplanan_kdv_toplam: 153, vergiler_dahil_toplam_tutar: 1053 },
    items: [
      { miktar: 7, birim_fiyat: 100, mal_hizmet_tutari: 700, kdv_orani: 20, kdv_tutari: null },
      { miktar: 3, birim_fiyat: 100, mal_hizmet_tutari: 300, kdv_orani: 10, kdv_tutari: null },
    ],
  });
  assert.equal(r.header.kdv_matrahi, 900);
  assert.deepEqual(r.items.map((i) => i.iskonto_tutari), [70, 30]);
  assert.deepEqual(r.items.map((i) => i.net_satir_tutari), [630, 270]);
  assert.equal(toplam(r.items, 'kdv_tutari'), 153);
  assert.deepEqual(r.items.map((i) => i.mal_hizmet_tutari), [700, 300], 'belgede yazan tutar değişmez');
});

test('paylastir: kalan kuruş kaybolmaz', () => {
  const p = paylastir(100, [1, 1, 1]);
  assert.equal(Math.round(p.reduce((a, b) => a + b, 0) * 100), 10000);
});

test('satır iskontosu belge iskontosundan ikinci kez düşülmez', () => {
  const r = hesaplaTutarlar({
    header: { mal_hizmet_toplam_tutari: 200, toplam_iskonto: 20, hesaplanan_kdv_toplam: 36, vergiler_dahil_toplam_tutar: 216 },
    items: [{ miktar: 2, birim_fiyat: 100, iskonto_orani: 10, iskonto_tutari: 20, mal_hizmet_tutari: 180, kdv_orani: 20, kdv_tutari: 36 }],
  });
  assert.equal(r.header.kdv_matrahi, 180);
  assert.equal(r.items[0].net_satir_tutari, 180);
  assert.equal(r.items[0].iskonto_tutari, 20);
});

test('doğrulanmayan miktar × fiyat farkı iskonto diye gizlenmez', () => {
  const r = hesaplaTutarlar({
    header: { mal_hizmet_toplam_tutari: 80, toplam_iskonto: 0, hesaplanan_kdv_toplam: 16, vergiler_dahil_toplam_tutar: 96 },
    items: [{ miktar: 1, birim_fiyat: 110, mal_hizmet_tutari: 80, kdv_orani: 20, kdv_tutari: 16 }],
  });
  assert.equal(r.items[0].iskonto_tutari, 0);
});

test('hesap ikinci kez uygulanınca değişmez', () => {
  const bir = hesaplaTutarlar({
    header: { mal_hizmet_toplam_tutari: 333.33, toplam_iskonto: 33.33, hesaplanan_kdv_toplam: 60, vergiler_dahil_toplam_tutar: 360 },
    items: [
      { miktar: 1, birim_fiyat: 111.11, mal_hizmet_tutari: 111.11, kdv_orani: 20, kdv_tutari: null },
      { miktar: 2, birim_fiyat: 111.11, mal_hizmet_tutari: 222.22, kdv_orani: 20, kdv_tutari: null },
    ],
  });
  const iki = hesaplaTutarlar(bir);
  assert.deepEqual(iki.items, bir.items);
  assert.deepEqual(iki.header, bir.header);
  assert.equal(toplam(bir.items, 'net_satir_tutari'), 300);
});

// --- Panelden kalem düzeltme ---

const KALEM = {
  miktar: 10, birim_fiyat: 50, iskonto_orani: 0, iskonto_tutari: 0, net_satir_tutari: 500, kdv_orani: 20, kdv_tutari: 100, mal_hizmet_tutari: 500,
};

test('kalemGuncelle: iskonto oranı girilince iskonto, net ve KDV güncellenir', () => {
  const y = { ...KALEM, ...kalemGuncelle(KALEM, { iskonto_orani: 10 }) };
  assert.equal(y.iskonto_tutari, 50);
  assert.equal(y.net_satir_tutari, 450);
  assert.equal(y.kdv_tutari, 90);
  assert.equal(y.mal_hizmet_tutari, 500, 'iskontosuz yazılmış satır tutarı korunur');
});

test('kalemGuncelle: iskonto tutarı girilince oran hesaplanır', () => {
  const y = { ...KALEM, ...kalemGuncelle(KALEM, { iskonto_tutari: 125 }) };
  assert.equal(y.iskonto_orani, 25);
  assert.equal(y.net_satir_tutari, 375);
  assert.equal(y.kdv_tutari, 75);
});

test('kalemGuncelle: miktar düzeltmesi zinciri yeniler, elle yazılan KDV ezilmez', () => {
  const y = { ...KALEM, ...kalemGuncelle(KALEM, { miktar: 12, kdv_tutari: 119.99 }) };
  assert.equal(y.mal_hizmet_tutari, 600);
  assert.equal(y.net_satir_tutari, 600);
  assert.equal(y.kdv_tutari, 119.99);
});

test('kalemGuncelle: yalnız açıklama değişince tutarlara dokunulmaz', () => {
  assert.deepEqual(kalemGuncelle(KALEM, { aciklama: 'yeni' }), { aciklama: 'yeni' });
});

test('kalemGuncelle: yeni kalemde boş alanlar tamamlanır', () => {
  const y = kalemGuncelle({}, { miktar: 2, birim_fiyat: 100, iskonto_orani: 10, kdv_orani: 20 });
  assert.deepEqual([y.iskonto_tutari, y.mal_hizmet_tutari, y.net_satir_tutari, y.kdv_tutari], [20, 180, 180, 36]);
});
