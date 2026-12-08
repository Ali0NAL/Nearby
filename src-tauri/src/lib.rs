mod applock;
mod chat;
mod clipboard;
mod config;
mod discovery;
mod i18n;
mod node;
mod pipeline;
mod protocol;
mod resume;
mod shell;
mod store;
mod tls;
pub mod update;

use chat::{ChatMessage, ConversationSummary};
use config::Settings;
use i18n::l;
use tauri_plugin_notification::NotificationExt;
use node::{Decision, Emitter, Node, Peer, Transfer, UpdateStatus};
use protocol::{DeviceInfo, DEFAULT_PORT};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter as _, Manager, RunEvent, State, WindowEvent};

type NodeState<'a> = State<'a, Arc<Node>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    device: DeviceInfo,
    ips: Vec<String>,
    settings: Settings,
    peers: Vec<Peer>,
    transfers: Vec<Transfer>,
    conversations: Vec<ConversationSummary>,
    update: UpdateStatus,
    avatars: std::collections::HashMap<String, String>,
    shares: Vec<ShareSummary>,
    polls: Vec<PollView>,
}

// async: ana iş parçacığında (pencere) çalışmasın; liste hesaplanırken arayüz donmasın.
#[tauri::command]
async fn get_snapshot(node: NodeState<'_>) -> Result<Snapshot, String> {
    Ok(snapshot_of(&node))
}

fn snapshot_of(node: &Node) -> Snapshot {
    Snapshot {
        device: node.device_info(),
        ips: discovery::local_ips(),
        settings: node.settings(),
        peers: node.peers(),
        transfers: node.transfers(),
        conversations: node.chat_summaries(),
        update: node.update_status(),
        avatars: node.avatars(),
        shares: node.share_list(),
        polls: node.poll_list(),
    }
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    node: NodeState,
    device_name: Option<String>,
    download_dir: Option<String>,
    close_to_tray: Option<bool>,
    onboarded: Option<bool>,
    compress: Option<bool>,
    speed_limit_mb: Option<u32>,
    shell_menu: Option<bool>,
    theme: Option<String>,
    appearance: Option<String>,
    lock_minutes: Option<u32>,
    seat: Option<u8>,
    work_avatar: Option<u8>,
    hotkeys: Option<bool>,
    autostart: Option<bool>,
    update_online: Option<bool>,
) -> Result<Settings, String> {
    if let Some(name) = &device_name {
        if name.trim().is_empty() {
            return Err("Cihaz adı boş olamaz".into());
        }
    }
    if let Some(dir) = &download_dir {
        std::fs::create_dir_all(dir).map_err(|e| format!("Klasör kullanılamıyor: {e}"))?;
    }
    Ok(node.update_settings(|s| {
        if let Some(v) = device_name {
            s.device_name = v.trim().chars().take(40).collect();
        }
        if let Some(v) = download_dir {
            s.download_dir = v;
        }
        if let Some(v) = close_to_tray {
            s.close_to_tray = v;
        }
        if let Some(v) = onboarded {
            s.onboarded = v;
        }
        if let Some(v) = compress {
            s.compress = v;
        }
        if let Some(v) = speed_limit_mb {
            s.speed_limit_mb = v.min(10_000);
        }
        if let Some(v) = theme.filter(|t| THEMES.contains(&t.as_str())) {
            s.theme = v;
        }
        if let Some(v) = appearance.filter(|a| ["system", "light", "dark"].contains(&a.as_str())) {
            s.appearance = v;
        }
        if let Some(v) = lock_minutes {
            s.lock_minutes = v.min(24 * 60);
        }
        if let Some(v) = seat {
            s.seat = if v > protocol::MAX_SEAT { 0 } else { v };
        }
        if let Some(v) = work_avatar {
            s.work_avatar = if v > protocol::WORK_AVATARS { 0 } else { v };
        }
        if let Some(v) = update_online {
            s.update_online = v;
        }
        if let Some(v) = hotkeys {
            s.hotkeys = v;
            apply_hotkeys(&app, v);
        }
        if let Some(v) = autostart {
            s.autostart = v;
            std::thread::spawn(move || shell::apply_autostart(v));
        }
        if let Some(v) = shell_menu {
            s.shell_menu = v;
            std::thread::spawn(move || shell::apply(v));
        }
    }))
}

const THEMES: [&str; 6] = ["mor", "okyanus", "orman", "gunbatimi", "gul", "grafit"];

// ───────────────────────────── Uygulama kilidi ─────────────────────────────

type LockState<'a> = State<'a, Arc<applock::AppLock>>;

#[tauri::command]
fn lock_state(lock: LockState) -> applock::LockState {
    lock.state()
}

#[tauri::command]
fn unlock_app(lock: LockState, pin: String) -> Result<(), String> {
    lock.unlock(&pin)
}

#[tauri::command]
fn lock_app(lock: LockState) -> Result<(), String> {
    lock.lock()
}

/// PIN belirler, değiştirir ya da (`pin` boşsa) kaldırır.
#[tauri::command]
fn set_app_pin(lock: LockState, pin: Option<String>, current: Option<String>) -> Result<applock::LockState, String> {
    lock.set_pin(pin.as_deref(), current.as_deref())?;
    Ok(lock.state())
}

/// "PIN'imi unuttum": mesajlar ve aktarım geçmişi silinir, PIN kaldırılır.
#[tauri::command]
fn forget_pin(lock: LockState, node: NodeState) -> applock::LockState {
    node.wipe_private_data();
    lock.forget();
    lock.state()
}

/// async: senkron Tauri komutları tokio çalışma ortamının dışında (ana iş parçacığında) çalışır;
/// `send_typing` arka planda görev başlattığı için orada panikler ve uygulama kapanırdı.
#[tauri::command]
async fn send_typing(node: NodeState<'_>, key: String) -> Result<(), String> {
    node.inner().send_typing(&key);
    Ok(())
}

// ───────────────────────────── Durum ve sohbet olayları ─────────────────────────────
// Arka planda görev başlatanlar `async`: Tokio çalışma ortamında çalışmaları gerekir.

#[tauri::command]
fn set_status(node: NodeState, status: String) -> Result<Settings, String> {
    node.set_status(&status)
}

#[tauri::command]
async fn chat_react(node: NodeState<'_>, key: String, id: String, emoji: String) -> Result<ChatMessage, String> {
    node.inner().chat_react(&key, &id, &emoji)
}

/// Mesajı sohbette sabitle / sabitlemeyi kaldır (sohbetteki herkese gider).
#[tauri::command]
async fn chat_pin(node: NodeState<'_>, key: String, id: String, on: bool) -> Result<ChatMessage, String> {
    node.inner().chat_pin(&key, &id, on)
}

/// Tüm sohbetlerde arama.
#[tauri::command]
async fn chat_search(node: NodeState<'_>, query: String) -> Result<Vec<chat::SearchHit>, String> {
    Ok(node.inner().chat_search(&query))
}

#[tauri::command]
async fn chat_edit(node: NodeState<'_>, key: String, id: String, text: String) -> Result<ChatMessage, String> {
    node.inner().chat_edit(&key, &id, &text)
}

#[tauri::command]
async fn chat_delete(node: NodeState<'_>, key: String, id: String) -> Result<ChatMessage, String> {
    node.inner().chat_delete(&key, &id)
}

/// Sanal ofis: bir kişiye "koltuğunu bana bırak" isteği gönderir.
#[tauri::command]
async fn seat_request(node: NodeState<'_>, fingerprint: String, seat: u8) -> Result<(), String> {
    node.inner().seat_request(&fingerprint, seat)
}

