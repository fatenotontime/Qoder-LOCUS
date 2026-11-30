"""Draw a reproducible handwriting-style contest fixture from public sample values."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent.parent
font_path = Path("C:/Windows/Fonts/segoepr.ttf")
if not font_path.exists():
    font_path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf")
font = ImageFont.truetype(str(font_path), 49)
small = ImageFont.truetype(str(font_path), 24)
page = Image.new("RGB", (1000, 620), "#fffaf0")
pen = ImageDraw.Draw(page)
pen.text((76, 40), "LOCUS DEMO TRANSCRIPTION", font=small, fill="#6e4a32")
pen.text((76, 81), "Prepared from a public sample, not an original notebook.", font=small, fill="#6e4a32")
for y, label in zip((152, 244, 336, 428), ("Sample: A52", "Treatment: dried", "Float duration: 90 d", "Germinated: yes")):
    pen.line((75, y + 64, 934, y + 64), fill="#ded1b8", width=2)
    pen.text((85, y), label, font=font, fill="#27263b")
pen.text((76, 561), "Darwin 1859  |  dried hazel-nut  |  competition teaching sample", font=small, fill="#6e4a32")
out = root / "originals" / "darwin-ocr-demo.png"
page.save(out, optimize=True)
