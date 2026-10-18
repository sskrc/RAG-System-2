# Generates small fixed samples for the vwc-* scenarios (text formats + pcap).
import struct, os, sys, json, math
D = sys.argv[1]
def w(name, data):
    mode = 'wb' if isinstance(data, bytes) else 'w'
    with open(os.path.join(D, name), mode) as f: f.write(data)

# ---- pcap: Ethernet / IPv4 / TCP(HTTP) / UDP(DNS) / ARP / ICMP
def csum(b):
    if len(b) % 2: b += b'\0'
    s = sum(struct.unpack('!%dH' % (len(b)//2), b))
    while s >> 16: s = (s & 0xffff) + (s >> 16)
    return (~s) & 0xffff
MAC_A = bytes.fromhex('020000000001'); MAC_B = bytes.fromhex('020000000002')
IP_A = bytes([192,168,1,10]); IP_B = bytes([93,184,216,34]); IP_DNS = bytes([8,8,8,8])
def eth(dst, src, typ, payload): return dst + src + struct.pack('!H', typ) + payload
def ipv4(src, dst, proto, payload, ident=1):
    h = struct.pack('!BBHHHBBH4s4s', 0x45, 0, 20+len(payload), ident, 0x4000, 64, proto, 0, src, dst)
    h = h[:10] + struct.pack('!H', csum(h)) + h[12:]
    return h + payload
def tcp(sp, dp, seq, ack, flags, payload=b''):
    return struct.pack('!HHIIBBHHH', sp, dp, seq, ack, 5 << 4, flags, 64240, 0, 0) + payload
def udp(sp, dp, payload): return struct.pack('!HHHH', sp, dp, 8+len(payload), 0) + payload
def dns_q(ident, name, resp=False):
    q = b''.join(bytes([len(p)]) + p.encode() for p in name.split('.')) + b'\0' + struct.pack('!HH', 1, 1)
    if not resp: return struct.pack('!HHHHHH', ident, 0x0100, 1, 0, 0, 0) + q
    ans = b'\xc0\x0c' + struct.pack('!HHIH', 1, 1, 300, 4) + IP_B
    return struct.pack('!HHHHHH', ident, 0x8180, 1, 1, 0, 0) + q + ans
pk = []
pk.append(eth(b'\xff'*6, MAC_A, 0x0806, struct.pack('!HHBBH6s4s6s4s', 1, 0x0800, 6, 4, 1, MAC_A, IP_A, b'\0'*6, bytes([192,168,1,1]))))
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_DNS, 17, udp(53000, 53, dns_q(0x1234, 'example.com')), 2)))
pk.append(eth(MAC_A, MAC_B, 0x0800, ipv4(IP_DNS, IP_A, 17, udp(53, 53000, dns_q(0x1234, 'example.com', True)), 3)))
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_B, 6, tcp(51000, 80, 1000, 0, 0x02), 4)))
pk.append(eth(MAC_A, MAC_B, 0x0800, ipv4(IP_B, IP_A, 6, tcp(80, 51000, 5000, 1001, 0x12), 5)))
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_B, 6, tcp(51000, 80, 1001, 5001, 0x10), 6)))
req = b'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: test\r\n\r\n'
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_B, 6, tcp(51000, 80, 1001, 5001, 0x18, req), 7)))
resp = b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 13\r\n\r\n<html></html>'
pk.append(eth(MAC_A, MAC_B, 0x0800, ipv4(IP_B, IP_A, 6, tcp(80, 51000, 5001, 1001+len(req), 0x18, resp), 8)))
icmp = struct.pack('!BBHHH', 8, 0, 0, 1, 1) + b'ping-data-1234567'
icmp = icmp[:2] + struct.pack('!H', csum(icmp)) + icmp[4:]
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_B, 1, icmp, 9)))
pk.append(eth(MAC_B, MAC_A, 0x0800, ipv4(IP_A, IP_B, 6, tcp(51000, 80, 1001+len(req), 5001+len(resp), 0x11), 10)))
out = struct.pack('<IHHiIII', 0xa1b2c3d4, 2, 4, 0, 0, 65535, 1)
t0 = 1790000000
for i, p in enumerate(pk):
    out += struct.pack('<IIII', t0 + i // 4, (i * 125000) % 1000000, len(p), len(p)) + p
w('capture.pcap', out)

# ---- GeoJSON / GPX / KML
w('route.geojson', json.dumps({"type": "FeatureCollection", "features": [
  {"type": "Feature", "properties": {"name": "東京駅"}, "geometry": {"type": "Point", "coordinates": [139.7671, 35.6812]}},
  {"type": "Feature", "properties": {"name": "ルート"}, "geometry": {"type": "LineString", "coordinates": [[139.7671, 35.6812], [139.7454, 35.6586], [139.7006, 35.6896]]}},
  {"type": "Feature", "properties": {"name": "皇居"}, "geometry": {"type": "Polygon", "coordinates": [[[139.748, 35.682], [139.758, 35.682], [139.758, 35.690], [139.748, 35.690], [139.748, 35.682]]]}}]}, ensure_ascii=False))
pts = ''.join(f'<trkpt lat="{35.68+0.002*i:.5f}" lon="{139.76+0.003*i:.5f}"><ele>{10+i*3}</ele><time>2026-09-21T08:{i:02d}:00Z</time></trkpt>\n' for i in range(12))
w('track.gpx', f'<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>朝のラン</name></metadata>\n<wpt lat="35.6812" lon="139.7671"><name>スタート</name></wpt>\n<trk><name>朝のラン</name><trkseg>\n{pts}</trkseg></trk>\n</gpx>\n')
w('places.kml', '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>場所</name>\n<Placemark><name>大阪城</name><Point><coordinates>135.5259,34.6873,0</coordinates></Point></Placemark>\n<Placemark><name>道</name><LineString><coordinates>135.4959,34.7025,0 135.5023,34.6937,0 135.5259,34.6873,0</coordinates></LineString></Placemark>\n</Document></kml>\n')

# ---- STL (ascii), OBJ
def stl_tri(n, a, b, c): return f' facet normal {n[0]} {n[1]} {n[2]}\n  outer loop\n   vertex {a[0]} {a[1]} {a[2]}\n   vertex {b[0]} {b[1]} {b[2]}\n   vertex {c[0]} {c[1]} {c[2]}\n  endloop\n endfacet\n'
V = [(0,0,0),(10,0,0),(10,10,0),(0,10,0),(5,5,12)]
tris = [((0,0,-1),V[0],V[2],V[1]),((0,0,-1),V[0],V[3],V[2]),((0,-1,0.4),V[0],V[1],V[4]),((1,0,0.4),V[1],V[2],V[4]),((0,1,0.4),V[2],V[3],V[4]),((-1,0,0.4),V[3],V[0],V[4])]
w('pyramid.stl', 'solid pyramid\n' + ''.join(stl_tri(*t) for t in tris) + 'endsolid pyramid\n')
w('cube.obj', '# cube\no cube\n' + ''.join(f'v {x} {y} {z}\n' for x in (0,1) for y in (0,1) for z in (0,1)) +
  'f 1 3 4 2\nf 5 6 8 7\nf 1 2 6 5\nf 3 7 8 4\nf 1 5 7 3\nf 2 4 8 6\n')

# ---- G-code
g = ['; test print', 'G21', 'G90', 'M104 S200', 'G28', 'G1 Z0.2 F1200']
for layer in range(3):
    z = 0.2 + 0.2 * layer
    g.append(f';LAYER:{layer}'); g.append(f'G1 Z{z:.2f} F600')
    g += [f'G0 X10 Y10', 'G1 X40 Y10 E1.0 F1500', 'G1 X40 Y40 E2.0', 'G1 X10 Y40 E3.0', 'G1 X10 Y10 E4.0']
    for i in range(6):
        a = i * math.pi / 3; g.append(f'G1 X{25+8*math.cos(a):.3f} Y{25+8*math.sin(a):.3f} E{4.2+i*0.1:.2f}')
g += ['M104 S0', 'M84']
w('part.gcode', '\n'.join(g) + '\n')

# ---- Gaussian cube (2 atoms, 4x4x4 grid)
lines = ['Test cube file', 'density', '    2    0.000000    0.000000    0.000000', '    4    0.500000    0.000000    0.000000', '    4    0.000000    0.500000    0.000000', '    4    0.000000    0.000000    0.500000',
         '    8    8.000000    0.750000    0.750000    0.750000', '    1    1.000000    1.250000    0.750000    0.750000']
vals = []
for i in range(4):
    for j in range(4):
        for k in range(4):
            vals.append(math.exp(-((i-1.5)**2 + (j-1.5)**2 + (k-1.5)**2) / 2))
for i in range(0, len(vals), 6): lines.append(' '.join(f'{v:13.5E}' for v in vals[i:i+6]))
w('density.cube', '\n'.join(lines) + '\n')