/// Koltuk isteğine yanıt (kabul/ret).
#[tauri::command]
async fn seat_reply(node: NodeState<'_>, fingerprint: String, seat: u8, ok: bool) -> Result<(), String> {
    node.inner().seat_reply(&fingerprint, seat, ok)
}

/// Çevrimdışı kişiye dosya bırakır (çevrimiçi olunca gider).
#[tauri::command]
async fn chat_queue_files(node: NodeState<'_>, fingerprint: String, name: String, paths: Vec<String>) -> Result<(), String> {
    node.inner().chat_queue_files(&fingerprint, &name, paths).await
}

// ───────────────────────────── Ekran görüntüsü ─────────────────────────────

/// Ekran alıntısı aracını açar; seçilen alanı PNG olarak döndürür ve pencereyi öne getirir.
#[tauri::command]
async fn screen_clip(app: AppHandle, node: NodeState<'_>) -> Result<tauri::ipc::Response, String> {
    let png = node.inner().screen_clip().await;
    show_main(&app);
    Ok(tauri::ipc::Response::new(png?))
}

#[tauri::command]
fn screen_clip_cancel(node: NodeState) {
    node.screen_clip_cancel();
}

/// Üzerine çizilmiş resmi gönderir. Gövde ham PNG; hedef başlıklarda:
/// `x-key` (sohbet anahtarı) ya da `x-peers` (virgülle ayrılmış cihaz kimlikleri), `x-stamp`.
#[tauri::command]
async fn send_png(node: NodeState<'_>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("Resim verisi yok".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let key = header("x-key");
    let peers: Vec<String> = header("x-peers").split(',').filter(|s| !s.is_empty()).map(str::to_string).collect();
    let stamp = header("x-stamp");
    node.inner().send_png(data, (!key.is_empty()).then_some(key.as_str()), &peers, &stamp).await
}

// ───────────────────────────── Ekran paylaşımı ─────────────────────────────

#[tauri::command]
async fn screen_share_start(node: NodeState<'_>, key: String) -> Result<String, String> {
    node.inner().screen_share_start(&key)
}

/// Ekranı seçilen kişilerle paylaşır (üst çubuktaki "Ekranı paylaş").
#[tauri::command]
async fn screen_share_with(node: NodeState<'_>, fingerprints: Vec<String>) -> Result<String, String> {
    node.inner().screen_share_with(&fingerprints)
}

#[tauri::command]
async fn screen_share_stop(node: NodeState<'_>) -> Result<(), String> {
    node.inner().screen_share_stop();
    Ok(())
}

/// Paylaşımı izler: kareler (JPEG) kanaldan ham bayt olarak gelir; ilk mesaj boyutlardır.
/// Paylaşım bitince ya da izleme durdurulunca döner.
#[tauri::command]
async fn screen_watch(
    node: NodeState<'_>,
    session: String,
    on_frame: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) -> Result<(), String> {
    let start_channel = on_frame.clone();
    node.inner()
        .screen_watch(
            &session,
            move |w, h, ink| {
                let _ = start_channel.send(tauri::ipc::InvokeResponseBody::Json(format!("{{\"width\":{w},\"height\":{h},\"ink\":{ink}}}")));
            },
            move |jpeg| on_frame.send(tauri::ipc::InvokeResponseBody::Raw(jpeg)).is_ok(),
        )
        .await
}

#[tauri::command]
fn screen_watch_stop(node: NodeState, session: String) {
    node.screen_watch_stop(&session);
}

/// İzlenen ekrana çizim (noktalar 0–10000 ekran oranı).
#[tauri::command]
fn screen_ink(node: NodeState, session: String, stroke: u32, color: u8, points: Vec<[u16; 2]>, end: bool, clear: bool) -> Result<(), String> {
    node.screen_ink(&session, stroke, color, points, end, clear)
}

/// Paylaşan tarafta izleyicilerin çizimlerini gösteren şeffaf, tıklamaları geçiren katman
/// (paylaşılan ana ekranın tamamını kaplar). Paylaşım bitince kapanır.
/// Pencere ayrı bir iş parçacığında açılır: olay akışını (ve ağ görevini) bekletmez; aynı anda
/// gelen çizim olayları ikinci bir pencere açmaya çalışmaz.
fn ensure_ink_overlay(app: &AppHandle) {
    static OPENING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering;
    if app.get_webview_window("ink").is_some() || OPENING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        build_ink_overlay(&app);
        OPENING.store(false, Ordering::Release);
    });
}

fn build_ink_overlay(app: &AppHandle) {
    if app.get_webview_window("ink").is_some() {
        return;
    }
    let Some(mon) = app.primary_monitor().ok().flatten() else { return };
    let built = tauri::WebviewWindowBuilder::new(app, "ink", tauri::WebviewUrl::App("ink.html".into()))
        .title(l("Nearby çizim katmanı", "Nearby drawing layer"))
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .shadow(false)
        .visible(false)
        .build();
    if let Ok(w) = built {
        let _ = w.set_position(*mon.position());
        let _ = w.set_size(*mon.size());
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.show();
    }
}

fn close_ink_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("ink") {
        let _ = w.close();
    }
}

#[tauri::command]
fn screen_dismiss(node: NodeState, session: String) {
    node.screen_dismiss(&session);
}

// ───────────────────────────── Telefon ─────────────────────────────

#[tauri::command]
async fn phone_start(node: NodeState<'_>) -> Result<serde_json::Value, String> {
    node.inner().phone_start().await
}

#[tauri::command]
fn phone_stop(node: NodeState) {
    node.phone_stop();
}

#[tauri::command]
fn phone_offer(node: NodeState, paths: Vec<String>) -> Result<serde_json::Value, String> {
    node.phone_offer(paths)
}

#[tauri::command]
fn phone_unoffer(node: NodeState, index: usize) -> serde_json::Value {
    node.phone_unoffer(index)
}

/// Pencereyi öne getirir (kısayolla açılan hızlı gönderim için).
#[tauri::command]
fn show_window(app: AppHandle) {
    show_main(&app);
}

// ───────────────────────────── Ekran kenarı bırakma alanı ─────────────────────────────
// Ana ekranın kenarında ince, her zaman üstte duran bir şerit ("dock" penceresi). Üstüne dosya
// sürüklenince genişleyip kişileri gösterir; bir kişinin üstüne bırakılan dosyalar ona gider.

/// Şeridin hangi kenarda olduğu ("left" / "right").
static DOCK_SIDE: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
const DOCK_THIN: f64 = 14.0;
const DOCK_THIN_H: f64 = 150.0;
const DOCK_WIDE: f64 = 330.0;
const DOCK_WIDE_H: f64 = 480.0;

