'use strict';

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { getDb } = require('../../db/db');
const { kaynakPdfYolu } = require('../kaynakPdf');
const { resimTuru } = require('../../ingest/fisOku');
const { irsaliyeDurumlari, ayarlariOku, ayirNo } = require('../muhasebe');

// GET /api/documents/:id
router.get('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Geçersiz id' });

  const doc = db.prepare(`
    SELECT d.*,
           s.unvan as satici_unvan, s.vkn_tckn as satici_vkn_tckn,
           s.vergi_dairesi as satici_vergi_dairesi, s.adres as satici_adres,
           s.eposta as satici_eposta, s.telefon as satici_telefon,
           a.unvan as alici_unvan, a.vkn_tckn as alici_vkn_tckn,
           a.vergi_dairesi as alici_vergi_dairesi, a.adres as alici_adres,
           a.eposta as alici_eposta, a.telefon as alici_telefon,
           (SELECT COUNT(*) FROM documents x WHERE x.satici_id = s.id OR x.alici_id = s.id) as satici_belge_sayisi,
           (SELECT COUNT(*) FROM documents x WHERE x.satici_id = a.id OR x.alici_id = a.id) as alici_belge_sayisi
    FROM documents d
    LEFT JOIN taraflar s ON s.id = d.satici_id
    LEFT JOIN taraflar a ON a.id = d.alici_id
    WHERE d.id = ?
  `).get(id);
  if (!doc) return res.status(404).json({ error: 'Belge bulunamadı' });

  const items = db.prepare('SELECT * FROM items WHERE document_id = ? ORDER BY sira_no').all(id);
  const ek = {};
  if (doc.belge_tipi === 'IRSALIYE') {
    ek.fatura_durumu = irsaliyeDurumlari(db, ayarlariOku(db), id)[0];
  } else {
    const bul = db.prepare("SELECT id FROM documents WHERE belge_tipi = 'IRSALIYE' AND belge_no = ? AND (satici_id IS ? OR satici_id IS NULL)");
    ek.irsaliyeler = ayirNo(doc.irsaliye_nolari).map((belge_no) => ({ belge_no, id: bul.get(belge_no, doc.satici_id)?.id ?? null }));
  }
  const kaynak = kaynakPdfYolu(doc.kaynak_dosya);
  // XML'in panelde gösterilecek görüntüsü yoktur; yalnız indirilir.
  const kaynak_xml = kaynak != null && /\.xml$/i.test(kaynak);
  const pdf_var = kaynak != null && !kaynak_xml;
  res.json({ ...doc, ...ek, items, pdf_var, kaynak_xml, kaynak_resim: pdf_var && !/\.pdf$/i.test(kaynak) });
});

// GET /api/documents/:id/pdf — belgenin okunduğu PDF ya da fiş fotoğrafı. Yol istemciden alınmaz,
// yalnız belge kaydından bulunur.
router.get('/:id/pdf', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Geçersiz id' });
  const doc = getDb().prepare('SELECT kaynak_dosya FROM documents WHERE id = ?').get(id);
  if (!doc) return res.status(404).json({ error: 'Belge bulunamadı' });
  const yol = kaynakPdfYolu(doc.kaynak_dosya);
  if (!yol) return res.status(404).json({ error: 'Kaynak PDF diskte bulunamadı' });

  const icerik = fs.readFileSync(yol);
  const ek = (tur, ad) => `${tur}; filename*=UTF-8''${encodeURIComponent(ad).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`;
  if (/\.xml$/i.test(yol)) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', ek('attachment', path.basename(yol)));
    res.setHeader('Cache-Control', 'no-store');
    return res.send(icerik);
  }
  const resim = resimTuru(icerik);
  if (!resim && icerik.subarray(0, 1024).indexOf('%PDF-') === -1) return res.status(415).json({ error: 'Kaynak dosya geçerli bir PDF değil' });
  res.setHeader('Content-Type', resim ? resim.mime : 'application/pdf');
  res.setHeader('Content-Disposition', ek('inline', path.basename(yol)));
  res.setHeader('Cache-Control', 'no-store');
  // Yalnız panelin kendi penceresi içinde gösterilebilir
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  res.send(icerik);
});

module.exports = router;
