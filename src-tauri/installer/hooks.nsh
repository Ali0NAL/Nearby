; Nearby kurulum kancaları (tauri.conf.json > bundle > windows > nsis > installerHooks)
;
; Uygulama kendi çalışırken kullanıcı kayıt defterine (HKCU) "Nearby ile gönder" sağ tık menüsünü,
; Gönder menüsü kısayolunu ve oturum açılışında başlatma kaydını yazar (src/shell.rs).
; Kaldırırken bunlar geride kalmasın diye burada temizlenir. Güncelleme sırasında (/UPDATE)
; eski sürüm kaldırılıp yenisi kurulduğu için kayıtlara dokunulmaz.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\*\shell\NearbySend"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\NearbySend"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Nearby"
    Delete "$APPDATA\Microsoft\Windows\SendTo\Nearby.lnk"
  ${EndIf}
!macroend
