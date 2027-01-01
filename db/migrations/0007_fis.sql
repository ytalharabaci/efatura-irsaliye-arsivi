-- Yazar kasa fişi (FIS) ve kart slibi (SLIP). SQLite'ta CHECK değiştirilemez,
-- tablo yeniden kurulur. DROP TABLE'ın kalemleri silmemesi için db.js göçleri
-- foreign_keys kapalıyken çalıştırır.
CREATE TABLE documents_yeni (
  id                          INTEGER PRIMARY KEY AUTOINCREMENT,
  belge_tipi                  TEXT    NOT NULL CHECK(belge_tipi IN ('FATURA','IRSALIYE','FIS','SLIP')),
  belge_no                    TEXT,
  ettn                        TEXT    UNIQUE,
  duzenleme_tarihi            TEXT,
  duzenleme_zamani            TEXT,
  senaryo                     TEXT,
  fatura_tipi                 TEXT,
  satici_id                   INTEGER REFERENCES taraflar(id),
  alici_id                    INTEGER REFERENCES taraflar(id),
  mal_hizmet_toplam_tutari    REAL,
  toplam_iskonto              REAL,
  kdv_matrahi                 REAL,
  hesaplanan_kdv_toplam       REAL,
  vergiler_dahil_toplam_tutar REAL,
  odenecek_tutar              REAL,
  notlar                      TEXT,
  kaynak_dosya                TEXT    NOT NULL,
  parse_durumu                TEXT    NOT NULL CHECK(parse_durumu IN ('BASARILI','SUPHELI','HATALI')),
  parse_notu                  TEXT,
  elle_duzeltildi             INTEGER NOT NULL DEFAULT 0, -- 1: yeniden yükleme onaysız ezemez
  olusturma_tarihi            TEXT    DEFAULT CURRENT_TIMESTAMP,
  para_birimi                 TEXT,    -- ISO kodu (TRY, USD, EUR, GBP); NULL = TL
  doviz_kuru                  REAL,    -- 1 birim dövizin TL karşılığı
  diger_vergiler              REAL,    -- KDV dışı vergiler (ÖİV, ÖTV, konaklama…)
  tevkifat_tutari             REAL,    -- alıcının devlete ödeyeceği KDV payı
  stopaj_tutari               REAL,    -- gelir vergisi kesintisi (e-SMM, müstahsil)
  vade_tarihi                 TEXT,
  irsaliye_nolari             TEXT,    -- faturada yazan irsaliye numaraları (virgülle)
  fatura_no                   TEXT     -- irsaliyenin faturası; '-' = faturası beklenmiyor
);

INSERT INTO documents_yeni (
  id, belge_tipi, belge_no, ettn, duzenleme_tarihi, duzenleme_zamani, senaryo, fatura_tipi, satici_id, alici_id,
  mal_hizmet_toplam_tutari, toplam_iskonto, kdv_matrahi, hesaplanan_kdv_toplam, vergiler_dahil_toplam_tutar, odenecek_tutar,
  notlar, kaynak_dosya, parse_durumu, parse_notu, elle_duzeltildi, olusturma_tarihi,
  para_birimi, doviz_kuru, diger_vergiler, tevkifat_tutari, stopaj_tutari, vade_tarihi, irsaliye_nolari, fatura_no
) SELECT
  id, belge_tipi, belge_no, ettn, duzenleme_tarihi, duzenleme_zamani, senaryo, fatura_tipi, satici_id, alici_id,
  mal_hizmet_toplam_tutari, toplam_iskonto, kdv_matrahi, hesaplanan_kdv_toplam, vergiler_dahil_toplam_tutar, odenecek_tutar,
  notlar, kaynak_dosya, parse_durumu, parse_notu, elle_duzeltildi, olusturma_tarihi,
  para_birimi, doviz_kuru, diger_vergiler, tevkifat_tutari, stopaj_tutari, vade_tarihi, irsaliye_nolari, fatura_no
FROM documents;

DROP TABLE documents;
ALTER TABLE documents_yeni RENAME TO documents;

CREATE INDEX idx_documents_ettn         ON documents(ettn);
CREATE INDEX idx_documents_tarih        ON documents(duzenleme_tarihi);
CREATE INDEX idx_documents_satici_id    ON documents(satici_id);
CREATE INDEX idx_documents_alici_id     ON documents(alici_id);
CREATE INDEX idx_documents_parse_durumu ON documents(parse_durumu);