/// Şeridi yerleştirir: kapalıyken ince tutamak, açıkken kişi paneli (mantıksal piksel).
fn place_dock(app: &AppHandle, open: bool) {
    let Some(w) = app.get_webview_window("dock") else { return };
    let Some(mon) = app.primary_monitor().ok().flatten() else { return };
    let scale = mon.scale_factor();
    let (mx, my) = (mon.position().x as f64, mon.position().y as f64);
    let (mw, mh) = (mon.size().width as f64, mon.size().height as f64);
    let (lw, lh) = if open { (DOCK_WIDE, DOCK_WIDE_H.min(mh / scale - 40.0)) } else { (DOCK_THIN, DOCK_THIN_H) };
    let (pw, ph) = (lw * scale, lh * scale);
    let right = DOCK_SIDE.lock().unwrap().as_str() == "right";
    let x = if right { mx + mw - pw } else { mx };
    // Tutamak ekranın yaklaşık %40 yüksekliğinde; panel aynı merkezde açılır.
    let cy = my + mh * 0.4;
    let y = (cy - ph / 2.0).clamp(my, my + mh - ph);
    let _ = w.set_size(tauri::PhysicalSize::new(pw.round() as u32, ph.round() as u32));
    let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// Bırakma alanını açar/kapatır ya da kenarını değiştirir (ayar arayüzde tutulur).
/// `async`: Windows'ta senkron komut ana iş parçacığında çalışır ve orada pencere oluşturmak
/// kilitlenir (pencere görünmez kalır, IPC durur). Bkz. wry#583.
#[tauri::command]
async fn dock_set(app: AppHandle, enabled: bool, side: String) {
    *DOCK_SIDE.lock().unwrap() = if side == "right" { "right".into() } else { "left".into() };
    if !enabled || cfg!(target_os = "linux") {
        if let Some(w) = app.get_webview_window("dock") {
            let _ = w.close();
        }
        return;
    }
    if app.get_webview_window("dock").is_none() {
        let built = tauri::WebviewWindowBuilder::new(&app, "dock", tauri::WebviewUrl::App("dock.html".into()))
            .title(l("Nearby bırakma alanı", "Nearby drop zone"))
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .shadow(false)
            .visible(false)
            .build();
        if built.is_err() {
            return;
        }
    }
    place_dock(&app, false);
    if let Some(w) = app.get_webview_window("dock") {
        let _ = w.show();
    }
}

/// Sürükleme şeridin üstüne gelince panel açılır, çıkınca / bırakınca kapanır.
#[tauri::command]
fn dock_expand(app: AppHandle, open: bool) {
    place_dock(&app, open);
    // Boyut değişince tarayıcı yeni iç pencere açabilir: hedefleri tamamla (zaten olanlara dokunmaz).
    dock_ready(app);
}

/// Çubuk sayfası yüklenince (dock.js) çağrılır: sürükleme hedeflerini tamamlar.
#[tauri::command]
fn dock_ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("dock") {
        let w2 = w.clone();
        let _ = w.run_on_main_thread(move || fix_drop_targets(&w2));
    }
}

/// Windows: wry sürükle-bırak hedefini yalnızca pencere oluşturulduğu anda var olan iç pencerelere
/// kaydeder. Sonradan açılan pencerede tarayıcının asıl (imlecin altındaki) iç penceresi daha
/// oluşmamış olur ve Windows sürüklemeyi oraya teslim edemez: şerit hiç açılmaz. Sayfa yüklenince
/// wry'nin hedefi, hedefi olmayan iç pencerelere de kaydedilir (ana pencerede bunlar zaten kayıtlı).
#[cfg(windows)]
fn fix_drop_targets(w: &tauri::WebviewWindow) {
    use windows_sys::Win32::{
        Foundation::{BOOL, HWND, LPARAM},
        System::Ole::RegisterDragDrop,
        UI::WindowsAndMessaging::{EnumChildWindows, GetPropW},
    };
    unsafe extern "system" fn collect(h: HWND, l: LPARAM) -> BOOL {
        unsafe { (*(l as *mut Vec<HWND>)).push(h) };
        1
    }
    let Ok(root) = w.hwnd() else { return };
    let mut kids: Vec<HWND> = Vec::new();
    unsafe { EnumChildWindows(root.0 as HWND, Some(collect), &mut kids as *mut Vec<HWND> as LPARAM) };
    let prop: Vec<u16> = "OleDropTargetInterface\0".encode_utf16().collect();
    let has = |h: HWND| !unsafe { GetPropW(h, prop.as_ptr()) }.is_null();
    let Some(target) = kids.iter().copied().find(|h| has(*h)).map(|h| unsafe { GetPropW(h, prop.as_ptr()) }) else { return };
    for h in kids.into_iter().filter(|h| !has(*h)) {
        let _ = unsafe { RegisterDragDrop(h, target) };
    }
}

#[cfg(not(windows))]
fn fix_drop_targets(_w: &tauri::WebviewWindow) {}

/// Panelde kişi seçmeden bırakılan dosyalar: ana pencerede "kime gönderilsin?" sorulur.
#[tauri::command]
fn dock_to_main(app: AppHandle, paths: Vec<String>) {
    show_main(&app);
    queue_send(&app, paths);
}

/// Windows: Ctrl+Shift+Boşluk. macOS: ⌘⇧Boşluk.
fn quick_send_shortcut() -> tauri_plugin_global_shortcut::Shortcut {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    #[cfg(target_os = "macos")]
    let m = Modifiers::SUPER | Modifiers::SHIFT;
    #[cfg(not(target_os = "macos"))]
    let m = Modifiers::CONTROL | Modifiers::SHIFT;
    Shortcut::new(Some(m), Code::Space)
}

/// Windows: Ctrl+Shift+PrtSc. macOS: ⌘⇧2 (Mac klavyesinde PrtSc yok; sistemin ⌘⇧3/4/5'inin yanında).
fn quick_shot_shortcut() -> tauri_plugin_global_shortcut::Shortcut {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    #[cfg(target_os = "macos")]
    return Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::Digit2);
    #[cfg(not(target_os = "macos"))]
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::PrintScreen)
}

/// Genel kısayolları kaydeder ya da kaldırır. Başka bir program aynı kısayolu tutuyorsa
/// (ör. aynı bilgisayarda ikinci Nearby) sessizce atlanır.
fn apply_hotkeys(app: &AppHandle, on: bool) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let gs = app.global_shortcut();
    for sc in [quick_send_shortcut(), quick_shot_shortcut()] {
        let result = if on {
            if gs.is_registered(sc) {
                Ok(())
            } else {
                gs.register(sc)
            }
        } else if gs.is_registered(sc) {
            gs.unregister(sc)
        } else {
            Ok(())
        };
        if let Err(e) = result {
            eprintln!("[nearby] kısayol {sc:?}: {e}");
        }
    }
}

/// "Odakta" durumunda mı? (Bildirimler susar.)
/// Pencereyi gösterir, simge durumundan çıkarır ve öne getirmeye çalışır.
fn bring_to_front(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));
    }
}

fn do_not_disturb(app: &AppHandle) -> bool {
    app.try_state::<Arc<Node>>().is_some_and(|n| n.do_not_disturb())
}

// ───────────────────────────── Gezgin'den gönderme ─────────────────────────────

/// Gezgin'den ("Nearby ile gönder") gelen yollar. Çoklu seçimde Windows komutu her öğe
/// için ayrı çalıştırır; kısa süre içinde gelenler tek gönderimde toplanır.
#[derive(Default)]
struct SendInbox {
    paths: Mutex<Vec<String>>,
    generation: std::sync::atomic::AtomicU64,
}

const SEND_BATCH_WINDOW: Duration = Duration::from_millis(700);

fn queue_send(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let Some(inbox) = app.try_state::<SendInbox>() else { return };
    {
        let mut list = inbox.paths.lock().unwrap();
        for p in paths {
            if !list.contains(&p) {
                list.push(p);
            }
        }
    }
    let gen = inbox.generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SEND_BATCH_WINDOW).await;
        let Some(inbox) = app.try_state::<SendInbox>() else { return };
        if inbox.generation.load(std::sync::atomic::Ordering::SeqCst) == gen {
            show_main(&app);
            let _ = app.emit("send-request", ());
        }
    });
}

/// Arayüz, Gezgin'den gelen yolları alır (ve kuyruğu boşaltır).
#[tauri::command]
fn take_pending_send(inbox: State<SendInbox>) -> Vec<String> {
    std::mem::take(&mut *inbox.paths.lock().unwrap())
}

