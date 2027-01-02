# e-Fatura / e-İrsaliye Arşivi

[![CI](https://github.com/ytalharabaci/efatura-irsaliye-arsivi/actions/workflows/ci.yml/badge.svg)](https://github.com/ytalharabaci/efatura-irsaliye-arsivi/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ytalharabaci/efatura-irsaliye-arsivi)](https://github.com/ytalharabaci/efatura-irsaliye-arsivi/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

OCR kullanmadan e-Fatura ve e-İrsaliye PDF'lerini (GİB resmi "yazdırılabilir
görünüm" formatı) parse edip SQLite veritabanına kaydeden, web arayüzünden
sorgulanabilen muhasebe belge arşivi sistemi. Panel varsayılan olarak
**read-only** çalışır; hatalı parse'ları düzeltmek için açılıp kapatılabilen
bir **Düzenleme Modu** vardır.

## Neden OCR yok?

GİB'in e-Fatura/e-İrsaliye PDF'leri taranmış görüntü değildir — UBL-TR XML'den
render edilmiş, metin katmanı (text layer) gömülü PDF'lerdir. Bu yüzden karakterler
`pdftotext -layout` (poppler-utils) ile doğrudan ve güvenilir şekilde çıkarılabilir.
OCR (Tesseract vb.) hem gereksizdir hem de daha hataya açık bir yaklaşım olurdu.

Yazar kasa fişi ve slip gibi yalnız kağıtta olan belgelerin fotoğrafı ise yapay zekaya
okutulur (bkz. [Fiş ve slip fotoğrafları](#fiş-ve-slip-fotoğrafları)).

## Özellikler

- PDF metin katmanından (OCR'sız) başlık ve kalem (satır) bilgisi çıkarma
- Farklı e-fatura entegratörlerinin (Logo, Mikro, Foriba, Nilvera, QNB eFinans vb.)
  şablon farklılıklarına uyum sağlayan adapter tabanlı parser mimarisi
- Kalem toplamlarının fatura geneliyle tutarlılık kontrolü (otomatik doğrulama)
- Toplu (batch) PDF işleme — bir klasördeki yüzlerce belgeyi tek seferde içe aktarma
- Panelden yükleme: **Belge Yükle** sekmesine sürükle-bırak ile tek/çoklu
  PDF, XML, zip ya da fotoğraf yüklenir, aynı parse hattından geçip sonucu (başarılı/şüpheli/hatalı/
  tanınmayan) anında gösterilir; dosyalar `data/uploads/` altında saklanır
- SQLite veritabanı, sorgulanabilir yapı (belge no, tarih, satıcı/alıcı, ürün/hizmet
  açıklaması bazlı arama; Türkçe harf duyarsız — "güvenlik" araması "GÜVENLİK"i bulur)
- Web arayüzü varsayılan olarak **read-only**; sağ üstteki **Düzenleme Modu**
  açıldığında hatalı parse'lar panelden düzeltilebilir:
  - Belge başlığı alanlarını güncelleme (belge no, tarihler, tutarlar, parse durumu…)
  - Kalem ekleme / düzenleme / silme, belge silme
  - Taraf (satıcı/alıcı) bilgisi düzeltme — o tarafın geçtiği tüm belgelere yansır
  - Kaynak PDF formun yanında açılır; **Kaydet, Doğrula, Sonrakine Geç** ile Gözden Geçir
    listesi sırayla bitirilir
  - Elle düzeltilen satıcı/alıcı bilgisini yeni faturalar geri değiştirmez
  - Elle düzeltilen belge, aynı PDF yeniden yüklendiğinde sorulmadan ezilmez
  - **Yeniden Doğrula**: düzeltme sonrası kalem toplamlarının başlıkla tutup
    tutmadığını kontrol edip parse durumunu günceller
- Listelerde sütuna tıklayarak sıralama, hazır tarih aralıkları ve **Excel'e Aktar**
  (süzgece uyan tüm kayıtlar); adres çubuğu ekranın durumunu taşır
- Klavye: `/` ara, `↑↓` satır, `Enter` aç, `←→` önceki/sonraki belge, `Ctrl+S` kaydet,
  `Ctrl+Enter` kaydet ve sonrakine geç, `Esc` kapat
- **Deterministik doğrulama kaynakları**: PDF'e gömülü UBL-TR XML varsa alanlar
  doğrudan resmi XML'den okunur; yoksa GİB karekodu (QR) çözülüp başlık
  alanları (VKN, belge no, ETTN, tarih, toplamlar) karekodla doğrulanır/düzeltilir
- **Güven skoru (0–100)**: her sonuç tip/şema, toplam tutarlılığı, kalem içi
  aritmetik (miktar × fiyat, tutar × KDV), VKN/TCKN kontrol basamağı ve alan
  doluluğuna göre puanlanır; birden çok extractor eşleşirse en yüksek skor seçilir
- **Şablondan bağımsız okuma**: tanınmayan bir düzende sütunlar başlık adına göre
  değil aritmetiğe göre bulunur (miktar × fiyat − iskonto = tutar, tutar × oran = KDV)
- **Alış fiyatı takibi**: ürün bazında son/önceki/en düşük net alış fiyatı ve
  değişim uyarısı (**Fiyat Takibi** sekmesi). Satıcıların farklı ad ve birim verdiği
  aynı ürün tek üründe birleştirilebilir (1 koli = 12 adet gibi)
- **KDV özeti** (**KDV** sekmesi): ay ay hesaplanan ve indirilecek KDV, oran kırılımı,
  tevkifat ve iadeler ayrı
- **Fiş ve slip fotoğrafı**: yazar kasa fişi, e-Arşiv ve kart slibi fotoğrafını yapay zeka
  okur; tutarlar yerelde denetlenir
- **İptal işareti**: satıcının iptal ettiği fatura arşivde kalır, hiçbir hesaba girmez
- **Firma birleştirme** (**Taraflar** sekmesi): iki kez açılmış firmanın belgeleri ve ödemeleri
  tek kayıtta toplanır
- **Cari takip** (**Cari** sekmesi): firma bazında borç/alacak, vadesi geçen tutar,
  ödeme ve tahsilat girişi, dönem dökümü
- **İrsaliye takibi** (**İrsaliyeler** sekmesi): faturası henüz görünmeyen irsaliyeler,
  olası eşleşme önerisi, elle bağlama
- **Yapay Zeka (LLM Auto-Parser) & KVKK**: sonuç yetersizse LLM (Google Gemini /
  DeepSeek / GLM / OpenAI / yerel Ollama) o şablona özel bir extractor yazar. Ayrıntı: aşağıdaki
  "Ayrıştırma hattı" bölümü
- **Net Satır Maliyeti & İskonto Bazlı Kâr Hesaplaması**: Kâr marjı ve Satış Fiyatı hesaplamaları ham birim fiyattan değil, mali standartlara uygun olarak **Net Satır Maliyeti** ($[Miktar \times Birim Fiyat] - İskonto$) üzerinden hesaplanır.
- **Web Arayüzü İbareleri & AI Rozetleri**: Yapay Zeka ile parse edilmiş belgeler panellerde mor `🤖 AI Parser` rozeti ve özel bilgilendirme kartlarıyla işaretlenir.
- **Kâr Oranı**: sağ üstten girilen yüzde, net birim maliyetinin yanında hesaplanmış **Satış Fiyatı (KDV Dahil)** sütunu olarak kalem listelerinde ve belge detayında gösterilir; tercih tarayıcıda saklanır, veritabanına yazılmaz

## Güvenlik notları

- Sunucu varsayılan olarak yalnızca `127.0.0.1`'e bağlanır (DB kişisel veri
  içerir). Ağdaki başka makinelere açmak bilinçli bir tercih olmalı:
  `HOST=0.0.0.0 npm start` (Windows servisi ise varsayılan olarak ağa açık
  kurulur — bkz. Deployment).
- `PANEL_USER` + `PANEL_PASS` ortam değişkenleri ayarlanırsa panel HTTP Basic
  Auth ile parola ister — ağa açık kurulumda önerilir.
- `SECRET_PATH` ortam değişkeni ayarlanırsa panel gizlenir: yetki çerezi
  olmayan tüm istekler 404 alır; panele ilk erişim `http://<adres>/<SECRET_PATH>`
  ziyaretiyle yapılır (30 gün geçerli çerez verilip ana sayfaya yönlendirilir).
  Bu bir gizleme katmanıdır, kimlik doğrulama yerine geçmez — ağa açık
  kurulumda `PANEL_USER`/`PANEL_PASS` ile birlikte kullanın.
- Yazma isteklerinde same-origin (CSRF) kontrolü yapılır; tüm yazma alanları
  whitelist + tip doğrulamasından geçer.
- Arama girdilerindeki `%`/`_` LIKE joker karakterleri etkisizleştirilir.

## Teknoloji

- **Node.js 22.5+** + **Express** (backend API)
- **node:sqlite** — Node.js built-in SQLite (sıfır native bağımlılık, C++ build gerekmez)
- **poppler-utils** / `pdftotext -layout` (PDF metin çıkarma, OCR yok),
  `pdftoppm` (karekod için sayfa görüntüsü), `pdfdetach` (gömülü XML)
- **jsQR** + **pngjs** (saf JS karekod çözme)
- Vanilla HTML + CSS + JS (framework'süz frontend)

## Kurulum

| Kurulum türü | Kime uygun | Nasıl açılır | Güncelleme |
| --- | --- | --- | --- |
| **Normal kullanım** (Windows paketi) | Tek bilgisayarda kullanacaklar | `BASLAT.bat`; penceresi kapanınca program da kapanır | Paneldeki **Güncelle** düğmesi |
| **Windows servisi** (Windows paketi) | Paneli ağdaki başka bilgisayarlardan da açacaklar | Bilgisayar açılınca kendiliğinden başlar | Paneldeki **Güncelle** düğmesi |
| **Kaynaktan** | Geliştiriciler, Linux | `npm start` | `git pull` ve `npm install` |

İlk ikisi aynı pakettir; seçim `KUR.bat` içinde yapılır.

### Windows — hazır kurulum paketi (önerilen)

1. [Son sürümü indirin](https://github.com/ytalharabaci/efatura-irsaliye-arsivi/releases/latest)
   (`efatura-irsaliye-arsivi-*-windows.zip`) — Poppler dahil tüm bağımlılıklar pakettedir.
2. Kalıcı bir klasöre çıkarın (ör. `C:\EFaturaArsivi`).
3. **`KUR.bat`** dosyasına çift tıklayın; sihirbaz Node.js'i denetler ve kurulum türünü sorar.
4. Normal kullanımda sonraki açılışlar için **`BASLAT.bat`** dosyasına çift tıklayın. Yeni sürüm çıkınca panelde
   uyarı ve **Güncelle** düğmesi görünür; verilerinize dokunmadan kendini günceller.

Ayrıntılar paketteki `KURULUM.md` dosyasındadır.

### Kaynaktan kurulum

```bash
# 1. Node.js 22.5+ gereklidir (node:sqlite için)
node --version

# 2. poppler-utils (pdftotext için)
#    Ubuntu/Debian:
sudo apt install poppler-utils
#    Windows: proje içine kurulur (vendor/poppler), PATH ayarı gerekmez:
npm run poppler:indir
#    Not: Git for Windows ile gelen xpdf "pdftotext" de çalışır, ama karekod ve
#    gömülü XML doğrulaması için poppler gerekir (gerekirse PDFTOTEXT_PATH ile gösterin).

# 3. Bağımlılıkları yükle (express, jsqr, pngjs)
npm install
```

## Kullanım

```bash
# Tek PDF içe aktar
npm run aktar -- --file fatura.pdf

# Klasördeki tüm PDF ve XML'leri, "Fişler" klasöründeki fotoğrafları içe aktar
npm run aktar -- --dir ./belgeler

# Önce denemek istersen (DB'ye yazmadan)
npm run aktar -- --dir ./belgeler --dry-run

# Web arayüzünü başlat → http://localhost:8888
npm start
```

### XML ve zip

GİB portalından ya da entegratörden inen **XML** en doğru kaynaktır: alanlar tahminsiz okunur.
Zip'i açmadan **Belge Yükle** sekmesine bırakabilirsiniz; içindeki PDF ve XML'ler okunur, diğer
dosyalar atlanır. Komut satırından aktarma zip açmaz.

Aynı faturanın XML'i ve PDF'i tek kayıt olur: bilgiler XML'den, görüntü PDF'ten gelir. Bu durumda
yalnız PDF saklanır. Resmi belge XML'dir, **indirdiğiniz XML dosyalarını ayrıca saklayın**.

### İptal edilen faturalar

Program iptali GİB'den öğrenemez. Belgeyi **Düzenle** ile açıp **İptal Edildi Olarak İşaretle**
düğmesine basın: belge KDV, cari, fiyat ve irsaliye takibinden çıkar. İşaret geri alınabilir ve
aynı dosya yeniden yüklense de kalır.

## Ayrıştırma hattı

Her PDF için kaynaklar güven sırasıyla denenir:

1. **Gömülü UBL-TR XML** (`pdfdetach`): varsa belge doğrudan XML'den okunur.
2. **Metin + extractor'lar**: `pdftotext -layout` çıktısı belgelere bölünür;
   statik extractor'lar ve daha önce LLM ile üretilmiş parser'lar çalıştırılır,
   en yüksek güven skorlu sonuç seçilir.
3. **GİB karekodu** (`pdftoppm` + QR çözme): başlık alanları karekodla
   doğrulanır; çelişen alan karekoda göre düzeltilir ve parse notuna yazılır.
4. **LLM (opsiyonel)**: sonuç BAŞARILI değilse veya skor eşiğin altındaysa:
   - Metin **sentetik olarak maskelenir**: sütun düzeni ve etiketler korunur,
     tüm değerler (unvan, adres, VKN/TCKN, tutar, açıklama…) aynı biçimde sahte
     değerlerle değiştirilir; gönderim öncesi sızıntı denetimi yapılır.
   - LLM'in yazdığı kod **izole bir sandbox'ta** (require/dosya/ağ erişimi yok,
     zaman aşımlı) **gerçek metin üzerinde yerelde** test edilir; yetersizse
     LLM'e yalnız kural adları ve maskeli satırlardan oluşan, gerçek değer
     içermeyen geri bildirim gönderilir (en fazla `LLM_MAX_ATTEMPTS` tur).
   - Yalnız eşiği ve mevcut sonucu geçen parser `data/extractors/` altına
     şablon parmak iziyle kaydedilir; aynı şablondaki sonraki belgeler LLM'e
     gitmeden bu parser'la okunur. Sürekli kötü sonuç veren parser otomatik
     devre dışı kalır.
   - `LLM_DIRECT_EXTRACT=true` ve **yerel** bir LLM (Ollama vb.) tanımlıysa,
     kod üretimi de başarısız olduğunda tam metinden doğrudan JSON çıkarım
     yapılır. Bulut sağlayıcıya maskesiz metin gönderimi kod düzeyinde engellidir (fotoğraf yüklemesi hariç).

### İskonto ve KDV hesabı

Bütün kaynaklar (metin, karekod, XML, LLM) aynı hesaptan geçer
(`src/ingest/tutarHesap.js`):

- `mal_hizmet_tutari`: belgede yazan satır tutarı (değiştirilmez)
- `iskonto_tutari`: satır iskontosu + belge geneli iskontodan satıra düşen pay
- `net_satir_tutari`: miktar × birim fiyat − iskonto; KDV bunun üzerinden hesaplanır
- `kdv_matrahi`: belgede yazmıyorsa, toplamlarla en tutarlı aday seçilir
- KDV sonrası toplamdan düşülen indirim matrahı azaltmaz; tutmayan hesap
  "iskonto" diye gizlenmez, belge ŞÜPHELİ olur

### KDV özeti, cari ve irsaliye takibi

Bu ekranlar için bir kez firmanızın VKN'sini girin (panelde **Firma Ayarları** ya da
`COMPANY_VKN`); alış ve satış ancak böyle ayrılır.

- Yalnız **Başarılı** faturalar hesaba girer. Şüpheli, kuru yazmayan dövizli, arşivde
  iki kez bulunan ya da taraflarından hiçbiri firmanız olmayan faturalar nedenleriyle listelenir.
- Hesaplanan KDV = satış KDV'si − alıcının ödeyeceği tevkifat + alıştan iade.
  İndirilecek KDV = alış KDV'si + satıştan iade. Alışta sizin tevkif ettiğiniz KDV
  (2 No'lu beyanname) ayrı sütundadır.
- KDV özeti bir ön kontroldür, **beyannamenin yerine geçmez**: önceki aydan devreden KDV,
  arşivde olmayan fişler, faturanın deftere işlendiği ay, ihraç kayıtlı satış ve özel
  matrah gibi durumlar hesaba katılmaz.
- Cari bakiyede fatura tutarı arşivden gelir, ödemeler elle girilir. Vade faturada
  yazmıyorsa firmaya ya da genele verilen gün sayısı kullanılır. Ödeme, vadesi en eski
  faturayı kapatır sayılır.
- Eski yılları hesaba katmamak için cari başlangıç tarihi girin, o günkü bakiyeyi
  firmanın dökümünde "Devreden borç/alacak" olarak ekleyin.
- Para birimi, kur, tevkifat, stopaj, vade ve irsaliye no 1.8.0'dan beri okunur. Daha önce
  arşivlenmiş belgelerde dolması için PDF'leri yeniden okutun: `npm run aktar -- --dir data/uploads`.

### Fiş ve slip fotoğrafları

**Belge Yükle** sekmesine JPG, PNG ya da WebP bırakın. Görüntü okuyabilen bir model gerekir;
varsayılan Gemini modelleri okur. Taranmış PDF ve zip içindeki fotoğraflar bu yolu kullanmaz.

Klasörden aktarmada yalnız adı **Fişler** (ya da Fiş, Slip, Slipler) olan klasördeki fotoğraflar
okunur; başka klasördeki fotoğraf yapay zekaya gönderilmez. Her fotoğraf bir kez gönderilir,
yapay zeka yanıt vermezse sonraki aktarmada yeniden denenir.

- **Fiş**: satırlar KDV'den arındırılır ve KDV özetinde alışa eklenir. Cariye girmez (peşin ödenmiştir).
  Her fişin KDV'si indirilemez; mali müşavirinize danışın.
- **e-Arşiv slibi**: fatura olarak kaydolur. Aynı ETTN'li PDF arşivdeyse kayıt değişmez.
- **Kart slibi**: yalnız ödeme kanıtı olarak saklanır, hesaba girmez.
- Toplamı, KDV'si, tarihi ya da vergi numarası tutmayan ve modelin emin olmadığı belge
  **Gözden Geçir** listesine düşer. Kendi içinde tutarlı bir yanlış okuma yakalanamaz; kağıdı saklayın.
- **Gizlilik**: fotoğraf maskelenemez, yapılandırdığınız sağlayıcıya olduğu gibi gönderilir. Şahıs
  işletmesinin fişindeki vergi numarası TC kimlik numarası olabilir. Göndermemek için fotoğraf
  yüklemeyin ya da yerel bir görüntü modeli kullanın (`LLM_PROVIDER=custom`).

### Google Gemini (ücretsiz katman)

```powershell
$env:GEMINI_API_KEY="<AI Studio anahtarınız>"   # https://aistudio.google.com/apikey
npm run llm:dene                                  # anahtar ve model denemesi
npm start
```

Varsayılan model `gemini-helium`; kotası dolarsa `gemini-3.8-flash` denenir.
Dakikalık kota hatasında kısa süre beklenir, günlük kota dolduysa belge yerel
sonuçla kaydedilir. Ücretsiz katmanda Google, gönderilen içeriği ürünlerini
geliştirmek için kullanabilir; gönderilen metin bu yüzden maskelidir.

Doğruluk ölçümü: `npm run dogruluk` fixture korpusunu üretim hattından geçirip
alan bazlı doğruluk raporlar (`-- --verbose` hatalı alanları listeler).

| Ortam değişkeni | Varsayılan | Açıklama |
| --- | --- | --- |
| `LLM_PROVIDER` | anahtardan çıkarım | `gemini`, `deepseek`, `glm`, `openai`, `custom` |
| `GEMINI_API_KEY` / `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `GLM_API_KEY` / `LLM_API_KEY` | — | Sağlayıcı anahtarı (`custom` + localhost için gerekmez) |
| `LLM_BASE_URL`, `LLM_MODEL` | sağlayıcı ön ayarı | Özel uç nokta / model |
| `LLM_MAX_ATTEMPTS` | `3` | Üret → doğrula → düzelt tur sayısı |
| `LLM_MIN_SKOR` | `70` | Kabul edilecek en düşük güven skoru |
| `LLM_TIMEOUT_MS` | `120000` | LLM isteği zaman aşımı |
| `LLM_RETRY_COOLDOWN_HOURS` | `24` | Başarısız şablon için yeniden deneme bekleme süresi |
| `LLM_DIRECT_EXTRACT` | kapalı | `true`: yerel LLM ile doğrudan çıkarım |
| `LLM_ENDPOINT_IS_LOCAL` | kapalı | `true`: localhost dışındaki uç noktayı (ör. LAN'daki Ollama) yerel say |
| `ENABLE_LLM_AUTO_PARSER` | açık | `false`: ingest sırasında LLM'i tamamen kapatır |
| `COMPANY_VKN` | — | Kendi VKN'niz (birden çoksa virgülle); panelde girilen Firma Ayarları önceliklidir |
| `EXTRACTORS_DIR` | `data/extractors` | Üretilen parser'ların dizini |
| `QR_DISABLED` / `EMBEDDED_XML_DISABLED` | kapalı | İlgili doğrulama kaynağını kapatır |
| `GUNCELLEME_KAPALI` | — | `1`: yeni sürüm denetimini kapatır |

Bu ayarlar kurulum klasöründeki `.env` dosyasına da yazılabilir (`AD=değer`); ortam değişkeni varsa o geçerlidir.

Elle parser üretmek için: `npm run ayristirici:uret -- <fatura.pdf> [ad]`.

## Deployment (Windows servis + kurum ağı + OneDrive yedeği)

### 1. Servis kurulumu

Web sunucusunun bilgisayar her açıldığında otomatik başlaması için
`node-windows` ile Windows Service olarak kaydedilir. Normal (yükseltilmemiş)
bir terminalden çalıştırılabilir — kurulum kendini **tek bir UAC onayıyla**
yönetici olarak yeniden başlatır:

```powershell
# Kurum ağına açık + parola korumalı kurulum (önerilen)
$env:PANEL_USER='muhasebe'; $env:PANEL_PASS='guclu-bir-parola'
npm run servis:kur

# İsteğe bağlı: paneli gizli yolun arkasına al (bkz. Güvenlik notları)
$env:SECRET_PATH='benim-gizli-yolum'
npm run servis:kur

# Servisi kaldır (ayar değiştirmek için önce kaldırıp yeniden kurun)
npm run servis:kaldir
```

Servis varsayılan olarak `HOST=0.0.0.0` ile kurulur — kurum ağındaki diğer
bilgisayarlar `http://<bu-makinenin-ip'si>:8888` adresinden erişir. Yalnızca
bu makineden erişim istenirse: `$env:HOST='127.0.0.1'; npm run servis:kur`.
Farklı port: `$env:PORT='3001'`.

> Not: `BASLAT.bat` ve `npm start` güvenli varsayılanla yalnızca
> 127.0.0.1'i dinler; ağa açılmak servise (veya `HOST` değişkenine) özeldir.

### 2. Güvenlik duvarı (otomatik)

Ağa açık kurulumda (`HOST=0.0.0.0`), yalnızca **yerel alt ağa** izin veren
güvenlik duvarı kuralı (`EFaturaArsivi`, TCP 8888) kurulum sırasında otomatik
eklenir; `servis:kaldir` ile birlikte kaldırılır. Elle eklemek gerekirse:

```powershell
netsh advfirewall firewall add rule name="EFaturaArsivi" dir=in action=allow protocol=TCP localport=8888 remoteip=localsubnet
```

### 3. OneDrive yedeği

Kurulum sihirbazı günlük yedeği sorar; aşağıdakiler elle kurmak ya da değiştirmek içindir.

Canlı `data/arsiv.sqlite` dosyasını doğrudan OneDrive klasörüne koymayın:
WAL modunda verinin bir kısmı `-wal` dosyasındadır, OneDrive yazma sırasında
senkronlarsa yedek bozuk olur ve dosya kilitleri "database is locked"
hatalarına yol açar. Bunun yerine zamanlanmış görev, SQLite'ın kendi
mekanizmasıyla (`VACUUM INTO`) tutarlı bir anlık görüntüyü
`%OneDrive%\EFaturaArsivYedek` klasörüne yazar; OneDrive da onu buluta
senkronlar:

```powershell
# Her gün 21:00'de yedek görevi kur (varsayılan 14 yedek tutulur, eskiler silinir)
npm run gorev:yedek-kur

# Farklı saat: $env:BACKUP_TIME='23:30'; npm run gorev:yedek-kur
# Farklı klasör: .env dosyasına BACKUP_DIR='E:\Yedek' yazın
# Elle yedek almak için: npm run yedek
# Görevi kaldır: npm run gorev:yedek-kaldir
```

Yedek klasöründe `arsiv-*.sqlite` veritabanı yedekleri, `pdf\` altında belgelerin
PDF'leri bulunur. PDF'lerde her seferinde yalnız yeni dosyalar kopyalanır. Diskte
bulunamayan PDF varsa komut uyarır ve 2 koduyla biter.

Panelden silinen belgenin PDF'i `data\silinenler\` klasörüne taşınır, 30 gün sonra
kalıcı silinir. Yedekteki kopyası silinmez; kişisel veri silme talebinde yedeği de temizleyin.

**Geri yükleme:**

1. Programı kapatın: `BASLAT.bat` penceresini kapatın ya da servisi durdurun
   (`services.msc` → *EFaturaArsivServisi*).
2. `data\arsiv.sqlite-wal` ve `data\arsiv.sqlite-shm` dosyalarını başka yere taşıyın.
3. Seçtiğiniz `arsiv-….sqlite` yedeğini `data\arsiv.sqlite` adıyla kopyalayın.
4. `pdf\yuklenen\` içindekileri `data\uploads\` klasörüne kopyalayın.
   Başka klasörlerden aktarılmış PDF'ler `pdf\diger\` altındadır; asıl yerleri `pdf\eslesme.json` içinde yazar.
5. Programı ya da servisi yeniden başlatın.

### 4. Otomatik ingest (opsiyonel)

`topluAktar.js`'yi her gün belirli bir saatte otomatik çalıştırmak için
Windows Görev Zamanlayıcı'ya (Task Scheduler) bir görev eklenebilir — bu
sürekli çalışan bir servis değil, periyodik bir toplu iştir:

```powershell
# Varsayılan: her gün 07:00, ./belgeler klasörü
npm run gorev:aktarim-kur

# Farklı klasör/saat ile
$env:INGEST_DIR="D:\belgeler"; $env:INGEST_TIME="23:00"; npm run gorev:aktarim-kur

# Kaldırmak için
npm run gorev:aktarim-kaldir
```

## Proje Yapısı

- `baslat.js`: programı başlatır, güncellemeyi uygular
- `src/ingest/`: PDF okuma, doğrulama, içe aktarma
- `src/server/`: API ve hesaplar · `src/web/`: panel
- `src/db/`, `db/migrations/`: veritabanı şeması ve değişiklikleri
- `scripts/`: yedek, servis, paketleme · `installer/`: Windows kurulum sihirbazı

Projenin ilk tasarımı tarihçe olarak [`PROJECT_SPEC.md`](./PROJECT_SPEC.md) dosyasındadır.

## Katkı

Katkılar memnuniyetle karşılanır — özellikle yeni entegratör şablonları
(extractor). Başlamak için [`CONTRIBUTING.md`](./CONTRIBUTING.md)'ye,
güvenlik açığı bildirimi için [`SECURITY.md`](./SECURITY.md)'ye bakın.

## Lisans

MIT — bkz. [`LICENSE`](./LICENSE). Windows paketindeki Poppler ayrı bir
programdır ve GNU GPL ile lisanslıdır (`vendor/poppler/BENIOKU.txt`).

## KVKK notu

Bu sistem KVKK kapsamında kişisel veri (VKN/TCKN, ad-soyad, adres vb.) işler.
Veritabanı ve belge klasörleri depoya dahil edilmez (`.gitignore`); katkılarda
gerçek kişisel veri içeren örnek/test belgeleri kullanmayın — fixture'lar
maskelenmiş olmalıdır.
