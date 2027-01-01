'use strict';

// Ürün eşleştirme: satıcıların aynı ürüne verdiği farklı adları ve birimleri
// tek üründe toplar; fiyat takibi birleşik ürün üzerinden hesaplanır.

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { sayiVeyaNull, zorunluMetin, metinVeyaNull } = require('../girdiDenetimi');

// POST /api/urunler — { ad, birim, uyeler: [{ anahtar, katsayi }] }
// katsayi: 1 fatura birimi kaç ürün birimi eder (1 koli = 12 adet → 12)
router.post('/', (req, res) => {
  const { ad, birim, uyeler } = req.body || {};
  const hatalar = [];
  const rAd = zorunluMetin(300)(ad);
  const rBirim = metinVeyaNull(30)(birim ?? null);
  if (!rAd.ok) hatalar.push(`ad: ${rAd.mesaj}`);
  if (!rBirim.ok) hatalar.push(`birim: ${rBirim.mesaj}`);
  const liste = new Map();
  if (!Array.isArray(uyeler) || uyeler.length > 500) hatalar.push('uyeler: liste olmalı');
  else {
    for (const u of uyeler) {
      const k = sayiVeyaNull(u?.katsayi ?? 1);
      if (typeof u?.anahtar !== 'string' || !u.anahtar.includes('|') || u.anahtar.length > 1000) hatalar.push('uyeler: geçersiz ürün');
      else if (!k.ok || !(k.val > 0)) hatalar.push('katsayi: sıfırdan büyük olmalı');
      else liste.set(u.anahtar, k.val);
    }
    if (!hatalar.length && liste.size < 2) hatalar.push('uyeler: en az iki ürün seçin');
  }
  if (hatalar.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: [...new Set(hatalar)] });

  const db = getDb();
  db.exec('BEGIN');
  try {
    const id = Number(db.prepare('INSERT INTO urunler (ad, birim) VALUES (?, ?)').run(rAd.val, rBirim.val).lastInsertRowid);
    const ekle = db.prepare('INSERT INTO urun_eslesme (anahtar, urun_id, katsayi) VALUES (?, ?, ?) ON CONFLICT(anahtar) DO UPDATE SET urun_id = excluded.urun_id, katsayi = excluded.katsayi');
    for (const [anahtar, katsayi] of liste) ekle.run(anahtar, id, katsayi);
    // Başka üründen taşınanlar: tek üyesi kalan eski birleştirmenin anlamı kalmaz.
    db.exec('DELETE FROM urunler WHERE (SELECT COUNT(*) FROM urun_eslesme e WHERE e.urun_id = urunler.id) < 2');
    db.exec('COMMIT');
    res.status(201).json({ id, ad: rAd.val, birim: rBirim.val, uye_sayisi: liste.size });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

// DELETE /api/urunler/:id — birleştirmeyi geri alır (faturalara dokunmaz)
router.delete('/:id', (req, res) => {
  const r = getDb().prepare('DELETE FROM urunler WHERE id = ?').run(Number(req.params.id) || 0);
  if (!r.changes) return res.status(404).json({ error: 'Birleştirilmiş ürün bulunamadı' });
  res.json({ ok: true });
});

module.exports = router;
