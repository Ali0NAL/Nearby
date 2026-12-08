# Nearby yayın betiği — ağdaki tüm bilgisayarları güncellemek için tek komut
#
# Kullanım (proje klasöründe):
#   .\release.ps1 -Version 1.4.0     Sürümü 1.4.0 yapar, derler, imzalar ve ağa dağıtır
#   .\release.ps1                    Dosyalardaki mevcut sürümle derler ve dağıtır
#
# Yaptıkları:
# 1. (-Version verilirse) sürüm numarasını tauri.conf.json, Cargo.toml ve installer\Cargo.toml'da günceller
# 2. NSIS kurulumunu derler ve gizli anahtarla imzalı güncelleme paketini üretir
# 3. NSIS kurulumunu gömen markalı kurulum aracını (installer\) derler
# 4. Markalı kurulumu ve güncelleme paketini .\release\ klasörüne koyar
# 5. Paketi bu bilgisayardaki Nearby'a verir. Nearby paketi ağdaki herkese dağıtır; her
#    bilgisayarda "Güncelle / Sonra" önerisi çıkar, kullanıcı onaylayınca kurulur.
#
# Not: GitHub'da vX.Y.Z etiketiyle yayınlanan sürümün paketlerini (tüm platformlar) iş akışı
# zaten imzalar; internete bağlı bir Nearby onları alıp ağa yayar. Bu betik yalnızca Windows
# paketini, internetsiz ya da yayın öncesi dağıtım için üretir.
#    O an kapalı olan bilgisayarlar açılınca güncellemeyi alır.

param(
    [string]$Version,
    [string]$Key = "$env:USERPROFILE\.nearby-release\update-key.pk8"
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
$confPath = "$root\src-tauri\tauri.conf.json"
$cargoPath = "$root\src-tauri\Cargo.toml"
$setupCargoPath = "$root\installer\Cargo.toml"
$cargoVersionRegex = '(?m)^version\s*=\s*"([^"]+)"'

$confVersion = (Get-Content $confPath -Raw -Encoding UTF8 | ConvertFrom-Json).version
$cargoVersion = ([regex]::Match((Get-Content $cargoPath -Raw -Encoding UTF8), $cargoVersionRegex)).Groups[1].Value
if ($confVersion -ne $cargoVersion) {
    throw "Sürüm uyuşmuyor: tauri.conf.json=$confVersion, Cargo.toml=$cargoVersion"
}
if (-not (Test-Path $Key)) {
    throw "İmza anahtarı bulunamadı: $Key"
}

if ($Version) {
    # Yalnızca X.Y.Z biçiminde ve mevcuttan büyük sürüm kabul edilir (uygulama eski sürümü kurmaz).
    if ($Version -notmatch '^\d+\.\d+\.\d+$') {
        throw "Sürüm X.Y.Z biçiminde olmalı (ör. 1.4.0), verilen: $Version"
    }
    if ([version]$Version -le [version]$confVersion) {
        throw "Yeni sürüm ($Version) mevcut sürümden ($confVersion) büyük olmalı"
    }
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $conf = [IO.File]::ReadAllText($confPath)
    $conf = [regex]::Replace($conf, '"version"\s*:\s*"[^"]+"', "`"version`": `"$Version`"", 1)
    [IO.File]::WriteAllText($confPath, $conf, $utf8)
    $cargo = [IO.File]::ReadAllText($cargoPath)
    $cargo = ([regex]$cargoVersionRegex).Replace($cargo, "version = `"$Version`"", 1)
    [IO.File]::WriteAllText($cargoPath, $cargo, $utf8)
    $setupCargo = [IO.File]::ReadAllText($setupCargoPath)
    $setupCargo = ([regex]$cargoVersionRegex).Replace($setupCargo, "version = `"$Version`"", 1)
    [IO.File]::WriteAllText($setupCargoPath, $setupCargo, $utf8)
    Write-Host "Sürüm $confVersion -> $Version yapıldı (tauri.conf.json, Cargo.toml, installer\Cargo.toml)" -ForegroundColor Cyan
    $confVersion = $Version
}
$version = $confVersion
Write-Host "Nearby $version derleniyor..." -ForegroundColor Cyan

Push-Location "$root\src-tauri"
# cargo bilgi mesajlarını stderr'e yazar; PowerShell 5.1 bunları hata sanmasın, çıkış koduna bakıyoruz.
$ErrorActionPreference = 'Continue'
try {
    # Önce birim testleri: biri kırılırsa sürüm paketlenmez.
    cargo test
    if ($LASTEXITCODE) { throw "Testler başarısız" }
    cargo tauri build
    if ($LASTEXITCODE) { throw "Derleme başarısız" }
    cargo build --release --bin nearby-release
    if ($LASTEXITCODE) { throw "nearby-release derlenemedi" }

    $setup = "target\release\bundle\nsis\Nearby_${version}_x64-setup.exe"
    $out = Join-Path $root "release"
    New-Item -ItemType Directory -Force $out | Out-Null
    $pkg = Join-Path $out "Nearby-$version-windows-x64.nbupdate"
    .\target\release\nearby-release.exe package $setup $version $Key $pkg windows-x64
    if ($LASTEXITCODE) { throw "Paketleme başarısız" }
}
finally {
    Pop-Location
}

# Markalı kurulum aracı: az önce derlenen NSIS kurulumunu içine gömer (installer\build.rs).
# Kullanıcıya dağıtılan kurulum budur; ağ güncellemesi yine NSIS kurulumunu sessizce çalıştırır.
Push-Location "$root\installer"
$ErrorActionPreference = 'Continue'
try {
    cargo tauri build --no-bundle
    if ($LASTEXITCODE) { throw "Kurulum aracı derlenemedi" }
    Copy-Item "target\release\nearby-setup.exe" (Join-Path $out "Nearby_${version}_x64-setup.exe") -Force
}
finally {
    Pop-Location
    $ErrorActionPreference = 'Stop'
}

# Paketi bu bilgisayardaki Nearby'ın gelen kutusuna koy: uygulama imzayı doğrulayıp içe alır,
# paketi ağdaki herkese dağıtır (kurulum her cihazda kullanıcı onayıyla). Elle sürüklemeye gerek kalmaz.
$appData = Join-Path $env:APPDATA "io.github.ali0nal.nearby"
if (Test-Path $appData) {
    $inbox = Join-Path $appData "updates\inbox"
    New-Item -ItemType Directory -Force $inbox | Out-Null
    Copy-Item $pkg $inbox -Force
    Write-Host ""
    Write-Host "Paket Nearby'a verildi ve ağdaki Nearby'lara yayılıyor. Her cihazda (bu bilgisayar dahil)" -ForegroundColor Green
    Write-Host "'Güncelle / Sonra' önerisi çıkar; kurulum kullanıcı onaylayınca yapılır." -ForegroundColor Green
    Write-Host "Kimin güncellendiğini cihaz kartlarındaki sürüm numarasından görebilirsiniz."
} else {
    Write-Host ""
    Write-Host "Bu bilgisayarda Nearby kurulu değil: paketi dağıtmak için" -ForegroundColor Yellow
    Write-Host "release\Nearby-$version-windows-x64.nbupdate dosyasını bir Nearby penceresine sürükleyin." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Dosyalar:" -ForegroundColor Green
Write-Host "  Elle kurulum (eski sürümler / yeni bilgisayar): release\Nearby_${version}_x64-setup.exe"
Write-Host "  Ağ güncellemesi                             : release\Nearby-$version-windows-x64.nbupdate"
