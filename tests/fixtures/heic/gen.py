import sys
sys.path.insert(0, "/tmp/phtest")
from PIL import Image, ImageDraw
import pillow_heif
pillow_heif.register_heif_opener()
im = Image.new("RGB", (640, 480), (200, 220, 235))
d = ImageDraw.Draw(im)
for i in range(0, 640, 40):
    d.rectangle([i, 100 + (i % 80), i + 30, 400], fill=(30 + i % 200, 90, 160))
exif = im.getexif()
exif[0x0112] = 1
ifd = exif.get_ifd(0x8769)
ifd[0x9003] = "2026:11:12 09:41:07"
ifd[0x9011] = "+02:00"
im.save("/tmp/phgen/iphone.heic", quality=60, exif=exif)
