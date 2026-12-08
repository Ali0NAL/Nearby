//! Yerel (web görünümü dışındaki) metinlerin dili: tepsi menüsü, işletim sistemi bildirimleri,
//! pencere başlıkları, Gezgin menüsü.
//!
//! Arayüz kendi dilini seçer (ui/i18n.js) ve açılışta `set_language` ile buraya bildirir. O
//! gelene kadar işletim sisteminin dili kullanılır: "tr" ile başlıyorsa Türkçe, değilse İngilizce.
//! Arayüze dönen hata metinleri (`Err(...)`) Türkçe kalır; arayüz onları kendi sözlüğüyle çevirir.

use std::sync::atomic::{AtomicU8, Ordering};

const UNSET: u8 = 0;
const TR: u8 = 1;
const EN: u8 = 2;

static LANG: AtomicU8 = AtomicU8::new(UNSET);

/// Etkin dil İngilizce mi? İlk çağrıda (arayüz henüz bildirmediyse) sistem dilinden seçilir.
pub fn is_en() -> bool {
    match LANG.load(Ordering::Relaxed) {
        UNSET => {
            let v = if system_is_turkish() { TR } else { EN };
            // Bu arada arayüz dili belirlediyse onu ezme.
            let _ = LANG.compare_exchange(UNSET, v, Ordering::Relaxed, Ordering::Relaxed);
            LANG.load(Ordering::Relaxed) == EN
        }
        v => v == EN,
    }
}

/// Dili ayarlar ("tr" | "en"; başka bir değer "tr" ile başlamıyorsa İngilizce sayılır).
pub fn set(lang: &str) {
    LANG.store(code_of(lang), Ordering::Relaxed);
}

fn code_of(lang: &str) -> u8 {
    if lang.trim().to_ascii_lowercase().starts_with("tr") {
        TR
    } else {
        EN
    }
}

/// Etkin dile göre iki metinden birini seçer.
pub fn l<'a>(tr: &'a str, en: &'a str) -> &'a str {
    pick(is_en(), tr, en)
}

fn pick<'a>(en_active: bool, tr: &'a str, en: &'a str) -> &'a str {
    if en_active {
        en
    } else {
        tr
    }
}

/// Testlerde sistem dili ne olursa olsun Türkçe: mevcut testler Türkçe metinleri bekler.
#[cfg(test)]
fn system_is_turkish() -> bool {
    true
}

#[cfg(all(not(test), windows))]
fn system_is_turkish() -> bool {
    use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;
    // LOCALE_NAME_MAX_LENGTH = 85
    let mut buf = [0u16; 85];
    // SAFETY: tampon ve uzunluğu doğru veriliyor; dönen değer yazılan karakter sayısıdır (NUL dahil).
    let n = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    if n <= 0 {
        return false;
    }
    String::from_utf16_lossy(&buf[..(n as usize).saturating_sub(1)]).to_ascii_lowercase().starts_with("tr")
}

#[cfg(all(not(test), not(windows)))]
fn system_is_turkish() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|v| !v.is_empty())
        .is_some_and(|v| v.to_ascii_lowercase().starts_with("tr"))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Genel dil değiştirilmez: aynı anda çalışan diğer testler Türkçe metin bekler.
    #[test]
    fn picks_by_language() {
        assert_eq!(code_of("tr"), TR);
        assert_eq!(code_of("tr-TR"), TR);
        assert_eq!(code_of("en"), EN);
        assert_eq!(code_of("de-DE"), EN);
        assert_eq!(pick(true, "Çıkış", "Quit"), "Quit");
        assert_eq!(pick(false, "Çıkış", "Quit"), "Çıkış");
        assert!(!is_en(), "testlerde varsayılan Türkçe");
    }
}
