//! Eşler arası güncelleme (paket biçimi ve imza: update.rs).
//!
//! - Her cihaz, kendi platformunun paketini ağda dağıtan bir eşten kendiliğinden indirir ve
//!   kendisi de dağıtır. İndirmek kurmak değildir: kurulum yalnızca kullanıcı "Güncelle" deyince.
//! - İnternete bağlı bir Nearby son yayını GitHub'dan sorar; kendi platformunun ve ağda eski
//!   sürümde kalmış cihazların platformlarının paketlerini indirip ağa yayar. Böylece setup.exe
//!   ile kurulmuş (paketi elinde olmayan) cihazlar da güncellemeyi yayabilir.
//! - Kişi kartındaki "Güncellemeyi gönder", karşı tarafa onay isteyen bir teklif gönderir.
//!
//! Hangi yoldan gelirse gelsin, gömülü açık anahtarla imzası doğrulanmayan paket saklanmaz,
//! dağıtılmaz ve kurulmaz; imza veri indirilmeden önce başlıkta denetlenir.

use super::*;
use std::io::{Read as _, Write as _};

/// Son yayının bilgisi (GitHub). Paket dosyaları yayına `Nearby-{sürüm}-{platform}.nbupdate`
/// adıyla eklenir (.github/workflows/release.yml).
pub const RELEASE_API: &str = "https://api.github.com/repos/Ali0NAL/Nearby/releases/latest";
/// Açılıştan sonra ilk internet denetimi (ağdaki eşlerin duyurularını görmeye zaman tanır).
const ONLINE_FIRST: Duration = Duration::from_secs(45);
const ONLINE_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const ONLINE_RETRY: Duration = Duration::from_secs(30 * 60);
/// Başka biri için istenen platform paketi bu kadar süre aranır.
const WANTED_TTL: Duration = Duration::from_secs(10 * 60);
/// "Sonra" denen sürüm bu kadar süre yeniden önerilmez.
const SNOOZE_MS: u64 = 24 * 60 * 60 * 1000;
/// Eşten indirmesi başarısız olan paket bu kadar süre aynı eşten yeniden istenmez.
const FETCH_BACKOFF: Duration = Duration::from_secs(120);

pub struct Hub {
    pub(super) dir: PathBuf,
    pub(super) key: Mutex<Vec<u8>>,
    pub(super) release_api: Mutex<String>,
    /// Platform → elimizdeki doğrulanmış paket.
    pkgs: Mutex<HashMap<String, PackageHeader>>,
    /// Eşten indirme sürüyor mu (aynı anda tek indirme).
    fetching: AtomicBool,
    failures: Mutex<HashMap<String, Instant>>,
    /// Başkasına göndermek için aranan platform paketleri.
    wanted: Mutex<HashMap<String, Instant>>,
    /// Kullanıcı "Güncelle" dedi: paket hazır olunca (aktarım yoksa) kurulur.
    install_wanted: AtomicBool,
    offer: Mutex<Option<Offer>>,
    online: Mutex<Online>,
}

struct Online {
    next: Instant,
    running: bool,
    /// GitHub'daki son sürüm.
    latest: Option<String>,
}

impl Hub {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            key: Mutex::new(update::public_key()),
            release_api: Mutex::new(RELEASE_API.to_string()),
            pkgs: Mutex::new(HashMap::new()),
            fetching: AtomicBool::new(false),
            failures: Mutex::new(HashMap::new()),
            wanted: Mutex::new(HashMap::new()),
            install_wanted: AtomicBool::new(false),
            offer: Mutex::new(None),
            online: Mutex::new(Online { next: Instant::now() + ONLINE_FIRST, running: false, latest: None }),
        }
    }
}

/// Başka bir cihazın gönderdiği güncelleme teklifi.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub from_fp: String,
    pub from_name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: String,
    /// Bu kurulumun platformu; yoksa (kaynaktan derlenmiş vb.) cihaz kendini güncelleyemez.
    pub platform: Option<String>,
    /// Paketi indirilmiş, kurulmaya hazır sürüm.
    pub ready: Option<String>,
    /// Önerilecek en yeni sürüm (hazır olan ya da ağda/GitHub'da görülen).
    pub available: Option<String>,
    /// `available` nerede görüldü: cihaz adı, "GitHub" ya da hazırsa boş.
    pub source: Option<String>,
    /// Bilinen en yeni sürüm (kişi kartında "Güncellemeyi gönder" için).
    pub latest: String,
    pub downloading: bool,
    /// Kullanıcı onayladı, paket bekleniyor ya da aktarım bitince kurulacak.
    pub install_wanted: bool,
    /// Bu cihazın ağa dağıttığı paketler: "windows-x64@1.2.0".
    pub serving: Vec<String>,
    pub offer: Option<Offer>,
    /// `available` için "Sonra" denmiş (24 saat önerilmez).
    pub snoozed: bool,
    /// GitHub'dan otomatik denetim açık mı.
    pub online: bool,
}

