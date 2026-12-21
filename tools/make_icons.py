# Genera icons/icon-192.png e icons/icon-512.png sin dependencias (solo zlib/struct).
# Uso: python tools/make_icons.py
import math, os, struct, zlib

BG = (16, 19, 16)
PAPER = (241, 238, 228)
ACCENT = (255, 107, 61)
DARK = (11, 13, 12)


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def sd_circle(x, y, cx, cy, r):
    return math.hypot(x - cx, y - cy) - r


def sd_ellipse(x, y, cx, cy, rx, ry, rot=0.0):
    dx, dy = x - cx, y - cy
    if rot:
        c, s = math.cos(rot), math.sin(rot)
        dx, dy = dx * c + dy * s, -dx * s + dy * c
    k = math.hypot(dx / rx, dy / ry)
    return (k - 1.0) * min(rx, ry)


def sd_rrect(x, y, cx, cy, hw, hh, r, rot=0.0):
    dx, dy = x - cx, y - cy
    if rot:
        c, s = math.cos(rot), math.sin(rot)
        dx, dy = dx * c + dy * s, -dx * s + dy * c
    qx, qy = abs(dx) - (hw - r), abs(dy) - (hh - r)
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r


def coverage(d):
    """Cobertura anti-aliasing de 1 px para un SDF (negativo dentro)."""
    return clamp(0.5 - d, 0.0, 1.0)


def blend(dst, src, a):
    if a <= 0:
        return dst
    return tuple(dst[i] + (src[i] - dst[i]) * a for i in range(3))


def foot_sdf(x, y):
    """Silueta de pie (unión de elipses), girada -8° sobre (256, 258)."""
    cx, cy, rot = 256.0, 258.0, math.radians(-8)
    dx, dy = x - cx, y - cy
    c, s = math.cos(rot), math.sin(rot)
    ux, uy = dx * c + dy * s, -dx * s + dy * c
    parts = [
        sd_ellipse(ux, uy, 6, 72, 29, 35),        # talón
        sd_ellipse(ux, uy, 2, 22, 23, 46),        # arco / mediopié
        sd_ellipse(ux, uy, -4, -34, 42, 39),      # antepié
        sd_circle(ux, uy, -44, -76, 13),          # dedo gordo
        sd_circle(ux, uy, -20, -86, 10),
        sd_circle(ux, uy, -2, -85, 9),
        sd_circle(ux, uy, 14, -79, 8),
        sd_circle(ux, uy, 28, -68, 7.5),
    ]
    return min(parts)


def render(size):
    scale = size / 512.0
    rows = []
    for py in range(size):
        row = bytearray([0])  # filtro 0
        for px in range(size):
            # coordenadas en el espacio de diseño 512
            x = (px + 0.5) / scale
            y = (py + 0.5) / scale
            col = BG
            # folio
            d_paper = sd_rrect(x, y, 256, 256, 105, 152, 20)
            # pie dentro del folio
            d_foot = foot_sdf(x, y)
            # pie solo visible dentro del folio
            col = blend(col, PAPER, coverage(d_paper))
            foot_a = coverage(d_foot) * coverage(d_paper)
            col = blend(col, ACCENT, foot_a)
            # marcas de esquina del folio
            for ox, oy in ((151, 104), (361, 104), (361, 408), (151, 408)):
                d = sd_circle(x, y, ox, oy, 9.5)
                col = blend(col, DARK, coverage(d - 3.0))
                col = blend(col, ACCENT, coverage(d))
            # viñeta muy suave para dar profundidad
            vx, vy = (x - 256) / 256, (y - 256) / 256
            v = clamp(1.0 - 0.16 * (vx * vx + vy * vy), 0.82, 1.0)
            # el fondo ya es oscuro; aclaramos ligeramente el centro solo en el fondo
            row += bytes((int(clamp(col[0] * (1 if d_paper < 0 else v), 0, 255)),
                          int(clamp(col[1] * (1 if d_paper < 0 else v), 0, 255)),
                          int(clamp(col[2] * (1 if d_paper < 0 else v), 0, 255)), 255))
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    raw = b''.join(rows)

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    sig = b'\x89PNG\r\n\x1a\n'
    ihdr = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)
    png = sig + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(here, '..', 'icons')
    os.makedirs(out, exist_ok=True)
    for size in (192, 512):
        rows = render(size)
        write_png(os.path.join(out, f'icon-{size}.png'), size, rows)
        print(f'icon-{size}.png listo')


if __name__ == '__main__':
    main()
