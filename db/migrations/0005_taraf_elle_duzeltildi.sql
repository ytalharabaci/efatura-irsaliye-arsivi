-- Panelden elle düzeltilmiş taraf: aynı VKN'li yeni bir fatura unvanı, adresi
-- vb. geri değiştirmesin; yalnız boş alanları doldursun.
ALTER TABLE taraflar ADD COLUMN elle_duzeltildi INTEGER NOT NULL DEFAULT 0;
