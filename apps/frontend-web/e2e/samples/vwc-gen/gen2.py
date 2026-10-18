# Binary samples (FITS, NIfTI, EDF, GDSII, VOX, torrent, DXF, CBZ, Gerber zip).
import struct, os, sys, math, zipfile, io, zlib
D = sys.argv[1]
def w(name, data):
    with open(os.path.join(D, name), 'wb' if isinstance(data, bytes) else 'w') as f: f.write(data)

# ---- FITS: primary image HDU 32x24 int16 + binary table + ascii table
def card(k, v=None, c=''):
    if v is None: s = k.ljust(80)
    else:
        if isinstance(v, bool): vs = ('T' if v else 'F').rjust(20)
        elif isinstance(v, (int, float)): vs = str(v).rjust(20)
        else: vs = ("'" + v.ljust(8) + "'").ljust(20)
        s = (k.ljust(8) + '= ' + vs + (' / ' + c if c else '')).ljust(80)
    return s[:80].encode()
def block(b, fill=b' '): return b + fill * ((2880 - len(b) % 2880) % 2880)
W, H = 32, 24
hdr = [card('SIMPLE', True), card('BITPIX', 16), card('NAXIS', 2), card('NAXIS1', W), card('NAXIS2', H), card('EXTEND', True),
       card('OBJECT', 'TEST-STAR'), card('TELESCOP', 'SIMTEL'), card('DATE-OBS', '2026-09-21T12:00:00'), card('EXPTIME', 30.0, 'seconds'),
       card('CTYPE1', 'RA---TAN'), card('CTYPE2', 'DEC--TAN'), card('CRPIX1', 16.0), card('CRPIX2', 12.0), card('CRVAL1', 83.633), card('CRVAL2', 22.0145),
       card('CDELT1', -0.001), card('CDELT2', 0.001), card('BUNIT', 'ADU'), card('END')]
pix = b''.join(struct.pack('>h', int(200 + 3000 * math.exp(-((x - 12) ** 2 + (y - 10) ** 2) / 12) + 1500 * math.exp(-((x - 24) ** 2 + (y - 16) ** 2) / 6) + ((x * 7 + y * 13) % 17))) for y in range(H) for x in range(W))
prim = block(b''.join(hdr)) + block(pix, b'\0')
rows = [(1, 'alpha', 1.5, 10.25), (2, 'beta', 2.5, 11.5), (3, 'gamma', 3.25, 9.75), (4, 'delta', 4.0, 12.0)]
th = [card('XTENSION', 'BINTABLE'), card('BITPIX', 8), card('NAXIS', 2), card('NAXIS1', 4 + 8 + 4 + 8), card('NAXIS2', len(rows)), card('PCOUNT', 0), card('GCOUNT', 1), card('TFIELDS', 4),
      card('TTYPE1', 'ID'), card('TFORM1', 'J'), card('TTYPE2', 'NAME'), card('TFORM2', '8A'), card('TTYPE3', 'FLUX'), card('TFORM3', 'E'), card('TUNIT3', 'Jy'), card('TTYPE4', 'MAG'), card('TFORM4', 'D'), card('EXTNAME', 'CATALOG'), card('END')]
td = b''.join(struct.pack('>i8sfd', r[0], r[1].ljust(8).encode(), r[2], r[3]) for r in rows)
btab = block(b''.join(th)) + block(td, b'\0')
w('star.fits', prim + btab)
# image-less primary + ASCII table
ph = [card('SIMPLE', True), card('BITPIX', 8), card('NAXIS', 0), card('EXTEND', True), card('END')]
arows = ['   1 alpha     1.50', '   2 beta      2.50', '   3 gamma     3.25']
ah = [card('XTENSION', 'TABLE'), card('BITPIX', 8), card('NAXIS', 2), card('NAXIS1', 19), card('NAXIS2', 3), card('PCOUNT', 0), card('GCOUNT', 1), card('TFIELDS', 3),
      card('TTYPE1', 'ID'), card('TBCOL1', 1), card('TFORM1', 'I4'), card('TTYPE2', 'NAME'), card('TBCOL2', 6), card('TFORM2', 'A8'), card('TTYPE3', 'FLUX'), card('TBCOL3', 15), card('TFORM3', 'F5.2'), card('EXTNAME', 'ASCIITAB'), card('END')]
