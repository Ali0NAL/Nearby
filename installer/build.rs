//! Kurulum aracı, ana uygulamanın NSIS kurulumunu (setup.exe) kendi içine gömer.
//!
//! Hangi dosyanın gömüleceği:
//! - `NEARBY_SETUP` ortam değişkeni verilmişse o dosya,
//! - yoksa `../src-tauri/target/release/bundle/nsis/Nearby_<sürüm>_x64-setup.exe`
//!   (sürüm `../src-tauri/tauri.conf.json`'dan okunur).
//! Önce ana uygulama derlenmeli: `cd src-tauri; cargo tauri build --bundles nsis`.

use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let app_conf = manifest.join("../src-tauri/tauri.conf.json");
    println!("cargo:rerun-if-changed={}", app_conf.display());
    println!("cargo:rerun-if-env-changed=NEARBY_SETUP");

    let conf: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&app_conf).expect("src-tauri/tauri.conf.json okunamadı")).unwrap();
    let version = conf["version"].as_str().expect("tauri.conf.json: version yok").to_string();

    let setup = match std::env::var_os("NEARBY_SETUP") {
        Some(p) => PathBuf::from(p),
        None => manifest.join(format!("../src-tauri/target/release/bundle/nsis/Nearby_{version}_x64-setup.exe")),
    };
    if !setup.is_file() {
        panic!(
            "\n\nGömülecek Nearby kurulumu bulunamadı: {}\nÖnce ana uygulamayı derleyin: cd src-tauri; cargo tauri build --bundles nsis\n(ya da NEARBY_SETUP ile dosyayı gösterin)\n",
            setup.display()
        );
    }
    let setup = setup.canonicalize().unwrap();
    println!("cargo:rerun-if-changed={}", setup.display());
    println!("cargo:rustc-env=NEARBY_SETUP_PATH={}", setup.display());
    println!("cargo:rustc-env=NEARBY_VERSION={version}");

    tauri_build::build();
}
