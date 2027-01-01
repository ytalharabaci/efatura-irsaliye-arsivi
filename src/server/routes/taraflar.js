'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { clampInt, likeContains, siralamaSql } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');
const { TARAF_SEMASI, dogrula } = require('../girdiDenetimi');

const BELGE_SAYISI = '(SELECT COUNT(*) FROM documents d WHERE d.satici_id = t.id) + (SELECT COUNT(*) FROM documents d WHERE d.alici_id = t.id)';
const SIRALAMA = {
  unvan: 'tr_sirala(t.unvan)',
  vkn: 't.vkn_tckn',
  vergi_dairesi: 'tr_sirala(t.vergi_dairesi)',
  belge: BELGE_SAYISI,
};

/** Arama ve sıralama; liste ve Excel aynı sorguyu kullanır. */
function taraflariGetir({ limit = -1, offset = 0, ...sorgu }) {
  const db = getDb();
  const q = String(sorgu.q || '');

  let where = '';
  const positional = [];
  if (q.trim()) {
    where = "WHERE tr_lower(t.unvan) LIKE tr_lower(?) ESCAPE '\\' OR t.vkn_tckn LIKE ? ESCAPE '\\'";
    const pattern = likeContains(q);
    positional.push(pattern, pattern);
  }

  const countRow = db.prepare(`SELECT COUNT(*) as total FROM taraflar t ${where}`).get(...positional);
  const rows = db.prepare(`
    SELECT t.*,
           (SELECT COUNT(*) FROM documents d WHERE d.satici_id = t.id) as satici_belge_sayisi,
           (SELECT COUNT(*) FROM documents d WHERE d.alici_id = t.id) as alici_belge_sayisi
    FROM taraflar t ${where}
    ${siralamaSql(sorgu, SIRALAMA, 'tr_sirala(t.unvan)', 't.id')}
    LIMIT ? OFFSET ?
  `).all(...positional, limit, offset);

  return { total: countRow.total, data: rows };
}

// GET /api/taraflar?q=&sirala=&yon=&limit=&offset= — unvan veya VKN/TCKN'ye göre ara
router.get('/', (req, res) => {
  const limit = clampInt(req.query.limit, { def: 50, min: 1, max: 500 });
  const offset = clampInt(req.query.offset, { def: 0, min: 0, max: 1e9 });
  const { total, data } = taraflariGetir({ ...req.query, limit, offset });
  res.json({ total, limit, offset, data });
});

// GET /api/taraflar/disa-aktar.xlsx — aynı süzgeçle tüm sonuçlar
router.get('/disa-aktar.xlsx', (req, res) => {
  const { q, sirala, yon } = req.query;
  xlsxGonder(res, 'taraflar', 'Taraflar', [
    { baslik: 'Unvan', genislik: 50, deger: (t) => t.unvan },
    { baslik: 'VKN/TCKN', genislik: 14, deger: (t) => t.vkn_tckn },
    { baslik: 'Vergi Dairesi', genislik: 20, deger: (t) => t.vergi_dairesi },
    { baslik: 'Adres', genislik: 50, deger: (t) => t.adres },
    { baslik: 'E-Posta', genislik: 28, deger: (t) => t.eposta },
    { baslik: 'Telefon', genislik: 16, deger: (t) => t.telefon },
    { baslik: 'Satıcı Olduğu Belge', tip: 'sayi', deger: (t) => t.satici_belge_sayisi },
    { baslik: 'Alıcı Olduğu Belge', tip: 'sayi', deger: (t) => t.alici_belge_sayisi },
  ], taraflariGetir({ q, sirala, yon }).data);
});

// PATCH /api/taraflar/:id — taraf bilgisini düzelt (tüm belgelerine yansır)
router.patch('/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id) || id < 1) return res.status(400).json({ error: 'Geçersiz id' });
  const db = getDb();

  const mevcut = db.prepare('SELECT id FROM taraflar WHERE id = ?').get(id);
  if (!mevcut) return res.status(404).json({ error: 'Taraf bulunamadı' });

  const { fields, errors } = dogrula(req.body, TARAF_SEMASI);
  if (errors.length) return res.status(400).json({ error: 'Doğrulama hatası', detaylar: errors });
  if (!Object.keys(fields).length) return res.status(400).json({ error: 'Güncellenecek alan yok' });

  const sets = Object.keys(fields).map((k) => `${k} = :${k}`).join(', ');
  try {
    db.prepare(`UPDATE taraflar SET ${sets}, elle_duzeltildi = 1 WHERE id = :__id`).run({ ...fields, __id: id });
  } catch (err) {
    if (/UNIQUE.*vkn_tckn/i.test(err.message)) {
      return res.status(409).json({ error: 'Bu VKN/TCKN başka bir tarafta zaten kayıtlı' });
    }
    throw err;
  }

  const taraf = db.prepare('SELECT * FROM taraflar WHERE id = ?').get(id);
  res.json(taraf);
});

module.exports = router;