w('table.fits', block(b''.join(ph)) + block(b''.join(ah)) + block(''.join(arows).encode()))

# ---- NIfTI-1 single file, 16x16x8 uint8
nx, ny, nz = 16, 16, 8
h = bytearray(348)
struct.pack_into('<i', h, 0, 348)
struct.pack_into('<8h', h, 40, 3, nx, ny, nz, 1, 1, 1, 1)
struct.pack_into('<hh', h, 70, 2, 8)  # datatype uint8, bitpix 8
struct.pack_into('<8f', h, 76, 1, 2.0, 2.0, 3.0, 1, 1, 1, 1)
struct.pack_into('<f', h, 108, 352.0)  # vox_offset
struct.pack_into('<ff', h, 112, 1.0, 0.0)  # scl_slope, scl_inter
h[123] = 10  # xyzt_units mm + s
struct.pack_into('<ff', h, 124, 255.0, 0.0)  # cal_max, cal_min
h[148:148 + 15] = b'synthetic brain'
struct.pack_into('<hh', h, 252, 0, 1)  # qform_code 0, sform_code 1
struct.pack_into('<4f', h, 280, 2.0, 0, 0, -16.0)
struct.pack_into('<4f', h, 296, 0, 2.0, 0, -16.0)
struct.pack_into('<4f', h, 312, 0, 0, 3.0, -12.0)
h[344:348] = b'n+1\0'
vol = bytearray()
for z in range(nz):
    for y in range(ny):
        for x in range(nx):
            r = math.sqrt((x - 7.5) ** 2 + (y - 7.5) ** 2 + ((z - 3.5) * 1.6) ** 2)
            vol.append(max(0, min(255, int(255 - r * 28 + ((x + y + z) % 5) * 6))) if r < 8 else 0)
w('brain.nii', bytes(h) + b'\0\0\0\0' + bytes(vol))

# ---- EDF: 2 signals, 4 records of 1 s, 64 Hz / 32 Hz
ns, nrec, dur = 2, 4, 1
sigs = [('EEG Fp1', 64, 'uV', -200, 200), ('ECG', 32, 'mV', -5, 5)]
def f(s, n): return s.ljust(n)[:n].encode('ascii')
hd = f('0', 8) + f('X X X Test_Patient', 80) + f('Startdate 21-SEP-2026 X X X', 80) + f('21.09.26', 8) + f('12.00.00', 8) + f(str(256 * (ns + 1)), 8) + f('', 44) + f(str(nrec), 8) + f(str(dur), 8) + f(str(ns), 4)
hd += b''.join(f(s[0], 16) for s in sigs) + b''.join(f('AgAgCl electrode', 80) for s in sigs) + b''.join(f(s[2], 8) for s in sigs)
hd += b''.join(f(str(s[3]), 8) for s in sigs) + b''.join(f(str(s[4]), 8) for s in sigs) + b''.join(f('-32768', 8) for s in sigs) + b''.join(f('32767', 8) for s in sigs)
hd += b''.join(f('HP:0.1Hz LP:70Hz', 80) for s in sigs) + b''.join(f(str(s[1]), 8) for s in sigs) + b''.join(f('', 32) for s in sigs)
assert len(hd) == 256 * (ns + 1)
data = b''
for r in range(nrec):
    for i, s in enumerate(sigs):
        n = s[1]
        for k in range(n):
            t = r + k / n
            v = math.sin(2 * math.pi * (10 if i == 0 else 1.2) * t) * (0.6 if i == 0 else 0.4) + (math.sin(2 * math.pi * 3 * t) * 0.2 if i == 0 else (0.5 if (k % 32) < 2 else 0))
            data += struct.pack('<h', int(v * 32767 * 0.9))