/// Grup sohbetine dosya/klasör gönderir.
#[tauri::command]
async fn group_send_files(node: NodeState<'_>, key: String, paths: Vec<String>) -> Result<ChatMessage, String> {
    node.inner().group_send_files(&key, paths).await
}

#[tauri::command]
async fn send_paths(node: NodeState<'_>, peer_ids: Vec<String>, paths: Vec<String>) -> Result<Vec<String>, String> {
    node.inner().send_paths(&peer_ids, paths).await
}

#[tauri::command]
fn chat_conversations(node: NodeState) -> Vec<ConversationSummary> {
    node.chat_summaries()
}

#[tauri::command]
fn chat_history(node: NodeState, fingerprint: String) -> Vec<ChatMessage> {
    node.chat_history(&fingerprint)
}

#[tauri::command]
async fn chat_send(node: NodeState<'_>, peer_id: String, text: String, reply_to: Option<String>) -> Result<ChatMessage, String> {
    node.inner().chat_send(&peer_id, &text, reply_to.as_deref())
}

/// Kişiye (parmak iziyle) mesaj: çevrimdışıysa saklanır, çevrimiçi olunca iletilir.
#[tauri::command]
async fn chat_send_to(node: NodeState<'_>, fingerprint: String, name: String, text: String, reply_to: Option<String>) -> Result<ChatMessage, String> {
    node.inner().chat_send_to(&fingerprint, &name, &text, reply_to.as_deref())
}

#[tauri::command]
async fn chat_retry(node: NodeState<'_>, fingerprint: String, id: String) -> Result<(), String> {
    node.inner().chat_retry(&fingerprint, &id)
}

#[tauri::command]
fn chat_mark_read(node: NodeState, fingerprint: String) {
    node.chat_mark_read(&fingerprint);
}

#[tauri::command]
fn chat_clear(node: NodeState, fingerprint: String) {
    node.chat_clear(&fingerprint);
}

// ───────────── Ortak klasörler ─────────────

use node::share::{ShareFileView, ShareSummary};

#[tauri::command]
fn share_list(node: NodeState) -> Vec<ShareSummary> {
    node.share_list()
}

#[tauri::command]
fn share_files(node: NodeState, id: String) -> Result<Vec<ShareFileView>, String> {
    node.share_files(&id)
}

#[tauri::command]
async fn share_create(node: NodeState<'_>, name: String, members: Vec<String>, password: Option<String>) -> Result<ShareSummary, String> {
    node.inner().share_create(&name, &members, password)
}

#[tauri::command]
async fn share_edit(node: NodeState<'_>, id: String, name: Option<String>, add: Vec<String>, remove: Vec<String>) -> Result<ShareSummary, String> {
    node.share_edit(&id, name, &add, &remove)
}

#[tauri::command]
async fn share_set_password(node: NodeState<'_>, id: String, password: Option<String>) -> Result<ShareSummary, String> {
    node.share_set_password(&id, password)
}

#[tauri::command]
async fn share_unlock(node: NodeState<'_>, id: String, password: String) -> Result<(), String> {
    node.inner().share_unlock(&id, &password).await
}

#[tauri::command]
async fn share_leave(node: NodeState<'_>, id: String) -> Result<(), String> {
    node.share_leave(&id)
}

#[tauri::command]
async fn share_delete(node: NodeState<'_>, id: String, delete_files: bool) -> Result<(), String> {
    node.share_delete(&id, delete_files)
}

// ───────────── Oylamalar ─────────────

use node::poll::PollView;

#[tauri::command]
fn poll_list(node: NodeState) -> Vec<PollView> {
    node.poll_list()
}

#[tauri::command]
async fn poll_create(
    node: NodeState<'_>,
    question: String,
    options: Vec<String>,
    voters: Vec<String>,
    include_me: bool,
    anonymous: bool,
) -> Result<PollView, String> {
    node.poll_create(&question, &options, &voters, include_me, anonymous)
}

#[tauri::command]
async fn poll_vote(node: NodeState<'_>, id: String, option: u32) -> Result<(), String> {
    node.poll_vote(&id, option)
}

#[tauri::command]
async fn poll_close(node: NodeState<'_>, id: String) -> Result<(), String> {
    node.poll_close(&id)
}

#[tauri::command]
async fn poll_remove(node: NodeState<'_>, id: String) -> Result<(), String> {
    node.poll_remove(&id)
}

#[tauri::command]
fn poll_mark_seen(node: NodeState, id: String) {
    node.poll_mark_seen(&id);
}

// ───────────── Geliştirme kutusu ─────────────

use node::feedback::FeedbackView;

#[tauri::command]
async fn feedback_list(node: NodeState<'_>) -> Result<Vec<FeedbackView>, String> {
    Ok(node.feedback_list())
}

/// Fikir ("idea") ya da hata ("bug") bildirimi: ağdaki herkese gider. Hata bildiriminde
/// `include_system` ise işletim sistemi ve mimari de eklenir.
#[tauri::command]
async fn feedback_create(node: NodeState<'_>, kind: String, text: String, include_system: Option<bool>) -> Result<FeedbackView, String> {
    node.feedback_create(&kind, &text, include_system.unwrap_or(true))
}

#[tauri::command]
async fn feedback_delete(node: NodeState<'_>, id: String) -> Result<(), String> {
    node.feedback_delete(&id)
}

/// "+1 / ben de istiyorum" oyu (on=false geri alır).
#[tauri::command]
async fn feedback_vote(node: NodeState<'_>, id: String, on: bool) -> Result<(), String> {
    node.feedback_vote(&id, on)
}

/// (Yalnızca yayıncı) durum: "" | planned | doing | done | declined; done için sürüm.
#[tauri::command]
async fn feedback_set_status(node: NodeState<'_>, id: String, status: String, version: Option<String>) -> Result<(), String> {
    node.feedback_set_status(&id, &status, version.as_deref().unwrap_or(""))
}

/// Arayüz için: bu bilgisayar yayıncı mı (durum koyabilir mi), hata bildirimine eklenecek sistem bilgisi.
#[tauri::command]
async fn feedback_meta(node: NodeState<'_>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "publisher": node.feedback_is_publisher(), "system": node.feedback_system_label() }))
}

/// Kullanım özeti (haftalık / yıllık). `tz`: yerel saatin UTC'den farkı (dakika).
#[tauri::command]
async fn recap(node: NodeState<'_>, from: u64, to: u64, tz: i32) -> Result<node::stats::Recap, String> {
    Ok(node.recap(from, to, tz))
}

#[tauri::command]
async fn share_add_files(node: NodeState<'_>, id: String, paths: Vec<String>, target: Option<String>) -> Result<usize, String> {
    node.inner().share_add_files_to(&id, paths, target.as_deref().unwrap_or("")).await
}

/// Ortak klasörde yeni (alt) klasör: `parent` "" ise kökte. Göreli yolu döner.
#[tauri::command]
async fn share_mkdir(node: NodeState<'_>, id: String, parent: String, name: String) -> Result<String, String> {
    node.inner().share_mkdir(&id, &parent, &name).await
}

/// Ortak klasördeki dosya ya da klasörü yeniden adlandırır; yeni göreli yolu döner.
#[tauri::command]
async fn share_rename(node: NodeState<'_>, id: String, path: String, name: String) -> Result<String, String> {
    node.inner().share_rename(&id, &path, &name).await
}

/// Ortak klasördeki dosya ya da klasörü siler (yerelde çöpe taşınır, silme herkese yayılır).
#[tauri::command]
async fn share_remove_path(node: NodeState<'_>, id: String, path: String) -> Result<(), String> {
    node.inner().share_remove_path(&id, &path).await
}

