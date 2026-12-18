# tools/smp_logo_src.png -> tasks/ui/images/smp_logo.bin (LVGL ARGB8888, 300 px wide)
import struct
from PIL import Image
im = Image.open('tools/smp_logo_src.png').convert('RGBa')
im = im.crop(im.getchannel('A').getbbox() if False else Image.open('tools/smp_logo_src.png').getchannel('A').getbbox())
W = 300; H = round(im.height * W / im.width)
im = im.resize((W, H), Image.LANCZOS).convert('RGBA')
px = bytearray()
for r, g, b, a in im.getdata(): px += bytes((b, g, r, a))
open('tasks/ui/images/smp_logo.bin', 'wb').write(struct.pack('<BBHHHHH', 0x19, 0x10, 0, W, H, W * 4, 0) + px)
print(W, H, len(px))