w('sleep.edf', hd + data)

# ---- GDSII: lib with 2 structures, boundaries on 3 layers, a path, a text and an SREF
def rec(rt, dt, payload=b''): return struct.pack('>HBB', 4 + len(payload), rt, dt) + payload
def i2(*v): return struct.pack('>%dh' % len(v), *v)
def i4(*v): return struct.pack('>%di' % len(v), *v)
def s(x):
    b = x.encode(); return b + (b'\0' if len(b) % 2 else b'')
def real8(x):
    if x == 0: return b'\0' * 8
    sign = 0x80 if x < 0 else 0; x = abs(x); e = 64
    while x >= 1: x /= 16; e += 1
    while x < 1 / 16: x *= 16; e -= 1
    m = int(x * (1 << 56))
    return bytes([sign | e]) + m.to_bytes(7, 'big')
ts = i2(2026, 9, 21, 12, 0, 0) * 2
g = rec(0x00, 0x02, i2(600)) + rec(0x01, 0x02, ts) + rec(0x02, 0x06, s('DEMOLIB')) + rec(0x03, 0x05, real8(0.001) + real8(1e-9))
def boundary(layer, dt, pts):
    xy = b''.join(i4(x, y) for x, y in pts + [pts[0]])
    return rec(0x08, 0x00) + rec(0x0D, 0x02, i2(layer)) + rec(0x0E, 0x02, i2(dt)) + rec(0x10, 0x03, xy) + rec(0x11, 0x00)
cell = rec(0x05, 0x02, ts) + rec(0x06, 0x06, s('INV'))
cell += boundary(1, 0, [(0, 0), (4000, 0), (4000, 2000), (0, 2000)])
cell += boundary(2, 0, [(500, 500), (1500, 500), (1500, 6000), (500, 6000)])
cell += boundary(3, 0, [(2500, -500), (3500, -500), (3500, 6500), (2500, 6500)])
cell += rec(0x09, 0x00) + rec(0x0D, 0x02, i2(4)) + rec(0x0E, 0x02, i2(0)) + rec(0x0F, 0x03, i4(300)) + rec(0x10, 0x03, i4(0, 3000, 4000, 3000, 4000, 7000)) + rec(0x11, 0x00)
cell += rec(0x0C, 0x00) + rec(0x0D, 0x02, i2(5)) + rec(0x16, 0x02, i2(0)) + rec(0x10, 0x03, i4(200, 200)) + rec(0x19, 0x06, s('VDD')) + rec(0x11, 0x00)
cell += rec(0x07, 0x00)
top = rec(0x05, 0x02, ts) + rec(0x06, 0x06, s('TOP'))
for k in range(3):
    top += rec(0x0A, 0x00) + rec(0x12, 0x06, s('INV')) + rec(0x10, 0x03, i4(k * 6000, 0)) + rec(0x11, 0x00)
top += boundary(10, 0, [(-1000, -1500), (18000, -1500), (18000, -1000), (-1000, -1000)])
top += rec(0x07, 0x00)
g += cell + top + rec(0x04, 0x00)
w('chip.gds', g)

