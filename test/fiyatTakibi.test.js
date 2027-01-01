'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fiyatOzeti, netBirimFiyat, urunAnahtari } = require('../src/ingest/fiyatTakibi');

const k = (id, tarih, fiyat, ek = {}) => ({
  id, document_id: id, duzenleme_tarihi: tarih, aciklama: 'Deneme Vida 3,5x25', birim: 'Kutu', miktar: 10,
  net_satir_tutari: fiyat * 10, mal_hizmet_tutari: fiyat * 12, kdv_orani: 20, satici_unvan: 'Örnek A.Ş.', ...ek,
});

test('net birim fiyat iskonto düşülmüş tutardan hesaplanır', () => {
  assert.equal(netBirimFiyat(k(1, '2026-01-01', 90)), 90);
  assert.equal(netBirimFiyat({ miktar: 0, net_satir_tutari: 5 }), null);
});

test('ürün anahtarı yazım farkını eşler, birimi ayırır', () => {
  assert.equal(urunAnahtari('DENEME VİDA  3,5x25', 'KUTU'), urunAnahtari('Deneme Vida 3,5X25', 'Kutu'));
  assert.notEqual(urunAnahtari('Vida', 'Kutu'), urunAnahtari('Vida', 'Adet'));
});

test('son alış, önceki farklı tarihli alışla karşılaştırılır', () => {
  const [o] = fiyatOzeti([k(1, '2026-01-05', 100), k(2, '2026-02-05', 105), k(3, '2026-02-05', 110), k(4, '2025-12-01', 95)]);
  assert.equal(o.alis_sayisi, 4);
  assert.equal(o.son.fiyat, 110);
  assert.equal(o.onceki.fiyat, 100);
  assert.equal(o.degisim_yuzde, 10);
  assert.equal(o.uyari, true);
  assert.equal(o.en_dusuk.fiyat, 95);
});

test('eşik altı değişim uyarı üretmez; en büyük değişim önce gelir', () => {
  const l = fiyatOzeti([
    k(1, '2026-01-01', 100), k(2, '2026-02-01', 102),
    k(3, '2026-01-01', 50, { aciklama: 'B' }), k(4, '2026-02-01', 40, { aciklama: 'B' }),
    k(5, '2026-01-01', 10, { aciklama: 'C' }),
  ]);
  assert.deepEqual(l.map((o) => o.uyari), [true, false, false]);
  assert.equal(l[0].degisim_yuzde, -20);
  assert.equal(l[2].onceki, null);
});