/// "platform@sürüm" girişinden sürüm.
fn entry_version<'a>(entry: &'a str, platform: &str) -> Option<&'a str> {
    entry.strip_prefix(platform)?.strip_prefix('@')
}

/// Eşin dağıttığı `platform` paketinin sürümü.
pub(super) fn peer_offers(p: &Peer, platform: &str) -> Option<String> {
    if let Some(v) = p.pkgs.iter().find_map(|e| entry_version(e, platform)) {
        return Some(v.to_string());
    }
    // Eski sürümler (1.1.0) yalnızca Windows paketini `pkg` alanıyla duyurur.
    (p.pkgs.is_empty() && platform == update::WINDOWS_X64 && !p.pkg.is_empty()).then(|| p.pkg.clone())
}

/// Eşin güncelleme platformu (yeni sürümler duyurur; eskilerde yalnızca Windows paketi vardı).
pub(super) fn peer_platform(p: &Peer) -> Option<String> {
    if !p.plat.is_empty() {
        return Some(p.plat.clone());
    }
    update::platform_of_os(&p.os).map(str::to_string)
}

/// Duyurudaki paket listesini temizler: bilinmeyen platform ve geçersiz sürüm atılır.
pub(super) fn sanitize_pkgs(list: &mut Vec<String>) {
    list.retain(|e| {
        e.split_once('@').is_some_and(|(p, v)| update::valid_platform(p) && update::parse_version(v).is_some())
    });
    list.truncate(update::PLATFORMS.len());
}

fn newest<'a>(a: Option<&'a str>, b: &'a str) -> &'a str {
    match a {
        Some(a) if update::is_newer(a, b) => a,
        _ => b,
    }
}

impl Node {
    pub(super) fn package_path(&self, platform: &str) -> PathBuf {
        self.upd.dir.join(format!("{platform}.nbupdate"))
    }

    pub(super) fn update_key(&self) -> Vec<u8> {
        self.upd.key.lock().unwrap().clone()
    }

    fn cached(&self, platform: &str) -> Option<String> {
        self.upd.pkgs.lock().unwrap().get(platform).map(|h| h.version.clone())
    }

