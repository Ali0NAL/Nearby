//! Nearby kurulum aracı.
//!
//! Markalı kurulum penceresini gösterir; asıl kurulumu, içine gömülü NSIS kurulumunu
//! (Tauri'nin ürettiği setup.exe) sessiz modda çalıştırarak yapar. Böylece kaldırma,
//! "Programlar ve Özellikler" kaydı ve uygulamanın kendi güncelleme sistemi aynen kalır.
//!
//! Komut satırı: `/S`, `/P`, `/D=...` gibi NSIS bayraklarıyla çalıştırılırsa pencere açmadan
//! bayrakları gömülü kuruluma aktarır (BT ekiplerinin toplu dağıtımı için).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

const SETUP: &[u8] = include_bytes!(env!("NEARBY_SETUP_PATH"));
const VERSION: &str = env!("NEARBY_VERSION");
const PRODUCT: &str = "Nearby";
const MAIN_EXE: &str = "nearby.exe";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Gömülü kurulumu geçici bir klasöre yazar. Klasör, dönen değer düşünce silinir.
struct Extracted {
    dir: PathBuf,
    exe: PathBuf,
}

impl Extracted {
    fn new() -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!("nearby-setup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let exe = dir.join(format!("Nearby_{VERSION}_setup.exe"));
        std::fs::write(&exe, SETUP).map_err(|e| e.to_string())?;
        Ok(Self { dir, exe })
    }
}

impl Drop for Extracted {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(windows)]
mod reg {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const UNINST: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Nearby";
    const MANU: &str = r"Software\RareLabStudios\Nearby";

    pub fn installed_version() -> Option<String> {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(UNINST).ok()?.get_value("DisplayVersion").ok()
    }

    pub fn install_dir() -> Option<String> {
        let dir: String = RegKey::predef(HKEY_CURRENT_USER).open_subkey(MANU).ok()?.get_value("").ok()?;
        (!dir.is_empty()).then_some(dir)
    }

    pub fn desktop_dir() -> Option<std::path::PathBuf> {
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders")
            .ok()?;
        key.get_value::<String, _>("Desktop").ok().map(Into::into)
    }
}

#[cfg(not(windows))]
mod reg {
    pub fn installed_version() -> Option<String> {
        None
    }
    pub fn install_dir() -> Option<String> {
        None
    }
    pub fn desktop_dir() -> Option<std::path::PathBuf> {
        None
    }
}

fn default_dir() -> String {
    std::env::var("LOCALAPPDATA").map(|d| format!(r"{d}\{PRODUCT}")).unwrap_or_default()
}

/// "1.2.3" biçimindeki iki sürümü karşılaştırır.
fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| s.split(['.', '-', '+']).take(3).map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parse(a).cmp(&parse(b))
}

#[derive(Serialize)]
struct Info {
    version: &'static str,
    /// Kurulu sürüm (yoksa null).
    installed: Option<String>,
    /// "install" | "update" | "repair" | "newer"
    mode: &'static str,
    dir: String,
    /// Kurulum yeri değiştirilebilir mi (zaten kuruluysa aynı yere kurulur).
    dir_locked: bool,
}

#[tauri::command]
fn info() -> Info {
    let installed = reg::installed_version();
    let mode = match &installed {
        None => "install",
        Some(v) => match cmp_version(VERSION, v) {
            std::cmp::Ordering::Greater => "update",
            std::cmp::Ordering::Equal => "repair",
            std::cmp::Ordering::Less => "newer",
        },
    };
    let existing = installed.as_ref().and_then(|_| reg::install_dir());
    Info {
        version: VERSION,
        dir_locked: existing.is_some(),
        dir: existing.unwrap_or_else(default_dir),
        installed,
        mode,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    dir: String,
    desktop_shortcut: bool,
}

/// Kurulumu yapar, kurulan programın yolunu döndürür.
#[tauri::command]
async fn install(opts: Options) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run_install(opts))
        .await
        .map_err(|e| e.to_string())?
}

fn run_install(opts: Options) -> Result<String, String> {
    let dir = opts.dir.trim().trim_end_matches(['\\', '/']).to_string();
    if dir.is_empty() {
        return Err("dir".into());
    }
    let shortcut = reg::desktop_dir().map(|d| d.join(format!("{PRODUCT}.lnk")));
    let had_shortcut = shortcut.as_ref().is_some_and(|p| p.exists());

    let setup = Extracted::new()?;
    let mut cmd = Command::new(&setup.exe);
    cmd.arg("/S");
    // NSIS kuralı: /D= en sonda ve tırnaksız olmalı (boşluklu yollar dahil).
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(format!("/D={dir}"));
    }
    let status = hidden(&mut cmd).status().map_err(|e| e.to_string())?;
    match status.code() {
        Some(0) => {}
        Some(2) => return Err("newer".into()),
        Some(c) => return Err(format!("code:{c}")),
        None => return Err("code:?".into()),
    }

    // Sessiz kurulum masaüstü kısayolunu her zaman açar; istenmediyse (ve önceden yoksa) kaldır.
    if !opts.desktop_shortcut && !had_shortcut {
        if let Some(p) = shortcut {
            let _ = std::fs::remove_file(p);
        }
    }
    let installed = reg::install_dir().unwrap_or(dir);
    Ok(Path::new(&installed).join(MAIN_EXE).display().to_string())
}

#[tauri::command]
fn launch(app: tauri::AppHandle, exe: String) -> Result<(), String> {
    Command::new(&exe).spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

/// Pencere açmadan gömülü kurulumu verilen bayraklarla çalıştırır; çıkış kodunu döndürür.
fn passthrough(args: &[String]) -> i32 {
    let Ok(setup) = Extracted::new() else { return 1 };
    let mut cmd = Command::new(&setup.exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        for a in args {
            cmd.raw_arg(a);
        }
    }
    #[cfg(not(windows))]
    cmd.args(args);
    hidden(&mut cmd).status().ok().and_then(|s| s.code()).unwrap_or(1)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a.starts_with('/')) {
        std::process::exit(passthrough(&args));
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![info, install, launch])
        .run(tauri::generate_context!())
        .expect("kurulum penceresi açılamadı");
}

#[cfg(test)]
mod tests {
    use super::cmp_version;
    use std::cmp::Ordering::*;

    #[test]
    fn versions() {
        assert_eq!(cmp_version("1.2.0", "1.1.9"), Greater);
        assert_eq!(cmp_version("1.10.0", "1.9.0"), Greater);
        assert_eq!(cmp_version("1.1.0", "1.1.0"), Equal);
        assert_eq!(cmp_version("1.0.0", "1.1.0"), Less);
    }
}
