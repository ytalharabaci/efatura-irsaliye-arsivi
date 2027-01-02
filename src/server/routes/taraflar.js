'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../../db/db');
const { clampInt, likeContains, siralamaSql } = require('../sorguYardimci');
const { xlsxGonder } = require('../xlsx');
const { TARAF_SEMASI, dogrula } = require('../girdiDenetimi');
const { ayarlariOku } = require('../muhasebe');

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

// POST /api/taraflar/birlestir — { hedef_id, kaynak_idler } Aynı firmanın
// kayıtlarını hedefte toplar: belgeler ve ödemeler taşınır, hedefin boş
// alanları dolar, diğer kayıtlar silinir.
router.post('/birlestir', (req, res) => {
  const { hedef_id, kaynak_idler } = req.body || {};
  const idler = Array.isArray(kaynak_idler) ? [...new Set(kaynak_idler)] : [];
  if (!Number.isInteger(hedef_id) || !idler.length || idler.length > 100 || !idler.every(Number.isInteger) || idler.includes(hedef_id)) {
    return res.status(400).json({ error: 'Birleştirmek için en az iki farklı taraf seçin' });
  }
  const db = getDb();
  const bul = db.prepare('SELECT * FROM taraflar WHERE id = ?');
  const hedef = bul.get(hedef_id);
  const kaynaklar = idler.map((id) => bul.get(id));
  if (!hedef || kaynaklar.some((k) => !k)) return res.status(404).json({ error: 'Taraf bulunamadı; listeyi yenileyin' });
  const { firma_vkn } = ayarlariOku(db);
  if (kaynaklar.some((k) => firma_vkn.includes(k.vkn_tckn))) {
    return res.status(409).json({ error: 'Kendi firmanızın kaydı başka bir kayda katılamaz; kalacak kayıt olarak onu seçin' });
  }
  const hepsi = [hedef_id, ...idler];
  const yer = hepsi.map(() => '?').join(', ');
  const karsilikli = db.prepare(`SELECT belge_no, id FROM documents WHERE satici_id IN (${yer}) AND alici_id IN (${yer}) AND satici_id <> alici_id LIMIT 1`).get(...hepsi, ...hepsi);
  if (karsilikli) {
    return res.status(409).json({ error: `Bu firmalar ${karsilikli.belge_no || '#' + karsilikli.id} numaralı belgede alıcı ve satıcı; aynı firma olamazlar` });
  }

  db.exec('BEGIN');
  try {
    for (const k of kaynaklar) {
      db.prepare('UPDATE documents SET satici_id = ? WHERE satici_id = ?').run(hedef_id, k.id);
      db.prepare('UPDATE documents SET alici_id = ? WHERE alici_id = ?').run(hedef_id, k.id);
      db.prepare('UPDATE odemeler SET taraf_id = ? WHERE taraf_id = ?').run(hedef_id, k.id);
      db.prepare('DELETE FROM taraflar WHERE id = ?').run(k.id);   // VKN tekildir: önce silinir, sonra taşınır
      // elle_duzeltildi: yeniden aktarım belgeleri eski kayda geri götürmesin
      db.prepare(`UPDATE taraflar SET vkn_tckn = COALESCE(vkn_tckn, ?), vergi_dairesi = COALESCE(vergi_dairesi, ?), adres = COALESCE(adres, ?),
        eposta = COALESCE(eposta, ?), telefon = COALESCE(telefon, ?), vade_gunu = COALESCE(vade_gunu, ?), elle_duzeltildi = 1 WHERE id = ?`)
        .run(k.vkn_tckn, k.vergi_dairesi, k.adres, k.eposta, k.telefon, k.vade_gunu, hedef_id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  res.json(bul.get(hedef_id));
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
      return res.status(409).json({ error: 'Bu VKN/TCKN başka bir tarafta zaten kayıtlı. Aynı firmaysa Taraflar sekmesinde iki kaydı seçip birleştirin' });
    }
    throw err;
  }

  const taraf = db.prepare('SELECT * FROM taraflar WHERE id = ?').get(id);
  res.json(taraf);
});

module.exports = router;
