-- Aynı PDF yeniden aktarıldığında, ETTN'si okunamasa ya da elle değiştirilmiş
-- olsa da aynı kaydın bulunması için: dosyanın özeti ve belgenin dosyadaki sırası.
ALTER TABLE documents ADD COLUMN dosya_ozeti TEXT;        -- SHA-256; önceki sürümlerin kayıtlarında boş
ALTER TABLE documents ADD COLUMN dosya_sirasi INTEGER;    -- 0'dan başlar
CREATE INDEX idx_documents_dosya ON documents(dosya_ozeti, dosya_sirasi);
