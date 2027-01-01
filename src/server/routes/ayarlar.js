'use strict';

// Firma bilgisi ve cari takip ayarları. Firmanızın VKN'si bilinmeden bir
// faturanın alış mı satış mı olduğu söylenemez.

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { ayarlariOku } = require('../muhasebe');
const { tamsayiVeyaNull, isoTarihVeyaNull, metinVeyaNull, dogrula } = require('../girdiDenetimi');

function yanit(db) {
  const ayar = ayarlariOku(db);
  const panelde = Boolean(db.prepare("SELECT deger FROM ayarlar WHERE anahtar = 'firma_vkn'").get()?.deger);
  const ad = db.prepare('SELECT unvan FROM taraflar WHERE vkn_tckn = ?');
  return {
    ...ayar,
    firma_kaynagi: panelde ? 'panel' : ayar.firma_vkn.length ? 'ortam' : null,
    firmalar: ayar.firma_vkn.map((vkn) => ({ vkn, unvan: ad.get(vkn)?.unvan ?? null })),
    // Arşivdeki belgelerin çoğunda geçen taraf büyük olasılıkla firmanın kendisidir.
    oneriler: db.prepare(`
      SELECT t.vkn_tckn as vkn, t.unvan,
             (SELECT COUNT(*) FROM documents d WHERE d.satici_id = t.id OR d.alici_id = t.id) as belge_sayisi
      FROM taraflar t WHERE t.vkn_tckn IS NOT NULL
      ORDER BY belge_sayisi DESC, t.id LIMIT 5
    `).all().filter((o) => o.belge_sayisi > 0),
  };
}

router.get('/', (req, res) => res.json(yanit(getDb())));

const SEMA = {
  firma_vkn: (v) => {
    const r = metinVeyaNull(200)(v);
    if (!r.ok || r.val === null) return r;
    const nolar = r.val.split(/[\s,;]+/).filter(Boolean);
    if (!nolar.every((n) => /^\d{10,11}$/.test(n))) return { ok: false, mesaj: '10 haneli VKN ya da 11 haneli TCKN olmalı' };
    return { ok: true, val: nolar.join(',') };
  },
  varsayilan_vade: (v) => {
    const r = tamsayiVeyaNull(v);
    return r.ok && r.val !== null && (r.val < 0 || r.val > 365) ? { ok: false, mesaj: '0 ile 365 arasında olmalı' } : r;
  },
  cari_baslangic: isoTarihVeyaNull,
};

router.put('/', (req, res) => {
  const { fields, errors } = dogrula(req.body, SEMA);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  const db = getDb();
  const yaz = db.prepare('INSERT INTO ayarlar (anahtar, deger) VALUES (?, ?) ON CONFLICT(anahtar) DO UPDATE SET deger = excluded.deger');
  for (const [k, v] of Object.entries(fields)) yaz.run(k, v === null ? null : String(v));
  res.json(yanit(db));
});

module.exports = router;