    /// Önbellekteki paketleri yükler. 1.1.0'ın `package.nbupdate` dosyası platform adına taşınır;
    /// bu cihazın platformu için kullanılan sürümden eski paket silinir.
    pub(super) fn load_cached_packages(&self) {
        let key = self.update_key();
        let legacy = self.upd.dir.join("package.nbupdate");
        if legacy.exists() {
            match update::open_verified(&legacy, &key) {
                Ok((h, _)) => {
                    let _ = std::fs::rename(&legacy, self.package_path(h.platform()));
                }
                Err(_) => {
                    let _ = std::fs::remove_file(&legacy);
                }
            }
        }
        let own = update::current_platform();
        for platform in update::PLATFORMS {
            let path = self.package_path(platform);
            if !path.exists() {
                continue;
            }
            match update::open_verified(&path, &key) {
                Ok((h, _)) if h.platform() == platform && !(own == Some(platform) && update::is_newer(CURRENT_VERSION, &h.version)) => {
                    self.upd.pkgs.lock().unwrap().insert(platform.to_string(), h);
                }
                _ => {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }

    /// Duyuru alanları: (`pkg` = Windows paketi, eski sürümler için; `pkgs`; `plat`).
    pub(super) fn announce_update_fields(&self) -> (String, Vec<String>, String) {
        let pkgs = self.upd.pkgs.lock().unwrap();
        let legacy = pkgs.get(update::WINDOWS_X64).map(|h| h.version.clone()).unwrap_or_default();
        let mut list: Vec<String> = pkgs.iter().map(|(p, h)| format!("{p}@{}", h.version)).collect();
        list.sort();
        (legacy, list, update::current_platform().unwrap_or_default().to_string())
    }

    /// Kurulmayı bekleyen (çalışandan yeni) güncelleme sürümü.
    pub fn pending_update(&self) -> Option<String> {
        let own = update::current_platform()?;
        self.cached(own).filter(|v| update::is_newer(v, CURRENT_VERSION))
    }

    /// Kullanıcı güncellemeyi onayladı mı (paket hazır olunca kurulur)?
    pub fn install_wanted(&self) -> bool {
        self.upd.install_wanted.load(Ordering::Relaxed)
    }

    pub fn clear_install_wanted(&self) {
        self.upd.install_wanted.store(false, Ordering::Relaxed);
        self.emit_update_state();
    }

    pub fn update_status(&self) -> UpdateStatus {
        let own = update::current_platform();
        let ready = self.pending_update();
        let online_latest = self.upd.online.lock().unwrap().latest.clone();
        let peers: Vec<Peer> = self.peers().into_iter().filter(|p| !p.blocked).collect();

        // Önerilecek sürüm: hazır paket > ağdaki paket/sürüm > GitHub.
        let mut available: Option<(String, Option<String>)> = ready.clone().map(|v| (v, None));
        let mut consider = |v: &str, src: Option<String>| {
            if update::is_newer(v, CURRENT_VERSION) && available.as_ref().map_or(true, |(a, _)| update::is_newer(v, a)) {
                available = Some((v.to_string(), src));
            }
        };
        if let Some(own) = own {
            for p in &peers {
                consider(&p.version, Some(p.name.clone()));
                if let Some(v) = peer_offers(p, own) {
                    consider(&v, Some(p.name.clone()));
                }
            }
            if let Some(v) = &online_latest {
                consider(v, Some("GitHub".into()));
            }
        } else {
            available = None;
        }

        let serving = self.announce_update_fields().1;
        let mut latest = CURRENT_VERSION.to_string();
        for v in serving.iter().filter_map(|e| e.split_once('@').map(|(_, v)| v.to_string())).chain(online_latest).chain(peers.iter().map(|p| p.version.clone())) {
            latest = newest(Some(&v), &latest).to_string();
        }
        let s = self.settings();
        let snoozed = available.as_ref().is_some_and(|(v, _)| s.update_snooze == *v && now_ms().saturating_sub(s.update_snooze_at) < SNOOZE_MS);
        UpdateStatus {
            current: CURRENT_VERSION.to_string(),
            platform: own.map(str::to_string),
            ready,
            source: available.as_ref().and_then(|(_, s)| s.clone()),
            available: available.map(|(v, _)| v),
            latest,
            downloading: self.upd.fetching.load(Ordering::Relaxed) || self.upd.online.lock().unwrap().running,
            install_wanted: self.install_wanted(),
            serving,
            offer: self.upd.offer.lock().unwrap().clone(),
            snoozed,
            online: s.update_online,
        }
    }

    pub(super) fn emit_update_state(&self) {
        self.emit("update-state", json!(self.update_status()));
    }

    fn package_ready(&self, h: &PackageHeader) {
        self.upd.pkgs.lock().unwrap().insert(h.platform().to_string(), h.clone());
        if update::current_platform() == Some(h.platform()) && update::is_newer(&h.version, CURRENT_VERSION) {
            self.emit("update-ready", json!({ "version": h.version }));
        }
        self.emit_update_state();
    }

    /// Doğrulanmış paketi önbelleğe koyar (`src` taşınır).
    fn store_package(&self, src: &Path, h: &PackageHeader) -> Result<(), String> {
        std::fs::rename(src, self.package_path(h.platform())).map_err(|e| e.to_string())?;
        self.package_ready(h);
        Ok(())
    }

    /// Yayıncının verdiği .nbupdate dosyasını doğrulayıp önbelleğe alır (ve dağıtmaya başlar).
    pub fn import_update(&self, path: &Path) -> Result<PackageHeader, String> {
        let key = self.update_key();
        let (h, _) = update::open_verified(path, &key)?;
        let platform = h.platform().to_string();
        if update::current_platform() == Some(platform.as_str()) && update::is_newer(CURRENT_VERSION, &h.version) {
            return Err(format!("Bu paket ({}) kullandığınız sürümden ({CURRENT_VERSION}) eski", h.version));
        }
        if let Some(cur) = self.cached(&platform) {
            if !update::is_newer(&h.version, &cur) {
                return if cur == h.version { Ok(h) } else { Err(format!("Zaten daha yeni bir paket var ({cur})")) };
            }
        }
        let tmp = self.upd.dir.join(format!("import-{platform}.tmp"));
        std::fs::copy(path, &tmp).map_err(|e| format!("Paket kopyalanamadı: {e}"))?;
        // Kopyalanan dosya yeniden doğrulanır (kopyalarken değiştirilmiş olabilir).
        match update::open_verified(&tmp, &key) {
            Ok((h2, _)) if h2 == h => {}
            Ok(_) => {
                let _ = std::fs::remove_file(&tmp);
                return Err("Paket kopyalanırken değişti".into());
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
        }
        self.store_package(&tmp, &h)?;
        Ok(h)
    }

    /// Gelen kutusu: `updates/inbox` klasörüne bırakılan .nbupdate paketlerini içe aktarır.
    /// Yayın betiği (release.ps1) yeni paketi buraya koyar. İmza her zamanki gibi doğrulanır.
    pub fn check_update_inbox(&self) {
        let inbox = self.upd.dir.join("inbox");
        let Ok(entries) = std::fs::read_dir(&inbox) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()).map_or(true, |e| !e.eq_ignore_ascii_case("nbupdate")) {
                continue;
            }
            match self.import_update(&path) {
                Ok(h) => eprintln!("[nearby] gelen kutusundan güncelleme alındı: {} {}", h.platform(), h.version),
                Err(e) => eprintln!("[nearby] gelen kutusundaki paket kullanılamadı ({}): {e}", path.display()),
            }
            let _ = std::fs::remove_file(&path);
        }
    }

    /// Ağdan aranacak paketler: (platform, bundan yeni olmalı).
    fn fetch_targets(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        if let Some(own) = update::current_platform() {
            out.push((own.to_string(), newest(self.cached(own).as_deref(), CURRENT_VERSION).to_string()));
        }
        let mut wanted = self.upd.wanted.lock().unwrap();
        wanted.retain(|_, t| t.elapsed() < WANTED_TTL);
        for p in wanted.keys() {
            if !out.iter().any(|(x, _)| x == p) {
                out.push((p.clone(), self.cached(p).unwrap_or_else(|| "0.0.0".into())));
            }
        }
        out
    }

    /// Ağda daha yeni paket dağıtan bir cihaz varsa arka planda indirir.
    pub fn check_for_updates(self: &Arc<Self>) {
        if self.upd.fetching.load(Ordering::Relaxed) {
            return;
        }
        let peers = self.peers();
        let mut job = None;
        for (platform, floor) in self.fetch_targets() {
            let best = peers
                .iter()
                .filter(|p| !p.blocked)
                .filter_map(|p| peer_offers(p, &platform).map(|v| (p, v)))
                .filter(|(_, v)| update::is_newer(v, &floor))
                .filter(|(p, v)| {
                    let fails = self.upd.failures.lock().unwrap();
                    fails.get(&format!("{}@{platform}@{v}", p.fingerprint)).map_or(true, |t| t.elapsed() > FETCH_BACKOFF)
                })
                .max_by_key(|(_, v)| update::parse_version(v));
            if let Some((p, v)) = best {
                job = Some((p.clone(), platform, floor, v));
                break;
            }
        }
        let Some((peer, platform, floor, version)) = job else { return };
        if self.upd.fetching.swap(true, Ordering::Relaxed) {
            return;
        }
        self.emit_update_state();
        let node = self.clone();
        tokio::spawn(async move {
            let res = node.fetch_update(&peer, &platform, &floor).await;
            node.upd.fetching.store(false, Ordering::Relaxed);
            if let Err(e) = res {
                eprintln!("[nearby] güncelleme indirilemedi ({}): {e}", peer.name);
                node.upd.failures.lock().unwrap().insert(format!("{}@{platform}@{version}", peer.fingerprint), Instant::now());
                // Kullanıcı güncellemek istiyorsa başka bir kaynak (GitHub) dene.
                if node.install_wanted() && update::current_platform() == Some(platform.as_str()) {
                    node.force_online_check();
                }
            }
            node.emit_update_state();
        });
    }

    /// Eşten `platform` paketini indirir; `floor`dan yeni değilse reddeder.
    pub(super) async fn fetch_update(&self, peer: &Peer, platform: &str, floor: &str) -> Result<PackageHeader, String> {
        let mut stream = self.connect(&self.candidates(peer), Some(peer.fingerprint.clone())).await?;
        // Eski sürümler (paket listesi duyurmayanlar) yalnızca Windows paketi verir.
        let req = if peer.pkgs.is_empty() {
            if platform != update::WINDOWS_X64 {
                return Err("bu cihaz yalnızca Windows paketi dağıtır".into());
            }
            Message::UpdateRequest
        } else {
            Message::UpdateRequestFor { platform: platform.to_string() }
        };
        write_msg(&mut stream, &req).await.map_err(|e| e.to_string())?;
        let reply = timeout(Duration::from_secs(10), read_msg(&mut stream))
            .await
            .map_err(|_| "yanıt yok".to_string())?
            .map_err(|e| e.to_string())?;
        let header = match reply {
            Message::UpdateOffer { header } => header,
            Message::UpdateNone => return Err("karşı tarafta paket yok".into()),
            _ => return Err("beklenmeyen yanıt".into()),
        };
        // İmzayı veri indirmeden önce kontrol et: sahte paket için tek bayt bile yazılmaz.
        let key = self.update_key();
        update::verify_header(&header, &key)?;
        if header.platform() != platform {
            return Err("başka bir platformun paketi geldi".into());
        }
        if !update::is_newer(&header.version, floor) {
            return Err("paket yeni değil".into());
        }

        let tmp = self.upd.dir.join(format!("download-{platform}.tmp"));
        let res = async {
            let mut head = Vec::new();
            update::write_header(&mut head, &header).map_err(|e| e.to_string())?;
            let mut w = BufWriter::new(tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?);
            w.write_all(&head).await.map_err(|e| e.to_string())?;
            let mut remaining = header.size;
            let mut buf = vec![0u8; 256 * 1024];
            while remaining > 0 {
                let want = remaining.min(buf.len() as u64) as usize;
                let n = timeout(Duration::from_secs(30), stream.read(&mut buf[..want]))
                    .await
                    .map_err(|_| "indirme durdu".to_string())?
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    return Err("bağlantı erken kapandı".to_string());
                }
                w.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
                remaining -= n as u64;
            }
            w.flush().await.map_err(|e| e.to_string())?;
            drop(w.into_inner().into_std().await);

            // Tam doğrulama (imza + SHA-256 + boyut), sonra önbelleğe al.
            let (path, key2) = (tmp.clone(), key.clone());
            let (verified, _) = tokio::task::spawn_blocking(move || update::open_verified(&path, &key2))
                .await
                .map_err(|e| e.to_string())??;
            if verified != header {
                return Err("başlık uyuşmuyor".into());
            }
            self.store_package(&tmp, &header)
        }
        .await;
        if res.is_err() {
            let _ = tokio::fs::remove_file(&tmp).await;
        }
        res.map(|_| header)
    }

    /// Eşe `platform` paketini gönderir (UpdateOffer + ham kurulum baytları) ya da UpdateNone.
    pub(super) async fn serve_update(&self, wr: &mut SrvWrite, platform: &str) -> Result<(), String> {
        if !update::valid_platform(platform) {
            return write_msg(wr, &Message::UpdateNone).await.map_err(|e| e.to_string());
        }
        let path = self.package_path(platform);
        let key = self.update_key();
        let p2 = path.clone();
        let cached = tokio::task::spawn_blocking(move || update::open_verified(&p2, &key).ok())
            .await
            .map_err(|e| e.to_string())?;
        let Some((header, offset)) = cached else {
            return write_msg(wr, &Message::UpdateNone).await.map_err(|e| e.to_string());
        };
        write_msg(wr, &Message::UpdateOffer { header: header.clone() }).await.map_err(|e| e.to_string())?;
        let mut f = tokio::fs::File::open(&path).await.map_err(|e| e.to_string())?;
        f.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| e.to_string())?;
        let mut limited = f.take(header.size);
        tokio::io::copy(&mut limited, wr).await.map_err(|e| e.to_string())?;
        wr.flush().await.map_err(|e| e.to_string())?;
        let _ = wr.shutdown().await;
        Ok(())
    }

