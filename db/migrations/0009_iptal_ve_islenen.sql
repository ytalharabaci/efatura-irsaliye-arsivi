-- İptal edilen belge arşivde kalır ama hiçbir hesaba girmez; yeniden aktarım işareti silmez.
ALTER TABLE documents ADD COLUMN iptal INTEGER NOT NULL DEFAULT 0;

-- Klasörden bir kez okunan fiş fotoğrafları: her gün yeniden yapay zekaya gönderilmesin.
CREATE TABLE islenen_fotograflar (
  dosya_ozeti TEXT PRIMARY KEY,                           -- SHA-256
  tarih       TEXT DEFAULT CURRENT_TIMESTAMP
);
