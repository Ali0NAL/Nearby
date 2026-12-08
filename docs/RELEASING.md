# Sürüm yayınlama (bakımcı notu)

## GitHub sürümü

`src-tauri/tauri.conf.json` ve `src-tauri/Cargo.toml` içindeki sürümü artırın, `RELEASE_NOTES`a (ui/main.js) maddeleri ekleyin, commit edip `vX.Y.Z` etiketini gönderin. `.github/workflows/release.yml` Windows, macOS ve Linux kurulumlarını derler, her platform için imzalı ağ güncelleme paketini (`Nearby-X.Y.Z-<platform>.nbupdate`) üretir ve hepsini sürüme ekleyip yayınlar.

| Platform | Paketin içi | Nasıl kurulur |
| --- | --- | --- |
| `windows-x64` | NSIS `setup.exe` | Sessiz kurulum (`/S`), ardından yeniden açılır |
| `macos-universal` | `Nearby.app`'in `.tar.gz` arşivi | Kurulu `Nearby.app`'in yerine konur (klasöre yazılabilmeli) |
| `linux-x64-appimage` | `.AppImage` | Çalışan AppImage dosyasının yerine konur |
| `linux-x64-deb` | `.deb` | `pkexec dpkg -i` (yönetici parolası sorulur) |

### İmza anahtarı (GitHub secret)

İş akışı paketleri `NEARBY_UPDATE_KEY` adlı depo secret'ındaki anahtarla imzalar. Secret, gizli anahtar dosyasının base64 hâlidir. Bir kez, anahtarın bulunduğu bilgisayarda:

```powershell
gh secret set NEARBY_UPDATE_KEY --body ([Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\.nearby-release\update-key.pk8")))
```

(ya da aynı değeri GitHub'da Settings → Secrets and variables → Actions → New repository secret ile ekleyin.) Secret yoksa sürüm yine yayınlanır ama `.nbupdate` paketleri eksik kalır ve iş akışı uyarı verir. `nearby-release`, anahtar uygulamaya gömülü açık anahtarla eşleşmezse paket üretmez.

## Ağ içi güncelleme nasıl çalışır?

1. **Paket ağa girer.** İnternete bağlı herhangi bir Nearby son yayını GitHub'dan sorar (açılıştan ~1 dakika sonra, sonra 6 saatte bir; Ayarlar → "Yeni sürümü internetten denetle" ile kapatılabilir). Kendi platformunun paketini ve ağda eski sürümde kalmış cihazların platformlarının paketlerini (ağda zaten dağıtılmıyorsa) indirir. Böylece `setup.exe` ile kurulmuş, paketi elinde olmayan bir cihaz da güncellemeyi yayabilir.
2. **Ağda yayılır.** Her Nearby birkaç saniyede bir yaptığı duyuruda sürümünü, platformunu ve elindeki paketleri bildirir. Daha yeni paket gören cihaz kendi platformunun paketini indirir, doğrular ve kendisi de dağıtmaya başlar. İndirmek kurmak değildir.
3. **Kullanıcıya sorulur.** Daha yeni sürümlü bir cihaz ya da paket görülünce üstte "Nearby vX.Y.Z … Güncellemek ister misiniz?" çubuğu çıkar: **Güncelle** paketi (yoksa önce indirir) kurar, uygulama birkaç saniyeliğine yeniden başlar; süren bir aktarım varsa bitmesi beklenir. **Sonra** o sürümü 24 saat önermez (Ayarlar → Güncellemeler'den yine kurulabilir). Onay olmadan hiçbir şey kurulmaz.
4. **Elden teklif.** Kişi kartında, kişi bilinen en yeni sürümden eskiyse **Güncellemeyi gönder** düğmesi çıkar. Gerekirse paket önce ağdan ya da GitHub'dan alınır; karşı tarafa "X size Nearby vX.Y.Z güncellemesini gönderiyor" teklifi gider ve kabul ederse paket doğrudan gönderenden indirilip kurulur.

**1.1.0 ve öncesi:** Bu sürümler yalnızca Windows paketini tanır ve onu (eskiden olduğu gibi) onay sormadan kurar. Windows paketi aynı imza biçimiyle üretildiği için yeni cihazların dağıttığı paket onlara da ulaşır; "Güncellemeyi gönder" bu cihazlar için paketin ağda dağıtılmasını sağlar.

### İnternetsiz dağıtım (yerel betik)

İnternete çıkmayan bir ağa ya da yayından önce dağıtmak için proje klasöründe (imza anahtarının bulunduğu bilgisayarda):

```powershell
.\release.cmd -Version 1.4.1
```

(`release.cmd`, Windows'un `.ps1` betik kısıtlamasını yalnızca bu çalıştırma için atlayıp `release.ps1`'i çalıştırır.) Betik sürümü `tauri.conf.json` ve `Cargo.toml`'da günceller, testleri çalıştırır, derler ve `release\Nearby-X.Y.Z-windows-x64.nbupdate` paketini üretip bu bilgisayardaki Nearby'ın gelen kutusuna (`%APPDATA%\io.github.ali0nal.nearby\updates\inbox`) koyar. Nearby imzayı doğrulayıp paketi içe alır ve ağa dağıtır. Paketi elle vermek için `.nbupdate` dosyasını Nearby penceresine sürükleyin ya da Ayarlar → "Güncelleme paketi yükle". `git push` tek başına kimseyi güncellemez.

**Güvenlik:**
- Her paket yayıncının **Ed25519 gizli anahtarıyla** imzalanır. Uygulamada yalnızca açık anahtar bulunur.
- Sürüm numarası ve platform imzaya dahildir. Eski bir paket "yeni" gibi gösterilemez, daha eski sürüme dönülemez, bir platformun paketi başka bir platformunki gibi sunulamaz.
- İmzası tutmayan paket indirilmez, dağıtılmaz ve **asla çalıştırılmaz**. İmza, ister eşten ister GitHub'dan gelsin, veri indirilmeden önce başlıkta kontrol edilir.
- Paketin SHA-256 özeti indirildikten sonra ve kurulumdan hemen önce yeniden doğrulanır. Diskte bozulan paket dağıtılmaz.
- "Güncellemeyi gönder" yalnızca teklif gönderir; kurulum alıcının onayıyla ve yine imza doğrulamasıyla yapılır. Engellenen kişilerin teklifleri reddedilir.

> ⚠️ **Gizli anahtar:** `%USERPROFILE%\.nearby-release\update-key.pk8` ve `NEARBY_UPDATE_KEY` secret'ı. Dosya depoda **yoktur** ve olmamalıdır. Güvenli bir yere (ör. şifreli USB) yedekleyin. Kaybolursa yeni güncelleme yayınlanamaz; bu durumda herkese elle yeni anahtarlı bir sürüm kurmak gerekir. Başkasının eline geçerse o kişi herkese güncelleme dağıtabilir: secret'a erişimi olan herkes (depo yöneticileri, iş akışını değiştirebilenler) bu riske dahildir.
