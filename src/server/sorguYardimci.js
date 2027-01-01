'use strict';

/**
 * Query string'den gelen sayıyı doğrulayıp [min, max] aralığına sıkıştırır.
 * Sayı değilse varsayılanı döndürür — "limit=abc" SQL'e NaN göndermesin.
 */
function clampInt(value, { def, min, max }) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/**
 * Kullanıcı girdisini LIKE deseni içinde kullanmadan önce joker karakterleri
 * etkisizleştirir. Sorguda ESCAPE '\' ile birlikte kullanılmalı:
 *   WHERE kolon LIKE ? ESCAPE '\'
 * Aksi halde "%%%" gibi bir arama her kaydı döndürür, "_" tek karakter eşleşir.
 */
function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, (c) => '\\' + c);
}

/** escapeLike + baştan/sondan joker: "içeren" araması için hazır desen. */
function likeContains(str) {
  return `%${escapeLike(String(str).trim())}%`;
}

/**
 * ?sirala=alan&yon=artan|azalan → ORDER BY. Alan adı yalnız haritadan seçilir,
 * istemciden gelen metin SQL'e girmez. Boş değerler her iki yönde de sonda.
 */
function siralamaSql({ sirala, yon }, harita, varsayilan, esitlik) {
  if (typeof sirala !== 'string' || !Object.hasOwn(harita, sirala)) return `ORDER BY ${varsayilan}`;
  const ifade = harita[sirala];
  return `ORDER BY (${ifade}) IS NULL, ${ifade} ${yon === 'azalan' ? 'DESC' : 'ASC'}, ${esitlik}`;
}

/** ?kar=25 → 25; yoksa ya da geçersizse 0. */
function karOrani(deger) {
  const n = Number.parseFloat(deger);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** ?baslangic=&bitis= — yalnız geçerli YYYY-AA-GG değerler. */
function tarihAraligi({ baslangic, bitis }) {
  const al = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  return { baslangic: al(baslangic), bitis: al(bitis) };
}

/** Bellekteki listeyi siralamaSql kurallarıyla sıralar: boş değerler hep sonda. */
function listeSirala(liste, harita, { sirala, yon }) {
  if (typeof sirala !== 'string' || !Object.hasOwn(harita, sirala)) return liste;
  const deger = harita[sirala];
  const isaret = yon === 'azalan' ? -1 : 1;
  return [...liste].sort((a, b) => {
    const x = deger(a) ?? null;
    const y = deger(b) ?? null;
    if (x === null || y === null) return (x === null) - (y === null);
    return isaret * (typeof x === 'string' ? x.localeCompare(y, 'tr') : x - y);
  });
}

/** Türkçe harf duyarsız "içerir". */
function metinIcerir(metin, aranan) {
  return String(metin ?? '').toLocaleLowerCase('tr-TR').includes(String(aranan).trim().toLocaleLowerCase('tr-TR'));
}

module.exports = { clampInt, escapeLike, likeContains, siralamaSql, karOrani, tarihAraligi, listeSirala, metinIcerir };
