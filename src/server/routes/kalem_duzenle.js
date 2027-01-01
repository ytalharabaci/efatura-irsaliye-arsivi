'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { dogrula } = require('../girdiDenetimi');
const { KALEM_SEMASI, elleDuzeltildi } = require('./belge_duzenle');
const { kalemGuncelle } = require('../../ingest/tutarHesap');

function kalemIdAl(req, res) {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id) || id < 1) {
    res.status(400).json({ error: 'Geçersiz id' });
    return null;
  }
  return id;
}

// PATCH /api/items/:id — kalemi kısmi güncelle
router.patch('/:id', (req, res) => {
  const id = kalemIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const mevcut = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!mevcut) return res.status(404).json({ error: 'Kalem bulunamadı' });

  const { fields: girilen, errors } = dogrula(req.body, KALEM_SEMASI);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  if (!Object.keys(girilen).length) return res.status(400).json({ error: 'Güncellenecek alan yok' });
  const fields = kalemGuncelle(mevcut, girilen); // iskonto, net ve KDV birlikte güncellenir

  const sets = Object.keys(fields).map((k) => `${k} = :${k}`).join(', ');
  db.prepare(`UPDATE items SET ${sets} WHERE id = :__id`).run({ ...fields, __id: id });
  elleDuzeltildi(db, mevcut.document_id);

  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  res.json(item);
});

// DELETE /api/items/:id
router.delete('/:id', (req, res) => {
  const id = kalemIdAl(req, res);
  if (id === null) return;
  const db = getDb();

  const mevcut = db.prepare('SELECT document_id FROM items WHERE id = ?').get(id);
  if (!mevcut) return res.status(404).json({ error: 'Kalem bulunamadı' });
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  elleDuzeltildi(db, mevcut.document_id);
  res.json({ ok: true });
});

module.exports = router;
