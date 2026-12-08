# Sürüm yayınlama (bakımcı notu)

## GitHub sürümü

`src-tauri/tauri.conf.json` ve `src-tauri/Cargo.toml` içindeki sürümü artırın, `RELEASE_NOTES`a (ui/main.js) maddeleri ekleyin, commit edip `vX.Y.Z` etiketini gönderin. `.github/workflows/release.yml` Windows, macOS ve Linux kurulumlarını derleyip sürümü yayınlar.

## Otomatik güncelleme nasıl çalışır?

1. Ağdaki herkesi güncellemek için proje klasöründe tek komut yeterlidir (yeni sürüm numarasını siz verirsiniz, mevcuttan büyük olmalı):

   ```powershell
   .\release.cmd -Version 1.4.1
   ```

   (`release.cmd`, Windows'un `.ps1` betik kısıtlamasını yalnızca bu çalıştırma için atlayıp `release.ps1`'i çalıştırır. Betik çalıştırmaya izin verilen bir terminalde doğrudan `.\release.ps1 -Version 1.4.1` de olur.) Komutu çalıştırırken **bu bilgisayardaki Nearby açık olmalıdır** (tepside de olur). Kapalıysa güncelleme, Nearby açılana kadar gelen kutusunda bekler.

   Betik sürüm numarasını `src-tauri/tauri.conf.json` ve `src-tauri/Cargo.toml` içinde günceller, derler ve gizli anahtarla imzalar. Komut, imza anahtarının bulunduğu bilgisayarda çalıştırılmalıdır. `git push` tek başına kimseyi güncellemez.

2. Başka bir şey yapmanız gerekmez. Betik paketi bu bilgisayardaki Nearby'ın gelen kutusuna (`%APPDATA%\io.github.ali0nal.nearby\updates\inbox`) koyar. Nearby imzayı doğrulayıp paketi içe alır, önce kendini günceller, sonra paketi ağa dağıtır. (Paketi elle vermek isterseniz `.nbupdate` dosyasını Nearby penceresine sürükleyin ya da Ayarlar → "Güncelleme paketi yükle".)
3. Her Nearby birkaç saniyede bir yaptığı duyuruda sürümünü ve elindeki paketi bildirir. Daha eski sürümdeki cihazlar paketi indirir, doğrular ve kendileri de dağıtmaya başlar.
4. Paket hazır olduktan yaklaşık 1 dakika sonra, **süren aktarım veya bekleyen istek yoksa** sessizce kurulur. Uygulama birkaç saniyeliğine kapanıp yeniden açılır (tepsideyse tepsiye geri döner). Kullanıcı üstteki çubuktan "Şimdi güncelle" veya "Sonra" (2 saat erteleme) diyebilir.

**Güvenlik:**
- Her paket yayıncının **Ed25519 gizli anahtarıyla** imzalanır. Uygulamada yalnızca açık anahtar bulunur.
- İmzası tutmayan paket indirilmez, dağıtılmaz ve **asla çalıştırılmaz**. İmza, veri indirilmeden önce başlıkta kontrol edilir.
- Sürüm numarası imzaya dahildir. Eski bir paket "yeni" gibi gösterilemez ve daha eski sürüme dönülemez.
- Paketin SHA-256 özeti indirildikten sonra ve kurulumdan hemen önce yeniden doğrulanır. Diskte bozulan paket dağıtılmaz.

> ⚠️ **Gizli anahtar:** `%USERPROFILE%\.nearby-release\update-key.pk8`. Bu dosya depoda **yoktur** ve olmamalıdır. Güvenli bir yere (ör. şifreli USB) yedekleyin. Kaybolursa yeni güncelleme yayınlanamaz; bu durumda herkese elle yeni anahtarlı bir sürüm kurmak gerekir. Başkasının eline geçerse o kişi herkese güncelleme dağıtabilir.

