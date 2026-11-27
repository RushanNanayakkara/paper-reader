"""Draw the app icon (a page with lines, one highlighted as being read) and write
assets/icon.png, icon.ico and icon.icns.  Needs Pillow:  python tools/make_icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
S = 1024  # draw large, then downscale for smooth edges

ACCENT = (194, 65, 12)     # same orange as the app
PAPER = (255, 253, 249)
INK = (205, 199, 190)
HIGHLIGHT = (255, 186, 73)


def draw(size: int) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=ACCENT)          # tile
    d.rounded_rectangle([250, 180, S - 250, S - 180], radius=48, fill=PAPER)        # page
    x0, x1 = 330, S - 330
    ys = [300, 400, 500, 600, 700]
    for i, y in enumerate(ys):
        right = x1 - (140 if i == len(ys) - 1 else 0)
        if i == 2:  # the line being read
            d.rounded_rectangle([x0 - 34, y - 40, x1 + 34, y + 40], radius=26, fill=HIGHLIGHT)
            d.rounded_rectangle([x0, y - 16, right, y + 16], radius=16, fill=(120, 53, 15))
        else:
            d.rounded_rectangle([x0, y - 16, right, y + 16], radius=16, fill=INK)
    return img.resize((size, size), Image.LANCZOS)


def main():
    out = ROOT / "assets"
    out.mkdir(exist_ok=True)
    big = draw(1024)
    big.save(out / "icon.png")
    big.save(out / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    big.save(out / "icon.icns")
    print("wrote", ", ".join(p.name for p in sorted(out.iterdir())))


if __name__ == "__main__":
    main()