    // ───────────────────────────── İnternet (GitHub) ─────────────────────────────

    /// Zamanı geldiyse (ve ayarda açıksa) son yayını GitHub'dan arka planda denetler.
    pub fn online_tick(self: &Arc<Self>) {
        if !self.settings().update_online {
            return;
        }
        {
            let o = self.upd.online.lock().unwrap();
            if o.running || Instant::now() < o.next {
                return;
            }
        }
        self.spawn_online_check();
    }

    /// Ayardan bağımsız, hemen denetle (kullanıcı "Güncelle" ya da "Güncellemeyi gönder" dedi).
    pub fn force_online_check(self: &Arc<Self>) {
        if self.upd.online.lock().unwrap().running {
            return;
        }
        self.spawn_online_check();
    }

    fn spawn_online_check(self: &Arc<Self>) {
        {
            let mut o = self.upd.online.lock().unwrap();
            if o.running {
                return;
            }
            o.running = true;
        }
        self.emit_update_state();
        let node = self.clone();
        tokio::task::spawn_blocking(move || {
            let res = node.online_check();
            {
                let mut o = node.upd.online.lock().unwrap();
                o.running = false;
                o.next = Instant::now() + if res.is_ok() { ONLINE_INTERVAL } else { ONLINE_RETRY };
            }
            if let Err(e) = &res {
                eprintln!("[nearby] internetten güncelleme denetlenemedi: {e}");
            }
            // Kullanıcı güncellemek istedi ama paket hiçbir yerden gelmedi.
            if node.install_wanted() && node.pending_update().is_none() && !node.upd.fetching.load(Ordering::Relaxed) {
                let lan = update::current_platform().is_some_and(|own| {
                    node.peers().iter().any(|p| !p.blocked && peer_offers(p, own).is_some_and(|v| update::is_newer(&v, CURRENT_VERSION)))
                });
                if !lan {
                    node.upd.install_wanted.store(false, Ordering::Relaxed);
                    let msg = match res {
                        Err(e) => format!("Güncelleme indirilemedi: {e}"),
                        Ok(_) => "Bu cihaz için daha yeni bir paket bulunamadı".to_string(),
                    };
                    node.emit("update-error", json!({ "message": msg }));
                }
            }
            node.emit_update_state();
        });
    }