#[tauri::command]
fn set_avatar(node: NodeState, data_url: String) -> Result<(), String> {
    node.set_avatar(&data_url)
}

#[tauri::command]
fn remove_avatar(node: NodeState) {
    node.remove_avatar();
}

// Grup komutları async: giden kutusu tokio görevleri başlatır.
#[tauri::command]
async fn group_create(node: NodeState<'_>, name: String, members: Vec<String>) -> Result<ConversationSummary, String> {
    node.inner().group_create(&name, &members)
}

#[tauri::command]
async fn group_edit(
    node: NodeState<'_>,
    key: String,
    name: Option<String>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<ConversationSummary, String> {
    node.inner().group_edit(&key, name, &add, &remove)
}

#[tauri::command]
async fn group_leave(node: NodeState<'_>, key: String) -> Result<(), String> {
    node.inner().group_leave(&key)
}

#[tauri::command]
async fn group_send(node: NodeState<'_>, key: String, text: String, reply_to: Option<String>) -> Result<ChatMessage, String> {
    node.inner().group_send(&key, &text, reply_to.as_deref())
}

#[tauri::command]
fn set_blocked(node: NodeState, fingerprint: String, name: String, blocked: bool) -> Settings {
    node.set_blocked(&fingerprint, &name, blocked)
}

#[tauri::command]
fn respond_incoming(node: NodeState, request_id: String, accept: bool, trust: bool) -> bool {
    node.respond(&request_id, Decision { accept, trust })
}

/// async: duraklatılmış gönderimin iptali alıcıya arka planda bildirim gönderir.
#[tauri::command]
async fn cancel_transfer(node: NodeState<'_>, id: String) -> Result<(), String> {
    node.inner().cancel_transfer(&id);
    Ok(())
}

#[tauri::command]
fn clear_finished(node: NodeState) -> Vec<Transfer> {
    node.clear_finished()
}

/// Gönderimi duraklatır; `retry_transfer` ile kaldığı yerden devam eder.
#[tauri::command]
fn pause_transfer(node: NodeState, id: String) -> Result<(), String> {
    node.pause_transfer(&id)
}

#[tauri::command]
fn remove_transfer(node: NodeState, id: String) -> Vec<Transfer> {
    node.remove_transfer(&id)
}

/// Geçmişteki gönderimi tekrarlar (yarıda kaldıysa kaldığı yerden devam eder).
#[tauri::command]
async fn retry_transfer(node: NodeState<'_>, id: String) -> Result<String, String> {
    node.inner().retry_transfer(&id).await
}

/// `stamp`: dosya adında kullanılacak yerel tarih-saat.
#[tauri::command]
async fn send_clipboard(node: NodeState<'_>, peer_ids: Vec<String>, stamp: String) -> Result<serde_json::Value, String> {
    node.inner().send_clipboard(&peer_ids, &stamp).await
}

#[tauri::command]
async fn add_manual_peer(node: NodeState<'_>, address: String) -> Result<Peer, String> {
    node.inner().add_manual_peer(&address).await
}

#[tauri::command]
fn forget_manual_peer(node: NodeState, address: String) {
    node.forget_manual_peer(&address);
}

#[tauri::command]
fn set_trusted(node: NodeState, fingerprint: String, name: String, trusted: bool) -> Settings {
    node.set_trusted(&fingerprint, &name, trusted)
}

/// Sohbetteki resim balonunun içeriği (ham bayt; arayüz Blob olarak gösterir).
#[tauri::command]
async fn chat_image(node: NodeState<'_>, fingerprint: String, id: String) -> Result<tauri::ipc::Response, String> {
    let bytes = node.inner().chat_image(&fingerprint, &id).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Resim göstericiden: resmi varsayılan uygulamayla aç ya da klasörde göster.
#[tauri::command]
fn chat_image_open(node: NodeState, fingerprint: String, id: String, reveal: bool) -> Result<(), String> {
    let path = node.chat_image_path(&fingerprint, &id)?;
    if !path.is_file() {
        return Err("Dosya artık yok".into());
    }
    let path = path.to_string_lossy().into_owned();
    if reveal {
        reveal_path(path)
    } else {
        open_path(node, path)
    }
}

/// Dosyayı Gezgin'de seçili olarak gösterir.
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", path))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").args(["-R", &path]).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let p = std::path::Path::new(&path);
        let dir = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        std::process::Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_path(node: NodeState, path: String) -> Result<(), String> {
    // Yalnızca indirme klasörü yoksa oluşturulur; başka bir yol (ör. eşitlemede silinmiş bir
    // dosya) yoksa onun yerine boş klasör oluşturulmaz.
    if !std::path::Path::new(&path).exists() {
        if path == node.settings().download_dir {
            std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        } else {
            return Err("Dosya ya da klasör artık yok".into());
        }
    }
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let cmd = "xdg-open";
    std::process::Command::new(cmd).arg(&path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Sohbetteki bağlantıyı varsayılan tarayıcıda açar. Yalnızca http(s) adresleri; `www.` ile
/// başlayanlara `https://` eklenir. Boşluk, tırnak ve kontrol karakteri içeren adres reddedilir
/// (komut satırına başka bir şey karışmasın).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let url = safe_url(&url).ok_or("Bu bağlantı açılamıyor")?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", &url]).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(&url).spawn().map_err(|e| e.to_string())?;
    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

fn safe_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    let lower = url.to_ascii_lowercase();
    let url = if lower.starts_with("http://") || lower.starts_with("https://") {
        url.to_string()
    } else if lower.starts_with("www.") {
        format!("https://{url}")
    } else {
        return None;
    };
    let host = url.split_once("://")?.1.split(['/', '?', '#']).next().unwrap_or("");
    let ok = url.len() <= 2048
        && !host.is_empty()
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '<' | '>' | '`' | '^' | '|' | '\\'));
    ok.then_some(url)
}

// ───────────────────────────── Dil ─────────────────────────────

