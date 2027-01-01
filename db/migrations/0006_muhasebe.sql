-- Muhasebe alanları. Tutarlar belgenin kendi para birimindedir.
ALTER TABLE documents ADD COLUMN para_birimi TEXT;        -- ISO kodu (TRY, USD, EUR, GBP); NULL = TL
ALTER TABLE documents ADD COLUMN doviz_kuru REAL;         -- 1 birim dövizin TL karşılığı
ALTER TABLE documents ADD COLUMN diger_vergiler REAL;     -- KDV dışı vergiler (ÖİV, ÖTV, konaklama…)
ALTER TABLE documents ADD COLUMN tevkifat_tutari REAL;    -- alıcının devlete ödeyeceği KDV payı
ALTER TABLE documents ADD COLUMN stopaj_tutari REAL;      -- gelir vergisi kesintisi (e-SMM, müstahsil)
ALTER TABLE documents ADD COLUMN vade_tarihi TEXT;
ALTER TABLE documents ADD COLUMN irsaliye_nolari TEXT;    -- faturada yazan irsaliye numaraları (virgülle)
ALTER TABLE documents ADD COLUMN fatura_no TEXT;          -- irsaliyenin faturası; '-' = faturası beklenmiyor

UPDATE documents SET para_birimi = CASE
  WHEN parse_notu LIKE '%Para birimi USD%' OR parse_notu LIKE '%Para birimi $%' THEN 'USD'
  WHEN parse_notu LIKE '%Para birimi EUR%' OR parse_notu LIKE '%Para birimi €%' THEN 'EUR'
  WHEN parse_notu LIKE '%Para birimi GBP%' OR parse_notu LIKE '%Para birimi £%' THEN 'GBP'
END;

ALTER TABLE taraflar ADD COLUMN vade_gunu INTEGER;        -- NULL = ayarlardaki varsayılan

-- Firma bilgisi ve takip ayarları (panelden değiştirilir)
CREATE TABLE ayarlar (
  anahtar TEXT PRIMARY KEY,
  deger   TEXT
);

-- Ödemeler, tahsilatlar ve arşivden önceki dönemden devreden bakiye (TL)
CREATE TABLE odemeler (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  taraf_id  INTEGER NOT NULL REFERENCES taraflar(id),
  yon       TEXT    NOT NULL CHECK(yon IN ('ODEME','TAHSILAT','DEVIR_BORC','DEVIR_ALACAK')),
  tarih     TEXT    NOT NULL,
  tutar     REAL    NOT NULL CHECK(tutar > 0),
  aciklama  TEXT,
  olusturma_tarihi TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_odemeler_taraf ON odemeler(taraf_id, tarih);

-- Aynı ürünün satıcılara göre değişen adlarını tek üründe toplar
CREATE TABLE urunler (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ad    TEXT NOT NULL,
  birim TEXT
);
CREATE TABLE urun_eslesme (
  anahtar  TEXT PRIMARY KEY,                              -- fiyatTakibi.urunAnahtari: ad|birim
  urun_id  INTEGER NOT NULL REFERENCES urunler(id) ON DELETE CASCADE,
  katsayi  REAL NOT NULL DEFAULT 1 CHECK(katsayi > 0)     -- 1 fatura birimi = katsayi ürün birimi
);
CREATE INDEX idx_urun_eslesme_urun ON urun_eslesme(urun_id);