    fn http_agent(&self) -> ureq::Agent {
        ureq::Agent::config_builder()
            .https_only(cfg!(not(test)))
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_recv_response(Some(Duration::from_secs(30)))
            .timeout_global(Some(Duration::from_secs(20 * 60)))
            .user_agent("Nearby-updater")
            .build()
            .into()
    }

    /// Son yayını sorar; bu cihazın, ağda eski sürümde kalmış cihazların ve istenen platformların
    /// paketlerini (ağda zaten dağıtılmıyorsa) indirir. Bu cihazın paketi gerekip
    /// indirilemediyse hata döner.
    pub(super) fn online_check(&self) -> Result<(), String> {
        #[derive(Deserialize)]
        struct Asset {
            name: String,
            browser_download_url: String,
        }
        #[derive(Deserialize)]
        struct Release {
            tag_name: String,
            #[serde(default)]
            assets: Vec<Asset>,
        }
        let agent = self.http_agent();
        let api = self.upd.release_api.lock().unwrap().clone();
        let text = agent
            .get(&api)
            .header("Accept", "application/vnd.github+json")
            .call()
            .map_err(|e| format!("yayın bilgisi alınamadı: {e}"))?
            .body_mut()
            .with_config()
            .limit(4 * 1024 * 1024)
            .read_to_string()
            .map_err(|e| format!("yayın bilgisi okunamadı: {e}"))?;
        let release: Release = serde_json::from_str(&text).map_err(|e| format!("yayın bilgisi okunamadı: {e}"))?;
        let version = release.tag_name.trim_start_matches('v').to_string();
        if update::parse_version(&version).is_none() {
            return Err(format!("geçersiz sürüm etiketi: {}", release.tag_name));
        }
        self.upd.online.lock().unwrap().latest = Some(version.clone());

        let own = update::current_platform();
        let peers: Vec<Peer> = self.peers().into_iter().filter(|p| !p.blocked).collect();
        let has = |platform: &str| self.cached(platform).is_some_and(|v| !update::is_newer(&version, &v));
        let lan_has = |platform: &str| peers.iter().any(|p| peer_offers(p, platform).is_some_and(|v| !update::is_newer(&version, &v)));
        let mut needed: Vec<String> = Vec::new();
        if let Some(own) = own {
            if update::is_newer(&version, CURRENT_VERSION) && !has(own) && !lan_has(own) {
                needed.push(own.to_string());
            }
        }
        for p in &peers {
            if let Some(plat) = peer_platform(p) {
                if update::valid_platform(&plat) && update::is_newer(&version, &p.version) && !has(&plat) && !lan_has(&plat) && !needed.contains(&plat) {
                    needed.push(plat);
                }
            }
        }
        for plat in self.upd.wanted.lock().unwrap().keys() {
            if !has(plat) && !needed.contains(plat) {
                needed.push(plat.clone());
            }
        }

        let mut own_err = None;
        for plat in needed {
            let name = update::asset_name(&version, &plat);
            let res = match release.assets.iter().find(|a| a.name == name) {
                Some(a) => self.download_package(&agent, &a.browser_download_url, &plat, &version),
                None => Err(format!("yayında {name} yok")),
            };
            match res {
                Ok(()) => eprintln!("[nearby] GitHub'dan güncelleme paketi alındı: {plat} {version}"),
                Err(e) => {
                    eprintln!("[nearby] {plat} paketi indirilemedi: {e}");
                    if own == Some(plat.as_str()) {
                        own_err = Some(e);
                    }
                }
            }
        }
        own_err.map_or(Ok(()), Err)
    }

