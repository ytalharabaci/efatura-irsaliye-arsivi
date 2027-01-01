# e-Fatura / e-İrsaliye Arşivi — Windows Kurulum Rehberi

Bu paket, uygulamayı ve tüm Node.js bağımlılıklarını içerir — internet
bağlantısı yalnızca Node.js'i indirmek için gerekir.

## Ön koşul

- **Node.js 22.5 veya üstü** — <https://nodejs.org/> (LTS önerilir)

PDF okuma araçları (Poppler) paketin içindedir (`vendor\poppler`); ayrıca
kurmanız gerekmez.

## Kurulum

1. Bu zip'i kalıcı bir klasöre çıkarın (ör. `C:\EFaturaArsivi`).
   *Servis kuracaksanız klasörü sonradan taşımayın.*
2. **`KUR.bat`** dosyasına çift tıklayın.
3. Sihirbaz ön koşulları denetler, **yapay zeka API anahtarını** (Google Gemini önerilir) sorar ve ardından çalıştırma seçeneği sunar:
   - **Deneme**: sunucuyu hemen başlatır → <http://localhost:8888>
   - **Windows servisi** (önerilen): bilgisayar her açıldığında otomatik
     başlar. Tek bir UAC (yönetici) onayı ister; kurum ağına açık kurulumda
     panel parolası belirlemeniz önerilir. Güvenlik duvarı kuralı (yalnızca
     yerel alt ağ, TCP 8888) otomatik eklenir.

## İlk kullanım

```powershell
# Klasördeki tüm PDF'leri içe aktar
npm run aktar -- --dir "D:\belgeler"

# Önce denemek için (veritabanına yazmadan)
npm run aktar -- --dir "D:\belgeler" --dry-run
```

Ya da panel üzerinden: **PDF Yükle** sekmesine belgeleri sürükleyip bırakın.

KDV, Cari ve Fiyat Takibi ekranlarında alış ile satışın ayrılması için **KDV**
sekmesinde firmanızın VKN'sini bir kez girin.

## Opsiyonel otomasyonlar & Yapay Zeka (Auto-Parser)

```powershell
# Her gün 21:00'de OneDrive'a veritabanı ve PDF yedeği
npm run gorev:yedek-kur

# Her gün 07:00'de belirlenen klasörü otomatik içe aktar
$env:INGEST_DIR="D:\belgeler"; npm run gorev:aktarim-kur

# Yapay zeka desteği: yerel kuralların okuyamadığı şablonlar için (Google AI Studio)
$env:GEMINI_API_KEY="<anahtarınız>"
npm run llm:dene          # anahtarı ve modelleri dener; fatura verisi göndermez
npm run servis:kur
```

Anahtar: <https://aistudio.google.com/apikey> · Kalan kotanız:
<https://aistudio.google.com/rate-limit>. Ücretsiz katmanda Google, gönderilen
içeriği ürünlerini geliştirmek için kullanabilir; uygulama bu yüzden yalnızca
maskelenmiş (uydurma değerli) metin gönderir.

## Güncelleme (yeni sürüme geçiş)

Servis ayarları kurulum anında servise gömülür; sonradan değiştirmek veya
yeni sürüme geçmek için servis kaldırılıp yeniden kurulur:

1. Yeni sürüm zip'ini ayrı bir klasöre çıkarın (eski klasörün üzerine yazmayın).
2. `data\` klasörünü (veritabanı + PDF'ler) eski kurulumdan yeni klasöre kopyalayın.
3. Yeni klasörde `KUR.bat`'ı çalıştırın — servis zaten kuruluysa sihirbaz
   sorar ve onayınızla eskisini kaldırıp yenisini kurar.
4. Zamanlanmış yedek veya aktarım görevi kullanıyorsanız yeni klasörde yeniden
   kurun (`npm run gorev:yedek-kur`, `npm run gorev:aktarim-kur`); eski görev
   eski klasördeki dosyaları çağırmaya devam eder.

> Not: `npm run servis:kaldir` komutu, servisi **ilk kurduğunuz klasörden**
> çalıştırıldığında sorunsuz çalışır. Sihirbaz eski servisi kaldıramazsa eski
> kurulum klasöründe bu komutu çalıştırıp kurulumu tekrarlayın.

Para birimi, tevkifat, vade gibi 1.8.0 ile gelen alanlar eski belgelerde boştur;
doldurmak için kurulum klasöründe `npm run aktar -- --dir data\uploads` çalıştırın.
Elle düzelttiğiniz belgeler değişmez.

## Kaldırma

**`KALDIR.bat`** dosyasına çift tıklayın — kurulu bileşenleri (servis,
zamanlanmış görevler) bulur, onayınızı alıp kaldırır. **Verilerinize
dokunmaz**: veritabanı ve PDF'ler `data\` klasöründe aynen kalır.

Elle kaldırmayı tercih ederseniz:

```powershell
npm run servis:kaldir      # Windows servisini ve güvenlik duvarı kuralını kaldırır
npm run gorev:yedek-kaldir  # yedek görevini kaldırır
npm run gorev:aktarim-kaldir  # ingest görevini kaldırır
```

Sonra klasörü silebilirsiniz. Verileriniz `data\` alt klasöründedir —
silmeden önce yedeklemeyi unutmayın.

## Sorun giderme

- **"node tanınmıyor"** → Node.js kurulu değil veya PATH'te yok; kurun ve
  terminali yeniden açın.
- **"pdftotext bulunamadı"** → `vendor\poppler` klasörü eksik; kurulum klasöründe
  `npm run poppler:indir` çalıştırın.
- **Panel açılmıyor** → `services.msc` içinde *EFaturaArsivServisi* durumunu
  denetleyin; loglar `src\server\daemon\` klasöründedir.
- **Ağdaki başka bilgisayardan erişilemiyor** → servisin ağa açık
  (`HOST=0.0.0.0`) kurulduğundan ve istemcinin aynı alt ağda olduğundan emin
  olun.

Daha fazla bilgi: <https://github.com/yusufarbc/efatura-irsaliye-arsivi>
