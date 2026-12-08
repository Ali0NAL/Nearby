"""Kurulum aracı (NSIS) görsellerini üretir: src-tauri/installer/{sidebar,header}.bmp

Kullanım:  py -3.9 tools/installer-art.py      (Pillow gerekir: pip install pillow)

NSIS yalnızca 24 bit BMP kabul eder. Ölçüler Modern UI'ın beklediği temel boyutlardır:
  sidebar.bmp  164x314  karşılama / bitiş sayfasının sol paneli
  header.bmp   150x57   diğer sayfaların üst şeridi (solda)
Çizimler 4 kat büyük yapılıp küçültülür, böylece kenarlar yumuşak olur.
Logo olarak src-tauri/icons/icon.png kullanılır; simge değişirse betiği yeniden çalıştırın.
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "src-tauri", "installer")
ICON = os.path.join(ROOT, "src-tauri", "icons", "icon.png")
S = 4  # süper örnekleme

INK = (25, 25, 24)
MUTED = (108, 107, 102)
FONTS = "C:/Windows/Fonts/"


def font(name, size):
    return ImageFont.truetype(FONTS + name, size * S)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def paste_icon(img, x, y, size):
    """Uygulama simgesini (icons/icon.png, app-icon.svg'den üretilmiş) birebir yerleştirir."""
    icon = Image.open(ICON).convert("RGBA").resize((round(size), round(size)), Image.LANCZOS)
    img.paste(icon, (round(x), round(y)), icon)


def text_center(d, y, s, f, fill, width):
    w = d.textlength(s, font=f)
    d.text(((width - w) / 2, y), s, font=f, fill=fill)


def sidebar():
    W, H = 164 * S, 314 * S
    img = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(img)
    top, bottom = (101, 88, 224), (38, 31, 112)
    for y in range(H):
        d.line([(0, y), (W, y)], fill=lerp(top, bottom, y / (H - 1)))

    # Arka planda logodan türeyen, çok soluk büyük yaylar (sinyal hissi).
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    cx, cy = W / 2, 112 * S
    for i, r in enumerate((150, 118, 88)):
        g.ellipse([cx - r * S, cy - r * S, cx + r * S, cy + r * S], outline=(255, 255, 255, 14 + i * 6), width=S)
    img.paste(glow, (0, 0), glow)
    d = ImageDraw.Draw(img)

    # Logo kutusu
    box = 68 * S
    paste_icon(img, (W - box) / 2, 78 * S, box)

    text_center(d, 160 * S, "Nearby", font("seguisb.ttf", 20), (255, 255, 255), W)
    text_center(d, 189 * S, "Yerel ağda dosya paylaşımı", font("segoeui.ttf", 8), (214, 210, 250), W)
    text_center(d, 201 * S, "Local file sharing", font("segoeui.ttf", 8), (176, 170, 236), W)

    # Alt imza: ince çizgi ve küçük yayıncı adı
    d.line([(W / 2 - 18 * S, 280 * S), (W / 2 + 18 * S, 280 * S)], fill=(124, 114, 220), width=S)
    text_center(d, 287 * S, "RareLabStudios", font("segoeui.ttf", 7), (170, 163, 232), W)
    return img.resize((164, 314), Image.LANCZOS)


def header():
    W, H = 150 * S, 57 * S
    img = Image.new("RGB", (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    box = 38 * S
    paste_icon(img, 10 * S, (H - box) / 2, box)
    d.text((54 * S, 13 * S), "Nearby", font=font("seguisb.ttf", 14), fill=INK)
    d.text((55 * S, 33 * S), "RareLabStudios", font=font("segoeui.ttf", 7), fill=MUTED)
    return img.resize((150, 57), Image.LANCZOS)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    sidebar().save(os.path.join(OUT, "sidebar.bmp"))
    header().save(os.path.join(OUT, "header.bmp"))
    print("Yazıldı:", OUT)
