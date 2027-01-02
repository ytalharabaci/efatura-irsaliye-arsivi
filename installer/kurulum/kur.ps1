# e-Fatura / e-İrsaliye Arşivi — Windows kurulum sihirbazı
# PowerShell 5.1+ ile çalışır. KUR.bat üzerinden çağrılır.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot   # paket kök klasörü

Write-Host ""
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "  e-Fatura / e-Irsaliye Arsivi - Kurulum"      -ForegroundColor Cyan
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host ""

# --- 1. Node.js kontrolü (>= 22.5, node:sqlite için) ---
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host "[HATA] Node.js bulunamadi." -ForegroundColor Red
    Write-Host "Lutfen once Node.js 22.5 veya ustunu kurun: https://nodejs.org/"
    exit 1
}
$nodeVer = (node --version).TrimStart('v')
$verParts = $nodeVer.Split('.')
$major = [int]$verParts[0]; $minor = [int]$verParts[1]
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
    Write-Host "[HATA] Node.js $nodeVer bulundu; en az 22.5 gerekli (node:sqlite icin)." -ForegroundColor Red
    Write-Host "Guncelleyin: https://nodejs.org/"
    exit 1
}
Write-Host "[OK] Node.js $nodeVer" -ForegroundColor Green

# --- 2. Poppler (PDF araçları): paketle birlikte gelir ---
$popplerAdaylar = @(
    (Join-Path $root 'vendor\poppler\bin\pdftotext.exe'),
    'C:\poppler\pdftotext.exe',
    'C:\poppler\Library\bin\pdftotext.exe',
    'C:\poppler\bin\pdftotext.exe'
)
$bulunanPoppler = $popplerAdaylar | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $bulunanPoppler) {
    Write-Host "Poppler (PDF araclari) pakette yok; indiriliyor..."
    node (Join-Path $root 'scripts\poppler-indir.js')
    $bulunanPoppler = $popplerAdaylar | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if ($bulunanPoppler) {
    # Uygulama ayni yollari kendisi bulur; PDFTOTEXT_PATH ayarlamaya gerek yok.
    Write-Host "[OK] Poppler bulundu: $bulunanPoppler" -ForegroundColor Green
} else {
    Write-Host "[UYARI] Poppler kurulamadi. Panel acilir ama PDF okunamayabilir." -ForegroundColor Yellow
    Write-Host "  Internet baglantisi varken proje klasorunde calistirin: npm run poppler:indir"
}

# --- 3. Bağımlılıklar (pakette hazır gelir; eksikse npm install) ---
if (Test-Path (Join-Path $root 'node_modules\express')) {
    Write-Host "[OK] Bagimliliklar pakete dahil (cevrimdisi kurulum)." -ForegroundColor Green
} else {
    Write-Host "Bagimliliklar yukleniyor (npm install)..."
    Push-Location $root
    npm install
    Pop-Location
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[HATA] npm install basarisiz oldu." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Bagimliliklar yuklendi." -ForegroundColor Green
}

# --- 3.5 Yapay Zeka (LLM Auto-Parser) yapılandırması ---
Write-Host ""
Write-Host "Yapay Zeka (LLM Auto-Parser) Destegi:" -ForegroundColor Cyan
Write-Host "  Taninmayan e-Fatura/e-Irsaliye PDF sablonlarinda otomatik parser uretmek icin"
Write-Host "  bir yapay zeka API anahtari tanimlayabilirsiniz. Google AI Studio (Gemini)"
Write-Host "  ucretsiz katman sunar: https://aistudio.google.com/apikey"
Write-Host "  Not: ucretsiz katmanda Google, gonderilen icerigi urunlerini gelistirmek icin"
Write-Host "  kullanabilir. Faturalardan yalnizca maskelenmis (uydurma degerli) metin gider;"
Write-Host "  fis fotograflari ise maskelenemez, oldugu gibi gonderilir."
$llmKur = Read-Host "Yapay zeka API anahtari tanimlamak ister misiniz? (E/h)"

if ($llmKur -ne 'h' -and $llmKur -ne 'H') {
    Write-Host "Saglayici secin:"
    Write-Host "  [1] Google Gemini (onerilen - ucretsiz katman)"
    Write-Host "  [2] DeepSeek"
    Write-Host "  [3] OpenAI"
    Write-Host "  [4] GLM"
    Write-Host "  [5] Diger / Ozel"
    $llmProviderSecim = Read-Host "Seciminiz (1/2/3/4/5, varsayilan 1)"
    
    switch ($llmProviderSecim) {
        '2' { $provider = 'deepseek' }
        '3' { $provider = 'openai' }
        '4' { $provider = 'glm' }
        '5' { $provider = 'custom' }
        default { $provider = 'gemini' }
    }
    
    $apiKey = Read-Host "$provider API Key girin"
    if ($apiKey) {
        $env:LLM_PROVIDER = $provider
        if ($provider -eq 'gemini') {
            $env:GEMINI_API_KEY = $apiKey
        } elseif ($provider -eq 'deepseek') {
            $env:DEEPSEEK_API_KEY = $apiKey
        } elseif ($provider -eq 'openai') {
            $env:OPENAI_API_KEY = $apiKey
        } elseif ($provider -eq 'glm') {
            $env:GLM_API_KEY = $apiKey
        }
        $env:LLM_API_KEY = $apiKey
        $env:ENABLE_LLM_AUTO_PARSER = 'true'
        # BASLAT.bat ile sonraki acilislarda da gecerli olsun
        $envDosya = Join-Path $root '.env'
        $adlar = 'LLM_PROVIDER', 'LLM_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GLM_API_KEY'
        $satirlar = @()
        if (Test-Path $envDosya) { $satirlar = @(Get-Content $envDosya -Encoding UTF8 | Where-Object { $adlar -notcontains ($_ -split '=')[0].Trim() }) }
        $satirlar += "LLM_PROVIDER=$provider"
        if ($provider -eq 'custom') { $satirlar += "LLM_API_KEY=`"$apiKey`"" } else { $satirlar += "$($provider.ToUpper())_API_KEY=`"$apiKey`"" }
        [IO.File]::WriteAllLines($envDosya, [string[]]$satirlar)
        Write-Host "Anahtar deneniyor..."
        Push-Location $root
        node scripts/llm-dene.js
        $llmTest = $LASTEXITCODE
        Pop-Location
        if ($llmTest -eq 0) {
            Write-Host "[OK] Yapay zeka destegi aktif ($provider)." -ForegroundColor Green
        } else {
            Write-Host "[UYARI] Anahtar denemesi basarisiz; ayar yine de kaydedildi. Faturalar yerel kurallarla okunmaya devam eder." -ForegroundColor Yellow
        }
    } else {
        Write-Host "[UYARI] API Key bos birakildi; LLM Auto-Parser pasif kalacak." -ForegroundColor Yellow
    }
}

# --- 3.6 Günlük yedek ---
Write-Host ""
Write-Host "Gunluk yedek:" -ForegroundColor Cyan
Write-Host "  Veritabani ve belgeler her gun 21:00'de baska bir klasore kopyalanir (son 14 gun tutulur)."
$envDosya = Join-Path $root '.env'
$yedekYeri = $null
if (Test-Path $envDosya) {
    $satir = Get-Content $envDosya -Encoding UTF8 | Where-Object { $_ -match '^\s*BACKUP_DIR\s*=' } | Select-Object -Last 1
    if ($satir) { $yedekYeri = ($satir -split '=', 2)[1].Trim().Trim('"', "'") }
}
if (-not $yedekYeri -and $env:OneDrive) { $yedekYeri = Join-Path $env:OneDrive 'EFaturaArsivYedek' }
if ($yedekYeri) { Write-Host "  Yedek klasoru: $yedekYeri" }
$yedekKur = Read-Host "Gunluk yedek acilsin mi? (E/h)"
if ($yedekKur -ne 'h' -and $yedekKur -ne 'H') {
    if (-not $yedekYeri) {
        Write-Host "  OneDrive bulunamadi. Yedegin baska bir diskte ya da USB bellekte olmasi onerilir."
        $yedekYeri = Read-Host "  Yedek klasoru (orn. E:\EFaturaYedek)"
        if ($yedekYeri) {
            $satirlar = @()
            if (Test-Path $envDosya) { $satirlar = @(Get-Content $envDosya -Encoding UTF8) }
            [IO.File]::WriteAllLines($envDosya, [string[]]($satirlar + "BACKUP_DIR='$yedekYeri'"))
        }
    }
    if ($yedekYeri) {
        Push-Location $root
        try { node scripts/yedek-gorevi-kur.js; $yedekSonuc = $LASTEXITCODE } catch { $yedekSonuc = 1 }
        Pop-Location
        if ($yedekSonuc -eq 0) { Write-Host "[OK] Gunluk yedek acildi: $yedekYeri" -ForegroundColor Green }
        else { Write-Host "[UYARI] Yedek gorevi kurulamadi. Sonra deneyin: npm run gorev:yedek-kur" -ForegroundColor Yellow }
    } else {
        Write-Host "[UYARI] Klasor verilmedi; yedek acilmadi." -ForegroundColor Yellow
    }
}

# --- 4. Kurulum tipi seçimi ---
Write-Host ""
Write-Host "Kurulum tipi secin:"
Write-Host "  [1] Normal kullanim: programi simdi ac (sonra BASLAT.bat ile acarsiniz)"
Write-Host "  [2] Windows servisi olarak kur (bilgisayar acilinca otomatik baslar, agdan erisilebilir)"
Write-Host "  [3] Cikis (yalnizca dosyalari birak)"
$secim = Read-Host "Seciminiz (1/2/3)"

switch ($secim) {
    '1' {
        Write-Host ""
        Write-Host "Sunucu baslatiliyor... Durdurmak icin Ctrl+C." -ForegroundColor Cyan
        Write-Host "Panel tarayicida acilacak: http://localhost:8888"
        Push-Location $root
        node --experimental-sqlite --no-warnings baslat.js --tarayici
        Pop-Location
    }
    '2' {
        # Eski kurulum varsa node-windows yeni ayarlari uygulamaz; once kaldirilmali
        $mevcutServis = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*efaturaarsiv*' -or $_.DisplayName -like '*EFaturaArsiv*' }
        if ($mevcutServis) {
            Write-Host ""
            Write-Host "[UYARI] EFaturaArsivServisi zaten kurulu (durum: $($mevcutServis[0].Status))." -ForegroundColor Yellow
            Write-Host "Ayar degistirmek veya guncellemek icin once kaldirilmasi gerekir."
            $kaldir = Read-Host "Mevcut servis kaldirilip yeni ayarlarla kurulsun mu? (E/h)"
            if ($kaldir -eq 'h' -or $kaldir -eq 'H') {
                Write-Host "Mevcut servis degistirilmedi; kurulum iptal edildi."
                break
            }
            Push-Location $root
            npm run servis:kaldir
            Pop-Location
            Start-Sleep -Seconds 2
            $kalanServis = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*efaturaarsiv*' -or $_.DisplayName -like '*EFaturaArsiv*' }
            if ($kalanServis) {
                Write-Host "[BILGI] Servis baska bir klasorden veya farkli isimle kurulmus olabilir; sc.exe ile dogrudan kaldiriliyor..." -ForegroundColor Yellow
                foreach ($s in $kalanServis) {
                    $sName = $s.Name
                    Start-Process sc.exe -ArgumentList "stop `"$sName`"" -Wait -WindowStyle Hidden -ErrorAction SilentlyContinue
                    Start-Process sc.exe -ArgumentList "delete `"$sName`"" -Verb RunAs -Wait -WindowStyle Hidden -ErrorAction SilentlyContinue
                }
                Start-Sleep -Seconds 2
            }
            $kalanServis = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*efaturaarsiv*' -or $_.DisplayName -like '*EFaturaArsiv*' }
            if ($kalanServis) {
                Write-Host "[HATA] Eski servis kaldirilamadi." -ForegroundColor Red
                exit 1
            }
            Write-Host "[OK] Eski servis kaldirildi." -ForegroundColor Green
        }
        Write-Host ""
        Write-Host "Servis kurum agina acik kurulur (HOST=0.0.0.0)." -ForegroundColor Yellow
        Write-Host "Agdaki diger bilgisayarlar erisebilecegi icin panel parolasi onerilir."
        $parolaIste = Read-Host "Panel parolasi belirlensin mi? (E/h)"
        if ($parolaIste -ne 'h' -and $parolaIste -ne 'H') {
            $env:PANEL_USER = Read-Host "Kullanici adi"
            $env:PANEL_PASS = Read-Host "Parola"
        }
        Write-Host ""
        Write-Host "Gizli yol: belirlenirse panel adresi gizlenir; paneli yalnizca"
        Write-Host "http://<adres>/<gizli-yol> adresini bir kez ziyaret edenler gorebilir."
        $gizliYol = Read-Host "Gizli yol belirleyin (bos birakirsaniz ozellik kapali kalir)"
        if ($gizliYol) { $env:SECRET_PATH = $gizliYol }
        $sadeceYerel = Read-Host "Yalnizca bu bilgisayardan erisim olsun mu? (e/H)"
        if ($sadeceYerel -eq 'e' -or $sadeceYerel -eq 'E') { $env:HOST = '127.0.0.1' }
        Push-Location $root
        npm run servis:kur
        Pop-Location
        if ($LASTEXITCODE -eq 0) {
            Write-Host ""
            Write-Host "[OK] Servis kuruldu. Panel: http://localhost:8888" -ForegroundColor Green
            $ipler = @()
            if ($env:HOST -ne '127.0.0.1') {
                $ipler = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
                    Select-Object -ExpandProperty IPAddress)
                foreach ($ip in $ipler) { Write-Host "Agdaki diger bilgisayarlar: http://${ip}:8888" }
            }
            if ($env:SECRET_PATH) {
                Write-Host "Gizli yol aktif - panele ilk erisim (tarayici basina bir kez):" -ForegroundColor Yellow
                Write-Host "  bu bilgisayardan : http://localhost:8888/$($env:SECRET_PATH)"
                foreach ($ip in $ipler) { Write-Host "  agdaki digerleri : http://${ip}:8888/$($env:SECRET_PATH)" }
                Write-Host "Bu adresleri not edin; ziyaret etmeyen tarayicilar 404 gorur."
            }
            Write-Host "Kaldirmak icin: KALDIR.bat (verilere dokunmaz)"
        } else {
            Write-Host "[HATA] Servis kurulumu basarisiz. Ayrintilar yukarida." -ForegroundColor Red
            exit 1
        }
    }
    default {
        Write-Host ""
        Write-Host "Kurulum tamamlandi (servis kurulmadi)." -ForegroundColor Green
        Write-Host "Baslatmak icin: BASLAT.bat"
    }
}

Write-Host ""
Write-Host "Sonraki adimlar KURULUM.md dosyasinda: toplu ice aktarma, yedek, klasorden otomatik aktarma."