# ---- MagicaVoxel .vox: 8x8x8 model, a few colours
vox = []
for x in range(8):
    for y in range(8):
        for z in range(8):
            if (x - 3.5) ** 2 + (y - 3.5) ** 2 + (z - 3.5) ** 2 <= 14: vox.append((x, y, z, 1 + (z // 2)))
def chunk(cid, content, children=b''): return cid + struct.pack('<ii', len(content), len(children)) + content + children
size = chunk(b'SIZE', struct.pack('<iii', 8, 8, 8))
xyzi = chunk(b'XYZI', struct.pack('<i', len(vox)) + b''.join(struct.pack('<BBBB', *v) for v in vox))
pal = bytearray()
cols = [(230, 80, 60), (240, 170, 50), (90, 190, 90), (70, 130, 220)]
for i in range(256):
    c = cols[i % 4]; pal += bytes([c[0], c[1], c[2], 255])
rgba = chunk(b'RGBA', bytes(pal))
w('ball.vox', b'VOX ' + struct.pack('<i', 150) + chunk(b'MAIN', b'', size + xyzi + rgba))

# ---- torrent (bencode)
def be(o):
    if isinstance(o, int): return b'i%de' % o
    if isinstance(o, str): o = o.encode()
    if isinstance(o, bytes): return b'%d:' % len(o) + o
    if isinstance(o, list): return b'l' + b''.join(be(x) for x in o) + b'e'
    if isinstance(o, dict): return b'd' + b''.join(be(k) + be(o[k]) for k in sorted(o)) + b'e'
info = {'name': 'dataset', 'piece length': 16384, 'pieces': bytes(range(40)), 'files': [
    {'length': 123456, 'path': ['README.md']}, {'length': 2048000, 'path': ['images', 'a.png']}, {'length': 1024000, 'path': ['images', 'b.png']}, {'length': 4096, 'path': ['meta', 'labels.csv']}]}
w('dataset.torrent', be({'announce': 'udp://tracker.example.org:1337/announce', 'announce-list': [['udp://tracker.example.org:1337/announce'], ['https://tracker2.example.net/announce']],
    'comment': 'synthetic test torrent', 'created by': 'gen2.py', 'creation date': 1790000000, 'info': info}))

# ---- DXF R12: lines, circle, arc, polyline, text on 2 layers
def dx(*pairs): return ''.join(f'{c}\n{v}\n' for c, v in pairs)
ents = dx((0, 'LINE'), (8, 'OUTLINE'), (62, 1), (10, 0), (20, 0), (30, 0), (11, 100), (21, 0), (31, 0))
ents += dx((0, 'LINE'), (8, 'OUTLINE'), (62, 1), (10, 100), (20, 0), (30, 0), (11, 100), (21, 60), (31, 0))
ents += dx((0, 'LINE'), (8, 'OUTLINE'), (62, 1), (10, 100), (20, 60), (30, 0), (11, 0), (21, 60), (31, 0))
ents += dx((0, 'LINE'), (8, 'OUTLINE'), (62, 1), (10, 0), (20, 60), (30, 0), (11, 0), (21, 0), (31, 0))
ents += dx((0, 'CIRCLE'), (8, 'HOLES'), (62, 5), (10, 25), (20, 30), (30, 0), (40, 10))
ents += dx((0, 'ARC'), (8, 'HOLES'), (62, 5), (10, 70), (20, 30), (30, 0), (40, 12), (50, 0), (51, 180))
ents += dx((0, 'LWPOLYLINE'), (8, 'OUTLINE'), (90, 3), (70, 0), (10, 40), (20, 50), (10, 60), (20, 50), (10, 50), (20, 55))
ents += dx((0, 'TEXT'), (8, 'TEXT'), (10, 5), (20, 65), (30, 0), (40, 5), (1, 'PLATE A'))
tables = dx((0, 'SECTION'), (2, 'TABLES'), (0, 'TABLE'), (2, 'LAYER'), (70, 3),
            (0, 'LAYER'), (2, 'OUTLINE'), (70, 0), (62, 1), (6, 'CONTINUOUS'), (0, 'LAYER'), (2, 'HOLES'), (70, 0), (62, 5), (6, 'CONTINUOUS'), (0, 'LAYER'), (2, 'TEXT'), (70, 0), (62, 3), (6, 'CONTINUOUS'),
            (0, 'ENDTAB'), (0, 'ENDSEC'))
w('plate.dxf', dx((0, 'SECTION'), (2, 'HEADER'), (9, '$ACADVER'), (1, 'AC1009'), (0, 'ENDSEC')) + tables + dx((0, 'SECTION'), (2, 'ENTITIES')) + ents + dx((0, 'ENDSEC'), (0, 'EOF')))

# ---- PNG helper for comic pages
def png(wd, ht, fn):
    raw = b''.join(b'\0' + bytes(c for x in range(wd) for c in fn(x, y)) for y in range(ht))
    def ch(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', wd, ht, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw, 9)) + ch(b'IEND', b'')
p1 = png(120, 170, lambda x, y: (250, 245, 235) if (x // 20 + y // 20) % 2 else (40, 60, 120))
p2 = png(120, 170, lambda x, y: (200, 40 + y, 80) if 10 < x < 110 and 10 < y < 160 else (255, 255, 255))
p3 = png(120, 170, lambda x, y: (x * 2, y, 150))
w('page1.png', p1); w('page2.png', p2); w('page3.png', p3)
def zipit(name, files):
    bio = io.BytesIO()
    with zipfile.ZipFile(bio, 'w', zipfile.ZIP_STORED) as z:
        for n, b in files:
            zi = zipfile.ZipInfo(n, date_time=(2026, 10, 1, 0, 0, 0)); z.writestr(zi, b)
    w(name, bio.getvalue())
zipit('story.cbz', [('001.png', p1), ('002.png', p2), ('003.png', p3)])

# ---- Gerber set (RS-274X) zipped
def gbr(body): return '%FSLAX36Y36*%\n%MOMM*%\n' + body + 'M02*\n'
outline = gbr('%ADD10C,0.100000*%\nD10*\nX0Y0D02*\nX30000000Y0D01*\nX30000000Y20000000D01*\nX0Y20000000D01*\nX0Y0D01*\n')
copper = gbr('%ADD10C,0.300000*%\n%ADD11R,1.500000X1.500000*%\n%ADD12C,1.600000*%\nD10*\nX5000000Y5000000D02*\nX15000000Y5000000D01*\nX15000000Y15000000D01*\nX25000000Y15000000D01*\nD11*\nX5000000Y5000000D03*\nX25000000Y15000000D03*\nD12*\nX15000000Y5000000D03*\nX15000000Y15000000D03*\n')
bcopper = gbr('%ADD10C,0.400000*%\n%ADD12C,1.600000*%\nD10*\nX5000000Y15000000D02*\nX25000000Y5000000D01*\nD12*\nX5000000Y15000000D03*\nX25000000Y5000000D03*\n')
mask = gbr('%ADD11R,1.700000X1.700000*%\n%ADD12C,1.800000*%\nD11*\nX5000000Y5000000D03*\nX25000000Y15000000D03*\nD12*\nX15000000Y5000000D03*\nX15000000Y15000000D03*\nX5000000Y15000000D03*\nX25000000Y5000000D03*\n')
silk = gbr('%ADD10C,0.150000*%\nD10*\nX3000000Y3000000D02*\nX7000000Y3000000D01*\nX7000000Y7000000D01*\nX3000000Y7000000D01*\nX3000000Y3000000D01*\n')
drill = 'M48\nMETRIC,TZ\nT1C0.800\n%\nT1\nX15.0Y5.0\nX15.0Y15.0\nX5.0Y15.0\nX25.0Y5.0\nM30\n'
gerber_files = [('board-F_Cu.gtl', copper), ('board-B_Cu.gbl', bcopper), ('board-F_Mask.gts', mask), ('board-B_Mask.gbs', mask), ('board-F_Silkscreen.gto', silk), ('board-Edge_Cuts.gm1', outline), ('board.drl', drill)]
zipit('board-gerbers.zip', [(n, b.encode()) for n, b in gerber_files])
for n, b in gerber_files: w('gerber_' + n, b)
