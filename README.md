<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" alt="">
</p>

<h1 align="center">Nearby</h1>

<p align="center">
  Aynı ağdaki bilgisayarlar arasında internete çıkmadan, şifreli ve hızlı dosya paylaşımı.<br>
  <b>Türkçe</b> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/Ali0NAL/Nearby/releases/latest"><b>İndir</b></a> ·
  Windows · macOS · Linux
</p>

---

Aynı Wi-Fi'a ya da kabloya bağlı bilgisayarlar birbirini kendiliğinden bulur. Dosyayı bir kişinin üzerine bırakırsınız, o onaylar, aktarım başlar. Sunucu yok, hesap yok, internet gerekmez.

## Neler var

**Dosya gönderme**
- Sürükle-bırak; klasörler yapısıyla gider
- Bağlantı koparsa kaldığı yerden devam eder, duraklatılabilir
- Birden fazla kişiye tek seferde gönderme
- Kapalı kişiye bırakılan dosya, o açılınca gider

**Mesajlaşma**
- Kişiye ya da gruba mesaj; yanıt, tepki, sabitleme, arama
- Çevrimdışı kişiye mesaj: açılınca ulaşır

**Birlikte çalışma**
- Ortak klasörler: üyelerin bilgisayarında kendiliğinden eşitlenir
- Oylama
- Ekran paylaşımı (birden fazla izleyici, ekrana çizim)
- 3B görünüm: herkes sanal bir odada, kim kime ne gönderiyor görünür

**Kolaylıklar**
- Hızlı gönderim: hangi programda olursanız olun `Ctrl+Shift+Boşluk`
- Ekran görüntüsü al, üstüne çiz, gönder: `Ctrl+Shift+PrtSc`
- Telefondan ya da telefona dosya (QR kod)
- Ekran kenarı bırakma alanı, Gezgin'de "Nearby ile gönder"
- Haftalık ve yıllık özet, durum (Müsait, Meşgul, Odakta, Dışarıda)
- Türkçe ve İngilizce arayüz

## Kurulum

[Releases](https://github.com/Ali0NAL/Nearby/releases/latest) sayfasından sisteminize uygun dosyayı indirin:

| Sistem | Dosya |
|---|---|
| Windows 10/11 | `Nearby_<sürüm>_x64-setup.exe` |
| macOS | `Nearby_<sürüm>_universal.dmg` |
| Linux | `.deb` ya da `.AppImage` |

İlk açılışta:

- **Windows "bilgisayarınızı korudu" derse:** Kurulum dosyası henüz kod imzalı değil. **Ek bilgi → Yine de çalıştır** deyin.
- **Güvenlik Duvarı sorarsa:** **Özel ağlar** iznini verin; yoksa diğerleri sizi göremez.
- **macOS "geliştirici doğrulanamadı" derse:** Uygulamaya sağ tıklayıp **Aç** deyin.

Gelen dosyalar `İndirilenler/Nearby` klasörüne kaydedilir; Ayarlar'dan değiştirilebilir.

## Güvenlik

- Bağlantılar karşılıklı TLS 1.3 ile şifrelenir. Her cihazın kendi sertifikası vardır; kimlik, sertifika parmak iziyle doğrulanır.
- Her dosyanın özeti iki tarafta da karşılaştırılır; bozulan dosya yeniden gönderilir.
- Var olan dosyaların üzerine yazılmaz, indirme klasörünün dışına dosya yazılamaz.
- Güncellemeler yayıncının dijital imzası doğrulanmadan kurulmaz.
- Mesajlar ve geçmiş yalnızca bu bilgisayarda tutulur. İsteğe bağlı PIN kilidi vardır.

Bir güvenlik açığı bulursanız [SECURITY.md](SECURITY.md)'ye bakın.

## Sorun giderme

| Sorun | Çözüm |
|---|---|
| Diğer bilgisayarlar görünmüyor | İkisinde de Nearby açık mı? Güvenlik Duvarı'nda "Özel ağ" izni var mı? Ağ profili "Ortak" değil "Özel" olmalı. |
| Wi-Fi'daki bilgisayar kablodakileri görmüyor | Modemde "AP/Client isolation" kapalı olmalı. Farklı alt ağlardaysanız **IP ile ekle**'yi kullanın. |
| Aktarım yavaş | Büyük dosyalarda sınır ağdır (gigabit kabloda ~110 MB/sn, Wi-Fi'da daha az). |

## Geliştirme

[Tauri 2](https://tauri.app) uygulaması: arka uç Rust (`src-tauri/`), arayüz derleme adımı gerektirmeyen düz HTML/CSS/JS (`ui/`). Gereken tek şey [Rust](https://rustup.rs); Windows'ta ayrıca Visual Studio C++ Build Tools.

```bash
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri dev     # geliştirme modunda çalıştır
cargo test          # testler
cargo tauri build   # kurulum dosyası
```

Windows'ta kullanıcıya dağıtılan markalı kurulum aracı `installer/` klasöründedir; yukarıdaki NSIS kurulumunu içine gömer:

```bash
cd installer
cargo tauri build --no-bundle   # installer/target/release/nearby-setup.exe
```

Arayüzü tarayıcıda örnek verilerle açmak için: `python -m http.server 5178 --directory ui`

Çeviriler `ui/i18n/` altındadır; nasıl düzeltileceği [ui/i18n/README.md](ui/i18n/README.md)'de.

## Lisans

[GPL-3.0](LICENSE). Kullanabilir, değiştirebilir ve paylaşabilirsiniz; değiştirilmiş sürümü dağıtırsanız kaynak kodunu da aynı lisansla açmanız gerekir. Three.js (MIT) `ui/vendor/` altındadır.

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/rarelabstudios-light.svg">
    <img src="docs/rarelabstudios-dark.svg" height="36" alt="RareLabStudios">
  </picture><br>
  <sub>Nearby, RareLabStudios tarafından geliştirilir.</sub>
</p>