    /// Paketi indirir; başlığın imzası, platformu ve sürümü veri indirilmeden önce denetlenir.
    fn download_package(&self, agent: &ureq::Agent, url: &str, platform: &str, version: &str) -> Result<(), String> {
        let resp = agent.get(url).call().map_err(|e| e.to_string())?;
        let mut body = resp.into_body().into_reader();
        let (header, _) = update::read_header(&mut body)?;
        let key = self.update_key();
        update::verify_header(&header, &key)?;
        if header.platform() != platform || header.version != version {
            return Err("paket başlığı yayınla uyuşmuyor".into());
        }
        let tmp = self.upd.dir.join(format!("online-{platform}.tmp"));
        let res = (|| {
            let mut w = std::io::BufWriter::new(std::fs::File::create(&tmp).map_err(|e| e.to_string())?);
            update::write_header(&mut w, &header).map_err(|e| e.to_string())?;
            let n = std::io::copy(&mut (&mut body).take(header.size), &mut w).map_err(|e| e.to_string())?;
            if n != header.size {
                return Err("indirme yarıda kaldı".to_string());
            }
            w.flush().map_err(|e| e.to_string())?;
            drop(w);
            let (verified, _) = update::open_verified(&tmp, &key)?;
            if verified != header {
                return Err("başlık uyuşmuyor".into());
            }
            self.store_package(&tmp, &header)
        })();
        if res.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        res
    }

