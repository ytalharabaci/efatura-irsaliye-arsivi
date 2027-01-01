-- Panelden elle düzeltilmiş belgeler: aynı ETTN yeniden yüklenince ya da
-- zamanlanmış ingest çalışınca düzeltmeler sorulmadan silinmesin.
ALTER TABLE documents ADD COLUMN elle_duzeltildi INTEGER NOT NULL DEFAULT 0;
