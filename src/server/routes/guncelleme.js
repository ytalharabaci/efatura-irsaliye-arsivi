'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const g = require('../guncelleme');

// GET /api/guncelleme — kurulu sürüm, varsa yeni sürüm ve güncellemenin gidişi
router.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(g.bilgi());
});

// POST /api/guncelleme — yayındaki son sürümü kurar; gidişi GET ile izlenir
router.post('/', (req, res) => {
  const neden = g.engel();
  if (neden) return res.status(409).json({ error: neden });
  if (g.calisiyorMu()) return res.status(409).json({ error: 'Güncelleme zaten sürüyor' });
  g.guncelle(getDb(), req.app.locals.kapat);
  res.status(202).json({ ok: true });
});

module.exports = router;