/// Tepsi menüsü öğeleri (dil değişince etiketleri güncellenir).
struct TrayItems {
    show: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

fn tray_labels() -> (&'static str, &'static str) {
    (l("Nearby'ı aç", "Open Nearby"), l("Çıkış", "Quit"))
}

/// Arayüz açılışta (ve dil değişince) kendi dilini bildirir ("tr" | "en"). Yerel metinler
/// (tepsi, bildirimler, pencere başlıkları, Gezgin menüsü) bu dile geçer.
#[tauri::command]
fn set_language(app: AppHandle, node: NodeState, lang: String) {
    let was_en = i18n::is_en();
    i18n::set(&lang);
    let en = i18n::is_en();
    if let Some(items) = app.try_state::<TrayItems>() {
        let (show, quit) = tray_labels();
        let _ = items.show.set_text(show);
        let _ = items.quit.set_text(quit);
    }
    if let Some(w) = app.get_webview_window("ink") {
        let _ = w.set_title(l("Nearby çizim katmanı", "Nearby drawing layer"));
    }
    if let Some(w) = app.get_webview_window("dock") {
        let _ = w.set_title(l("Nearby bırakma alanı", "Nearby drop zone"));
    }
    // Gezgin menüsü yazıldığı andaki dille kalır: dil değiştiyse yeniden yazılır.
    if en != was_en && node.settings().shell_menu {
        std::thread::spawn(|| shell::apply(true));
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Pencere görünür ve odakta mı? (Öndeyse uygulama içi bildirim yeterli.)
fn in_front(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

/// Pencere arkadaysa Windows bildirimi gösterir ve görev çubuğunu yakıp söndürür.
/// `target`: bildirime tıklanınca arayüzün açacağı yer, ör. {"view":"chat","key":...}.
fn notify_background(app: &AppHandle, title: &str, body: &str, target: serde_json::Value) {
    // Uygulama kilitliyken bildirim gelir ama içeriği (kimden, ne) gösterilmez.
    let locked = app.try_state::<Arc<applock::AppLock>>().is_some_and(|l| l.is_locked());
    if in_front(app) && !locked {
        return;
    }
    let (title, body) = if locked { ("Nearby", l("Yeni bir bildiriminiz var", "You have a new notification")) } else { (title, body) };
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    show_notification(app, title, body, target);
}

/// Windows: bildirime tıklanınca pencereyi öne getirir ve ilgili ekranı açar.
/// (Bildirim İşlem Merkezi'ne düştükten sonra tıklanırsa Windows uygulamayı yeniden başlatır;
/// tek örnek koruması bu durumda açık pencereyi öne getirir.)
#[cfg(target_os = "windows")]
fn show_notification(app: &AppHandle, title: &str, body: &str, target: serde_json::Value) {
    use tauri_winrt_notification::Toast;
    // Geliştirme derlemesinde uygulama kayıtlı değildir; eklentinin yaptığı gibi PowerShell kimliği kullanılır.
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let dev = exe_dir.ends_with("\\target\\debug") || exe_dir.ends_with("\\target\\release");
    let app_id = if dev { Toast::POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
    let handle = app.clone();
    let (title, body) = (title.to_string(), body.to_string());
    // WinRT çağrısı arayüz iş parçacığını bekletmesin.
    std::thread::spawn(move || {
        let click_handle = handle.clone();
        let result = Toast::new(&app_id)
            .title(&title)
            .text1(&body)
            .on_activated(move |_action| {
                show_main(&click_handle);
                let _ = click_handle.emit("notification-click", target.clone());
                Ok(())
            })
            .show();
        if result.is_err() {
            // Yedek: eklentinin bildirimi (tıklama desteği yok ama en azından görünür).
            let _ = handle.notification().builder().title(&title).body(&body).show();
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn show_notification(app: &AppHandle, title: &str, body: &str, _target: serde_json::Value) {
    let _ = app.notification().builder().title(title).body(body).show();
}

// ───────────────────────────── Güncelleme ─────────────────────────────
// Ağ tarafı (paketlerin yayılması, GitHub, teklifler): node/updates.rs. Burada kurulum yapılır;
// yalnızca kullanıcı "Güncelle" dediyse (ya da bir teklifi kabul ettiyse).

#[tauri::command]
fn update_state(node: NodeState) -> UpdateStatus {
    node.update_status()
}

/// async + ayrı iş parçacığı: paket doğrulama/kopyalama pencereyi dondurmasın.
#[tauri::command]
async fn import_update(node: NodeState<'_>, path: String) -> Result<UpdateStatus, String> {
    let n = node.inner().clone();
    tokio::task::spawn_blocking(move || n.import_update(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())??;
    Ok(node.update_status())
}

/// "Güncelle": paket hazırsa ve aktarım yoksa hemen kurar; değilse indirir ya da aktarımın
/// bitmesini bekler (kurulum `spawn_install_watcher` ile başlar). Dönen: "installing" |
/// "downloading" | "waiting" (süren aktarım).
#[tauri::command]
async fn install_update(app: AppHandle, node: NodeState<'_>) -> Result<&'static str, String> {
    let n = node.inner().clone();
    let r = n.request_update()?;
    proceed_install(&app, n, r).await
}

#[tauri::command]
async fn accept_update_offer(app: AppHandle, node: NodeState<'_>) -> Result<&'static str, String> {
    let n = node.inner().clone();
    let r = n.accept_update_offer()?;
    proceed_install(&app, n, r).await
}

async fn proceed_install(app: &AppHandle, node: Arc<Node>, r: &'static str) -> Result<&'static str, String> {
    if r != "ready" {
        return Ok(r);
    }
    if node.is_busy() {
        return Ok("waiting");
    }
    if let Err(e) = start_install(app, node.clone()).await {
        node.clear_install_wanted();
        return Err(e);
    }
    Ok("installing")
}

/// "Sonra": bu sürüm 24 saat önerilmez.
#[tauri::command]
fn postpone_update(node: NodeState, version: String) {
    node.snooze_update(&version);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SentUpdate {
    version: String,
    /// "sent": karşı taraf onaylayınca kurulur; "auto": eski sürüm, paketi kendiliğinden alır.
    mode: &'static str,
}

/// Kişi kartındaki "Güncellemeyi gönder" (gerekirse paketi önce ağdan ya da GitHub'dan alır).
#[tauri::command]
async fn send_update(node: NodeState<'_>, peer_id: String) -> Result<SentUpdate, String> {
    let n = node.inner().clone();
    let (version, mode) = n.send_update(&peer_id).await?;
    Ok(SentUpdate { version, mode })
}

async fn start_install(app: &AppHandle, node: Arc<Node>) -> Result<(), String> {
    // Diske yoğun iş: tokio işçi iş parçacıklarını meşgul etmesin.
    let n2 = node.clone();
    let (setup, version) = tauri::async_runtime::spawn_blocking(move || n2.prepare_install()).await.map_err(|e| e.to_string())??;
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    node.update_settings(|s| {
        s.install_attempt = version.clone();
        s.install_attempt_at = at;
    });
    let hidden = app.get_webview_window("main").map_or(true, |w| !w.is_visible().unwrap_or(false));
    // Linux .deb kurulumu yönetici parolası ister (pkexec); beklerken pencere donmasın.
    tauri::async_runtime::spawn_blocking(move || launch_installer(&setup, hidden)).await.map_err(|e| e.to_string())??;
    eprintln!("[nearby] {version} kuruluyor, uygulama yeniden başlatılacak");
    app.exit(0);
    Ok(())
}

/// Uygulama kapandıktan sonra kurulumu sessizce çalıştırır ve uygulamayı yeniden açar.
#[cfg(target_os = "windows")]
fn launch_installer(setup: &std::path::Path, hidden: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let flag = if hidden { " --hidden" } else { "" };
    let script = format!(
        "ping -n 3 127.0.0.1 >nul & start \"\" /wait \"{}\" /S & start \"\" \"{}\"{}",
        setup.display(),
        exe.display(),
        flag
    );
    std::process::Command::new("cmd")
        .raw_arg(format!("/S /C \"{script}\""))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Kurulum başlatılamadı: {e}"))?;
    Ok(())
}

/// Yolları kabuk betiğine konumsal argüman olarak verir ($1, $2...): tırnaklama sorunu olmaz.
#[cfg(unix)]
fn spawn_sh(script: &str, args: &[&std::ffi::OsStr]) -> Result<(), String> {
    std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("nearby-update")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Kurulum başlatılamadı: {e}"))
}

/// Klasöre yazılabiliyor mu (kurulumu değiştirebilir miyiz)?
#[cfg(unix)]
fn writable_dir(dir: &std::path::Path) -> bool {
    let probe = dir.join(format!(".nearby-write-test-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// macOS: Nearby.app arşivini açar, uygulama kapanınca eski paketin yerine koyar ve yeniden açar.
#[cfg(target_os = "macos")]
fn launch_installer(archive: &std::path::Path, hidden: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = update::macos_bundle_of(&exe).ok_or("Nearby bir .app paketinden çalışmıyor")?;
    let parent = bundle.parent().ok_or("Geçersiz uygulama konumu")?;
    if !writable_dir(parent) {
        return Err(format!("{} klasörüne yazılamıyor; yeni sürümü elle kurun", parent.display()));
    }
    let flag = if hidden { "--hidden" } else { "" };
    let script = r#"sleep 2
tmp=$(mktemp -d) || exit 1
if tar -xzf "$1" -C "$tmp"; then
  app=$(find "$tmp" -maxdepth 1 -name '*.app' | head -n 1)
  if [ -n "$app" ]; then
    rm -rf "$2.old"
    if mv "$2" "$2.old"; then
      if mv "$app" "$2"; then rm -rf "$2.old"; else mv "$2.old" "$2"; fi
    fi
  fi
fi
rm -rf "$tmp" "$1"
xattr -dr com.apple.quarantine "$2" 2>/dev/null
if [ -n "$3" ]; then open "$2" --args "$3"; else open "$2"; fi"#;
    spawn_sh(script, &[archive.as_os_str(), bundle.as_os_str(), std::ffi::OsStr::new(flag)])
}

/// Linux: AppImage dosyasının yerine yenisini koyar; .deb için pkexec ile dpkg çalıştırır
/// (yönetici parolası sorulur). Ardından uygulamayı yeniden açar.
#[cfg(target_os = "linux")]
fn launch_installer(setup: &std::path::Path, hidden: bool) -> Result<(), String> {
    let flag = std::ffi::OsStr::new(if hidden { "--hidden" } else { "" });
    let relaunch = r#"sleep 2
if [ -n "$2" ]; then nohup "$1" "$2" >/dev/null 2>&1 & else nohup "$1" >/dev/null 2>&1 & fi"#;
    match update::current_platform() {
        Some(update::LINUX_APPIMAGE) => {
            let target = std::path::PathBuf::from(std::env::var_os("APPIMAGE").ok_or("AppImage yolu bulunamadı")?);
            let dir = target.parent().ok_or("Geçersiz AppImage yolu")?;
            if !writable_dir(dir) {
                return Err(format!("{} klasörüne yazılamıyor; yeni sürümü elle kurun", dir.display()));
            }
            // Çalışan AppImage'ın yerine yenisi atomik olarak konur (açık dosya etkilenmez).
            let staged = dir.join(format!(".{}.new", target.file_name().and_then(|n| n.to_str()).unwrap_or("Nearby.AppImage")));
            std::fs::copy(setup, &staged).map_err(|e| format!("Yeni sürüm yazılamadı: {e}"))?;
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
            std::fs::rename(&staged, &target).map_err(|e| format!("Yeni sürüm yerleştirilemedi: {e}"))?;
            let _ = std::fs::remove_file(setup);
            spawn_sh(relaunch, &[target.as_os_str(), flag])
        }
        Some(update::LINUX_DEB) => {
            // Kurulumdan önce: paket değişince /proc/self/exe "(deleted)" gösterir.
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let status = std::process::Command::new("pkexec")
                .arg("dpkg")
                .arg("-i")
                .arg(setup)
                .status()
                .map_err(|e| format!("pkexec çalıştırılamadı ({e}); paketi elle kurun: {}", setup.display()))?;
            if !status.success() {
                return Err("Kurulum iptal edildi ya da yetki verilmedi".into());
            }
            let _ = std::fs::remove_file(setup);
            spawn_sh(relaunch, &[exe.as_os_str(), flag])
        }
        _ => Err("Bu kurulum kendini güncelleyemiyor; yeni sürümü elle kurun".into()),
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn launch_installer(_setup: &std::path::Path, _hidden: bool) -> Result<(), String> {
    Err("Bu sistemde otomatik kurulum desteklenmiyor".into())
}

/// Kullanıcı güncellemeyi onayladıysa, paket hazır olup süren aktarım bitince kurar.
/// (Onay olmadan hiçbir zaman kurulum yapılmaz.)
fn spawn_install_watcher(app: AppHandle, node: Arc<Node>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(3)).await;
            if !node.install_wanted() || node.pending_update().is_none() || node.is_busy() {
                continue;
            }
            if let Err(e) = start_install(&app, node.clone()).await {
                eprintln!("[nearby] güncelleme kurulamadı: {e}");
                node.clear_install_wanted();
                let _ = app.emit("update-error", serde_json::json!({ "message": e }));
            }
        }
    });
}

pub fn run() {
    let mut builder = tauri::Builder::default();
    // Aynı kullanıcıda ikinci kez açılırsa yeni süreç başlatma; mevcut pencereyi öne getir.
    // (Aynı kimlikle iki örnek çalışırsa diğer cihazlarda port sürekli değişir.)
    // NEARBY_PROFILE ile test amaçlı ayrı "cihaz" başlatmaya izin verilir.
    if std::env::var("NEARBY_PROFILE").is_err() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            show_main(app);
            // "Nearby ile gönder": yollar açık olan pencereye iletilir.
            queue_send(app, shell::parse_send_args(&args, std::path::Path::new(&cwd)));
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::ShortcutState;
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if *shortcut == quick_send_shortcut() {
                        show_main(app);
                        let _ = app.emit("quick-send", ());
                    } else if *shortcut == quick_shot_shortcut() {
                        // Pencere öne gelmez: ekran görüntüsünde görünmesin. Arayüz alıntıyı başlatır.
                        let _ = app.emit("quick-shot", ());
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();

            // NEARBY_PROFILE=ikinci ile aynı bilgisayarda ikinci bir "cihaz" çalıştırılabilir (test için).
            let mut config_dir = app.path().app_config_dir()?;
            if let Ok(profile) = std::env::var("NEARBY_PROFILE") {
                config_dir = config_dir.join(format!("profile-{profile}"));
            }
            let download_dir = app
                .path()
                .download_dir()
                .unwrap_or_else(|_| config_dir.join("downloads"));

            let emit_handle = handle.clone();
            let emitter: Emitter = Arc::new(move |event, mut payload| {
                #[cfg(debug_assertions)]
                if event != "transfer" {
                    eprintln!("[event] {event}: {payload}");
                }
                match event {
                    // Onay bekleyen gönderim: bildirim + pencereyi öne getir.
                    "incoming" => {
                        let name = payload["device"]["name"].as_str().unwrap_or(l("Bir cihaz", "A device"));
                        let count = payload["fileCount"].as_u64().unwrap_or(0);
                        let total = payload["total"].as_u64().unwrap_or(0);
                        let (title, body) = if i18n::is_en() {
                            let files = if count == 1 { "file" } else { "files" };
                            (format!("{name} wants to send files"), format!("{count} {files} · {} — click to review", node::fmt_bytes(total)))
                        } else {
                            (format!("{name} dosya göndermek istiyor"), format!("{count} dosya · {} — onaylamak için tıklayın", node::fmt_bytes(total)))
                        };
                        notify_background(
                            &emit_handle,
                            &title,
                            &body,
                            serde_json::json!({ "view": "transfers" }),
                        );
                        if let Some(w) = emit_handle.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));
                        }
                    }
                    // Gelen mesaj ("Odakta" iken yalnızca adımın geçtiği grup mesajları bildirilir)
                    "chat" if payload["incoming"] == true && (payload["mention"] == true || !do_not_disturb(&emit_handle)) => {
                        let name = payload["name"].as_str().unwrap_or("Nearby");
                        let text: String = payload["message"]["text"].as_str().unwrap_or("").chars().take(140).collect();
                        // Grup mesajında gönderenin adı da görünsün.
                        let body = match payload["message"]["senderName"].as_str() {
                            Some(sender) => format!("{sender}: {text}"),
                            None => text,
                        };
                        let key = payload["fingerprint"].clone();
                        notify_background(&emit_handle, name, &body, serde_json::json!({ "view": "chat", "key": key }));
                    }
                    // Yeni oylama: pencere öne gelir; arkadaysa arayüz oylamayı doğrudan açar.
                    "poll-new" => {
                        payload["wasFront"] = serde_json::Value::Bool(in_front(&emit_handle));
                        payload["dnd"] = serde_json::Value::Bool(do_not_disturb(&emit_handle));
                        if payload["dnd"] == false {
                            bring_to_front(&emit_handle);
                        }
                    }
                    // Ekran paylaşımı daveti
                    "screen-offer" if !do_not_disturb(&emit_handle) => {
                        let name = payload["name"].as_str().unwrap_or(l("Biri", "Someone"));
                        let title = if i18n::is_en() { format!("{name} is sharing their screen") } else { format!("{name} ekranını paylaşıyor") };
                        notify_background(
                            &emit_handle,
                            &title,
                            l("İzlemek için tıklayın", "Click to watch"),
                            serde_json::json!({ "view": "screen", "session": payload["session"] }),
                        );
                    }
                    // Dosya alımı başladı (güvenilir cihaz) / bitti / başarısız ("Odakta" iken sessiz)
                    "notify" if !do_not_disturb(&emit_handle) => {
                        notify_background(
                            &emit_handle,
                            payload["title"].as_str().unwrap_or("Nearby"),
                            payload["body"].as_str().unwrap_or(""),
                            if payload["target"].is_object() {
                                payload["target"].clone()
                            } else {
                                serde_json::json!({ "view": "transfers", "transferId": payload["transferId"] })
                            },
                        );
                    }
                    // İzleyici ekrana çiziyor: şeffaf çizim katmanı açılır (olay oraya da gider).
                    "screen-ink" if payload["clear"] != true => ensure_ink_overlay(&emit_handle),
                    "screen-sharing" if payload["active"] == false => close_ink_overlay(&emit_handle),
                    _ => {}
                }
                let _ = emit_handle.emit(event, payload);
            });

            app.manage(Arc::new(applock::AppLock::load(&config_dir.join("applock.json"))));
            let node = Node::new(&config_dir, &download_dir, emitter)?;
            tauri::async_runtime::block_on(node.start_server(DEFAULT_PORT))?;
            tauri::async_runtime::spawn(discovery::run(node.clone()));
            tauri::async_runtime::spawn(node.clone().run_manual_pinger());
            tauri::async_runtime::spawn(node.clone().run_share_loop());
            spawn_install_watcher(handle.clone(), node.clone());

            // Güncellemeden sonraki ilk açılışta "güncellendi" bildirimi.
            let previous = node.settings().last_version;
            if previous != update::CURRENT_VERSION {
                node.update_settings(|s| s.last_version = update::CURRENT_VERSION.to_string());
                if !previous.is_empty() {
                    let h = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(3)).await;
                        let body = if i18n::is_en() {
                            format!("Version {previous} → {}. Click to see what's new.", update::CURRENT_VERSION)
                        } else {
                            format!("Sürüm {previous} → {}. Yenilikleri görmek için tıklayın.", update::CURRENT_VERSION)
                        };
                        show_notification(&h, l("Nearby güncellendi", "Nearby updated"), &body, serde_json::json!({ "view": "main" }));
                        let _ = h.emit("updated", serde_json::json!({ "from": previous, "to": update::CURRENT_VERSION }));
                    });
                }
            }
            if node.settings().hotkeys {
                apply_hotkeys(&handle, true);
            }
            // Gezgin menüsü ayara göre eklenir/kaldırılır (kayıt defteri; arayüzü bekletmesin).
            let shell_menu = node.settings().shell_menu;
            std::thread::spawn(move || shell::apply(shell_menu));
            let autostart = node.settings().autostart;
            std::thread::spawn(move || shell::apply_autostart(autostart));
            app.manage(node);
            app.manage(SendInbox::default());
            // Uygulama Gezgin'den "Nearby ile gönder" ile açıldıysa.
            let args: Vec<String> = std::env::args().collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            queue_send(&handle, shell::parse_send_args(&args, &cwd));

            // Güncelleme sonrası tepsiden açıldıysa (--hidden) pencereyi gösterme.
            if !std::env::args().any(|a| a == "--hidden") {
                show_main(&handle);
            }

            // Sistem tepsisi
            // Öğeler saklanır: arayüz dili bildirince (set_language) etiketleri güncellenir.
            let (show_label, quit_label) = tray_labels();
            let show = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            app.manage(TrayItems { show, quit });
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Nearby")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "show" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let node = window.state::<Arc<Node>>();
                if node.settings().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            set_language,
            update_settings,
            send_paths,
            respond_incoming,
            cancel_transfer,
            clear_finished,
            remove_transfer,
            retry_transfer,
            pause_transfer,
            send_clipboard,
            add_manual_peer,
            forget_manual_peer,
            set_trusted,
            set_blocked,
            chat_conversations,
            chat_history,
            chat_image,
            chat_image_open,
            chat_send,
            chat_send_to,
            chat_retry,
            chat_mark_read,
            chat_clear,
            group_create,
            group_edit,
            group_leave,
            group_send,
            group_send_files,
            take_pending_send,
            lock_state,
            unlock_app,
            lock_app,
            set_app_pin,
            forget_pin,
            send_typing,
            set_avatar,
            share_list,
            share_files,
            share_create,
            share_edit,
            share_set_password,
            share_unlock,
            share_leave,
            share_delete,
            poll_list,
            poll_create,
            poll_vote,
            poll_close,
            poll_remove,
            poll_mark_seen,
            feedback_list,
            feedback_create,
            feedback_delete,
            feedback_vote,
            feedback_set_status,
            feedback_meta,
            recap,
            share_add_files,
            share_mkdir,
            share_rename,
            share_remove_path,
            remove_avatar,
            update_state,
            import_update,
            install_update,
            accept_update_offer,
            postpone_update,
            send_update,
            reveal_path,
            open_path,
            open_url,
            set_status,
            chat_react,
            chat_pin,
            chat_search,
            chat_edit,
            chat_delete,
            seat_request,
            seat_reply,
            chat_queue_files,
            screen_clip,
            screen_clip_cancel,
            send_png,
            screen_share_start,
            screen_share_with,
            screen_share_stop,
            screen_watch,
            screen_watch_stop,
            screen_ink,
            dock_set,
            dock_expand,
            dock_ready,
            dock_to_main,
            screen_dismiss,
            phone_start,
            phone_stop,
            phone_offer,
            phone_unoffer,
            show_window,
        ])
        .build(tauri::generate_context!())
        .expect("Nearby başlatılamadı");

    app.run(|app, event| match event {
        RunEvent::Exit => {
            let node = app.state::<Arc<Node>>();
            node.shutdown.cancel();
            discovery::send_bye(&node);
        }
        // macOS: pencere tepsiye gizliyken Dock simgesine tıklanınca yeniden aç.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

#[cfg(test)]
mod url_tests {
    use super::safe_url;

    #[test]
    fn only_plain_web_links_open() {
        assert_eq!(safe_url("https://example.com/a?b=1&c=2#x").as_deref(), Some("https://example.com/a?b=1&c=2#x"));
        assert_eq!(safe_url("www.example.com/yol").as_deref(), Some("https://www.example.com/yol"));
        assert_eq!(safe_url("HTTP://Example.com").as_deref(), Some("HTTP://Example.com"));
        for bad in ["file:///C:/Windows/system32/calc.exe", "javascript:alert(1)", "ms-settings:", "https://", "https://a.com/\" & calc", "https://a.com/x y", r"\\server\share", "https://a.com\\..\\x", "https://a.com/|calc"] {
            assert_eq!(safe_url(bad), None, "{bad}");
        }
    }
}
