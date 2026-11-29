#!/usr/bin/env python3
"""Draw Skyward's app icon as a 1024x1024 RGBA PNG — no dependencies.

Why this exists: rasterising frontend/favicon.svg with `qlmanage` flattens it
onto a white background, which showed up as white squares in the corners of
the Dock icon. This draws the same mark directly with a transparent margin,
anti-aliased by 3x supersampling, using only the standard library.

    python3 scripts/make-icon.py assets/Skyward.png
"""
import math
import struct
import sys
import zlib

SIZE = 1024
SS = 3                      # supersampling factor per axis
W = SIZE * SS

# macOS icon grid: artwork sits in a rounded square inset from the canvas.
INSET = 100 * SS
RADIUS = 185 * SS
X0 = Y0 = INSET
X1 = Y1 = W - INSET

TOP = (13, 20, 30)          # #0d141e
BOTTOM = (5, 8, 14)         # #05080e
AMBER_HI = (255, 199, 84)   # #ffc754
AMBER_LO = (255, 154, 10)   # #ff9a0a


def rounded_rect_alpha(x, y):
    """Coverage of the rounded square at a sample point (0 or 1)."""
    if not (X0 <= x <= X1 and Y0 <= y <= Y1):
        return 0.0
    r = RADIUS
    # distance from the nearest corner arc centre, only inside the corner boxes
    cx = min(max(x, X0 + r), X1 - r)
    cy = min(max(y, Y0 + r), Y1 - r)
    if cx == x and cy == y:
        return 1.0
    return 1.0 if math.hypot(x - cx, y - cy) <= r else 0.0


# A top-down airliner, defined once for the right half and mirrored. Coordinates
# are in a 1000x1000 box with the nose at the top.
_RIGHT = [
    # fuselage
    [(0, 120), (26, 150), (34, 240), (36, 470), (30, 690), (22, 840), (0, 862)],
    # right wing (swept back)
    [(34, 430), (392, 700), (392, 736), (34, 556)],
    # right horizontal stabiliser
    [(20, 762), (156, 856), (156, 884), (20, 812)],
]


def _mirror(poly):
    return [(-x, y) for (x, y) in poly]


PLANE = _RIGHT + [_mirror(p) for p in _RIGHT]

# Plane size relative to the canvas edge (1.0 = the artwork box fills it).
PLANE_SCALE = 0.62


def _in_poly(px, py, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > py) != (y2 > py):
            xi = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < xi:
                inside = not inside
    return inside


def plane_alpha(x, y):
    """Coverage of the plane silhouette at a sample point."""
    k = PLANE_SCALE * SS           # canvas px per artwork unit
    u = (x - W / 2) / k + 500.0
    v = (y - W / 2) / k + 500.0
    bbox = 500.0
    if abs(u - 500) > bbox or abs(v - 500) > bbox:
        return 0.0
    # Polygon x values are offsets from the centre line; y runs 0..1000.
    lx, ly = u - 500.0, v
    for poly in PLANE:
        if _in_poly(lx, ly, poly):
            return 1.0
    return 0.0


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def build():
    # Precompute one row of amber coverage so the triangle edges stay smooth.
    rows = []
    for py in range(SIZE):
        row = bytearray()
        for px in range(SIZE):
            r = g = b = a = 0.0
            for sy in range(SS):
                for sx in range(SS):
                    x = px * SS + sx + 0.5
                    y = py * SS + sy + 0.5
                    if rounded_rect_alpha(x, y) <= 0:
                        continue
                    base = lerp(TOP, BOTTOM, (y - Y0) / (Y1 - Y0))
                    if plane_alpha(x, y) > 0:
                        # amber across the body of the aircraft, nose to tail
                        col = lerp(AMBER_HI, AMBER_LO, min(1.0, max(0.0, (y / SS - 190) / 620)))
                    else:
                        col = base
                    # premultiplied accumulation, alpha 1 inside the shape
                    r += col[0]
                    g += col[1]
                    b += col[2]
                    a += 255.0
            n = SS * SS
            alpha = a / n
            if alpha <= 0:
                row += b"\x00\x00\x00\x00"
            else:
                # Average over the *covered* samples (a is 255 per sample), then
                # un-premultiply so transparent corners don't darken the edge.
                scale = 255.0 / a
                # ordered dither kills the visible banding in the gradient
                d = (((px * 7 + py * 13) % 5) - 2) * 0.5
                row += bytes((
                    min(255, max(0, round(r * scale + d))),
                    min(255, max(0, round(g * scale + d))),
                    min(255, max(0, round(b * scale + d))),
                    min(255, round(alpha)),
                ))
        rows.append(bytes(row))
    return rows


def write_png(path, rows):
    raw = b"".join(b"\x00" + row for row in rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)  # 8-bit RGBA
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "assets/Skyward.png"
    write_png(out, build())
    print(f"wrote {out} ({SIZE}x{SIZE} RGBA, transparent margin)")