    // ───────────────────────────── Onay ve teklif ─────────────────────────────

    /// Kullanıcı "Güncelle" dedi: paket hazırsa hemen kurulabilir; değilse ağdan ya da
    /// GitHub'dan indirilir ve hazır olunca kurulur (lib.rs). Dönen değer: "ready" | "downloading".
    pub fn request_update(self: &Arc<Self>) -> Result<&'static str, String> {
        let Some(own) = update::current_platform() else {
            return Err("Bu kurulum kendini güncelleyemiyor; yeni sürümü elle kurun".into());
        };
        self.upd.install_wanted.store(true, Ordering::Relaxed);
        if self.pending_update().is_some() {
            self.emit_update_state();
            return Ok("ready");
        }
        let lan = self.peers().iter().any(|p| !p.blocked && peer_offers(p, own).is_some_and(|v| update::is_newer(&v, CURRENT_VERSION)));
        if lan {
            self.upd.failures.lock().unwrap().clear();
            self.check_for_updates();
        } else {
            self.force_online_check();
        }
        self.emit_update_state();
        Ok("downloading")
    }

    /// "Sonra": bu sürüm 24 saat önerilmez; bekleyen teklif kapanır.
    pub fn snooze_update(&self, version: &str) {
        self.upd.install_wanted.store(false, Ordering::Relaxed);
        *self.upd.offer.lock().unwrap() = None;
        let at = now_ms();
        let v = version.to_string();
        self.update_settings(|s| {
            s.update_snooze = v;
            s.update_snooze_at = at;
        });
        self.emit_update_state();
    }

    /// Gelen teklifi kabul et: paket teklif edenden (yoksa ağdan/GitHub'dan) indirilip kurulur.
    pub fn accept_update_offer(self: &Arc<Self>) -> Result<&'static str, String> {
        let offer = self.upd.offer.lock().unwrap().take();
        let Some(own) = update::current_platform() else {
            return Err("Bu kurulum kendini güncelleyemiyor; yeni sürümü elle kurun".into());
        };
        self.upd.install_wanted.store(true, Ordering::Relaxed);
        if self.pending_update().is_some() {
            self.emit_update_state();
            return Ok("ready");
        }
        let from = offer.and_then(|o| self.peers().into_iter().find(|p| p.fingerprint == o.from_fp));
        match from {
            Some(peer) if !self.upd.fetching.swap(true, Ordering::Relaxed) => {
                self.emit_update_state();
                let node = self.clone();
                tokio::spawn(async move {
                    let res = node.fetch_update(&peer, own, CURRENT_VERSION).await;
                    node.upd.fetching.store(false, Ordering::Relaxed);
                    if let Err(e) = res {
                        eprintln!("[nearby] teklif edilen güncelleme indirilemedi ({}): {e}", peer.name);
                        node.request_update().ok();
                    }
                    node.emit_update_state();
                });
                Ok("downloading")
            }
            _ => self.request_update(),
        }
    }

    /// Eşten gelen güncelleme teklifi (UpdatePush).
    pub(super) fn accept_update_push(&self, client_fp: &str, device: &DeviceInfo, version: &str, platform: &str) -> Message {
        let reject = |r: &str| Message::ChatReject { reason: r.into() };
        if self.is_blocked(client_fp) {
            return reject("blocked");
        }
        if update::current_platform() != Some(platform) || !update::is_newer(version, CURRENT_VERSION) {
            return reject("not_needed");
        }
        let name = sanitize_name(&device.name);
        let offer = Offer { from_fp: client_fp.to_string(), from_name: name.clone(), version: version.to_string() };
        let fresh = {
            let mut cur = self.upd.offer.lock().unwrap();
            let fresh = cur.as_ref().map_or(true, |c| c.from_fp != offer.from_fp || c.version != offer.version);
            *cur = Some(offer);
            fresh
        };
        if fresh {
            let body = if crate::i18n::is_en() {
                format!("{name} is offering Nearby {version}. Open Nearby to update.")
            } else {
                format!("{name} size Nearby {version} güncellemesini gönderiyor. Güncellemek için Nearby'ı açın.")
            };
            self.notify_to(crate::i18n::l("Güncelleme teklifi", "Update offer"), &body, json!({ "view": "main" }));
            self.emit_update_state();
        }
        Message::UpdatePushAck
    }

    /// `platform` paketini `floor`dan yeni olarak edinir: önbellek, ağdaki bir eş ya da GitHub.
    pub(super) async fn ensure_package(self: &Arc<Self>, platform: &str, floor: &str, exclude_fp: &str) -> Result<String, String> {
        let good = |n: &Node| n.cached(platform).filter(|v| update::is_newer(v, floor));
        if let Some(v) = good(self) {
            return Ok(v);
        }
        let source = self
            .peers()
            .into_iter()
            .filter(|p| !p.blocked && p.fingerprint != exclude_fp)
            .filter_map(|p| peer_offers(&p, platform).map(|v| (p, v)))
            .filter(|(_, v)| update::is_newer(v, floor))
            .max_by_key(|(_, v)| update::parse_version(v));
        if let Some((peer, _)) = source {
            if let Ok(h) = self.fetch_update(&peer, platform, floor).await {
                return Ok(h.version);
            }
        }
        // GitHub: istenen platform olarak işaretle ve denetimi bekle.
        self.upd.wanted.lock().unwrap().insert(platform.to_string(), Instant::now());
        let started = Instant::now();
        while self.upd.online.lock().unwrap().running && started.elapsed() < Duration::from_secs(600) {
            sleep(Duration::from_millis(300)).await;
        }
        let node = self.clone();
        let res = {
            self.upd.online.lock().unwrap().running = true;
            let r = tokio::task::spawn_blocking(move || node.online_check()).await.map_err(|e| e.to_string());
            let mut o = self.upd.online.lock().unwrap();
            o.running = false;
            o.next = Instant::now() + ONLINE_INTERVAL;
            r
        };
        if let Some(v) = good(self) {
            return Ok(v);
        }
        Err(match res {
            Ok(Err(e)) | Err(e) => format!("Bu cihaza uygun güncelleme paketi bulunamadı ({e})"),
            Ok(Ok(())) => "Bu cihaza uygun güncelleme paketi bulunamadı. Ağda paketi olan ya da internete bağlı bir Nearby gerekiyor".into(),
        })
    }

    /// Kişi kartındaki "Güncellemeyi gönder". Dönen değer: "sent" (karşı taraf onaylayınca
    /// kurulur) | "auto" (eski sürüm: paketi ağdan kendiliğinden alıp kurar).
    pub async fn send_update(self: &Arc<Self>, peer_id: &str) -> Result<(String, &'static str), String> {
        let peer = self.peer(peer_id).ok_or("Kişi çevrimdışı")?;
        if self.is_blocked(&peer.fingerprint) {
            return Err("Bu kişiyi engellediniz".into());
        }
        let platform = peer_platform(&peer).ok_or("Bu cihazın sistemi için güncelleme paketi yayınlanmıyor")?;
        if !update::valid_platform(&platform) {
            return Err("Bu cihazın sistemi için güncelleme paketi yayınlanmıyor".into());
        }
        let version = self.ensure_package(&platform, &peer.version, &peer.fingerprint).await?;
        self.emit_update_state();
        if peer.plat.is_empty() {
            // 1.1.0 ve öncesi teklif mesajını tanımaz; duyurudaki paketi görünce kendiliğinden alır.
            return Ok((version, "auto"));
        }
        let mut stream = self.connect(&self.candidates(&peer), Some(peer.fingerprint.clone())).await?;
        let msg = Message::UpdatePush { device: self.device_info(), version: version.clone(), platform };
        write_msg(&mut stream, &msg).await.map_err(|e| e.to_string())?;
        let reply = timeout(Duration::from_secs(10), read_msg(&mut stream))
            .await
            .map_err(|_| "Yanıt gelmedi".to_string())?
            .map_err(|e| e.to_string())?;
        match reply {
            Message::UpdatePushAck => Ok((version, "sent")),
            Message::ChatReject { reason } => Err(match reason.as_str() {
                "not_needed" => "Bu cihaz zaten güncel".to_string(),
                "blocked" => "Bu cihaz sizden gelenleri kabul etmiyor".to_string(),
                _ => "Teklif reddedildi".to_string(),
            }),
            _ => Err("Beklenmeyen yanıt".into()),
        }
    }
}
