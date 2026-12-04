#!/usr/bin/env python3
"""Рендер живых SDF-карт: изолинии + wish/slide векторы по шагам."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent / "nav-maps"

try:
    FONT_B = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    FONT_S = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 11)
except OSError:
    FONT_B = FONT_S = ImageFont.load_default()


def lerp(a, b, t):
    return a + (b - a) * t


def edge_cross(v0, v1, level, p0, p1):
    if (v0 > level) == (v1 > level):
        return None
    den = (v1 - v0) or 1e-12
    t = (level - v0) / den
    t = max(0.0, min(1.0, t))
    return (lerp(p0[0], p1[0], t), lerp(p0[1], p1[1], t))


def marching_segments(sdf, cols, rows, min_x, min_y, res, level):
    """Отрезки изолинии level (world EN)."""
    segs = []
    for iy in range(rows - 1):
        for ix in range(cols - 1):
            v00 = sdf[iy * cols + ix]
            v10 = sdf[iy * cols + ix + 1]
            v01 = sdf[(iy + 1) * cols + ix]
            v11 = sdf[(iy + 1) * cols + ix + 1]
            x0 = min_x + ix * res
            y0 = min_y + iy * res
            x1 = x0 + res
            y1 = y0 + res
            p00, p10, p01, p11 = (x0, y0), (x1, y0), (x0, y1), (x1, y1)
            edges = []
            for a, b, pa, pb in (
                (v00, v10, p00, p10),
                (v10, v11, p10, p11),
                (v01, v11, p01, p11),
                (v00, v01, p00, p01),
            ):
                c = edge_cross(a, b, level, pa, pb)
                if c:
                    edges.append(c)
            if len(edges) >= 2:
                segs.append((edges[0], edges[1]))
                if len(edges) == 4:
                    segs.append((edges[2], edges[3]))
    return segs


def render(path: Path, zoom: bool = False, half: float = 1.15) -> Path:
    d = json.loads(path.read_text())
    cols, rows = d["cols"], d["rows"]
    res = d["res"]
    sdf = d["sdf"]
    steps = d["steps"]
    skin = float(d.get("skin", d.get("mask", {}).get("radiusM", 0.10)))

    if zoom:
        # весь путь start→end + запас (раньше кадр брал только контакт — start/end пропадали)
        xs = [s["x"] for s in steps] + [s["nx"] for s in steps]
        ys = [s["y"] for s in steps] + [s["ny"] for s in steps]
        pad = 0.55
        min_x, max_x = min(xs) - pad, max(xs) + pad
        min_y, max_y = min(ys) - pad, max(ys) + pad
        # не меньше half×2 по стороне
        if max_x - min_x < half * 2:
            mid = 0.5 * (min_x + max_x)
            min_x, max_x = mid - half, mid + half
        if max_y - min_y < half * 2:
            mid = 0.5 * (min_y + max_y)
            min_y, max_y = mid - half, mid + half
        px = 12
        out = OUT / f'{d["id"]}-live-zoom.png'
        title_x = " ZOOM"
    else:
        min_x, max_x = d["minX"], d["maxX"]
        min_y, max_y = d["minY"], d["maxY"]
        px = 7
        out = OUT / f'{d["id"]}-live-map.png'
        title_x = ""

    margin = 48
    W = int((max_x - min_x) / res * px) + margin * 2
    H = int((max_y - min_y) / res * px) + margin * 2 + 44
    img = Image.new("RGB", (W, H), (250, 248, 242))
    draw = ImageDraw.Draw(img)

    def to_px(wx, wy):
        return (
            margin + (wx - min_x) / res * px,
            margin + 44 + (max_y - wy) / res * px,
        )

    # фон по знаку SDF
    ix0 = max(0, int((min_x - d["minX"]) / res) - 1)
    iy0 = max(0, int((min_y - d["minY"]) / res) - 1)
    ix1 = min(cols - 1, int((max_x - d["minX"]) / res) + 1)
    iy1 = min(rows - 1, int((max_y - d["minY"]) / res) + 1)
    for iy in range(iy0, iy1 + 1):
        for ix in range(ix0, ix1 + 1):
            wx = d["minX"] + ix * res
            wy = d["minY"] + iy * res
            if wx < min_x - res or wx > max_x + res or wy < min_y - res or wy > max_y + res:
                continue
            v = sdf[iy * cols + ix]
            p = to_px(wx, wy)
            if v <= 0:
                col = (52, 52, 56)
            else:
                # светлее дальше от препятствия
                t = min(1.0, v / 0.45)
                col = (
                    int(235 - 25 * t),
                    int(232 - 15 * t),
                    int(220 + 15 * t),
                )
            draw.rectangle([p[0], p[1], p[0] + px, p[1] + px], fill=col)

    # изолинии: 0 = край закраски; skin/10см = кривая скольжения (касательные)
    levels = [
        (0.0, (30, 30, 35), 2),
        (0.20, (140, 185, 230), 1),
        (0.30, (170, 200, 235), 1),
        (skin, (15, 95, 210), 3),  # NAV_RADIUS 10см — нельзя ближе
    ]
    for level, col, width in levels:
        for a, b in marching_segments(sdf, cols, rows, d["minX"], d["minY"], res, level):
            if not (
                min_x - 0.05 <= a[0] <= max_x + 0.05
                and min_y - 0.05 <= a[1] <= max_y + 0.05
                and min_x - 0.05 <= b[0] <= max_x + 0.05
                and min_y - 0.05 <= b[1] <= max_y + 0.05
            ):
                continue
            draw.line([to_px(*a), to_px(*b)], fill=col, width=width)

    # шаги
    sc = 3.2 if zoom else 2.4
    for s in steps:
        if not (min_x - 0.2 <= s["x"] <= max_x + 0.2 and min_y - 0.2 <= s["y"] <= max_y + 0.2):
            continue
        p0 = to_px(s["x"], s["y"])
        wx, wy = s["wish"]
        mx, my = s["move"]
        draw.line([p0, to_px(s["x"] + wx * sc, s["y"] + wy * sc)], fill=(70, 175, 205), width=1)
        col = (220, 85, 35) if s["slid"] else (35, 145, 65)
        draw.line([p0, to_px(s["x"] + mx * sc, s["y"] + my * sc)], fill=col, width=3 if zoom else 2)
        # нормаль ∇sdf (короткая)
        gx, gy = s.get("grad", [0, 0])
        gl = math.hypot(gx, gy) or 1
        nx, ny = gx / gl * 0.12, gy / gl * 0.12
        draw.line([p0, to_px(s["x"] + nx, s["y"] + ny)], fill=(160, 60, 180), width=1)
        r = 3.2 if zoom else 2.4
        draw.ellipse([p0[0] - r, p0[1] - r, p0[0] + r, p0[1] + r], fill=col)
        if zoom and (s["i"] % 3 == 0 or s["moved"] < 0.01):
            draw.text((p0[0] + 5, p0[1] - 8), str(s["i"]), fill=(20, 20, 20), font=FONT_S)

    s0, s1 = steps[0], steps[-1]
    for s, lab, fill, outline in (
        (s0, "START", (40, 180, 70), (10, 80, 30)),
        (s1, "END", (220, 50, 40), (120, 20, 15)),
    ):
        p = to_px(s["x"], s["y"])
        r = 9
        draw.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=fill, outline=outline, width=3)
        draw.text((p[0] + 12, p[1] - 10), lab, fill=outline, font=FONT_B)

    moved = math.hypot(s1["nx"] - s0["x"], s1["ny"] - s0["y"])
    slow = sum(1 for s in steps if s["moved"] < 0.008)
    draw.text(
        (10, 6),
        f'{d["id"]}{title_x} LIVE {d["urlPose"]}  start=({d["start"]["e"]:.3f},{d["start"]["n"]:.3f})',
        fill=(15, 15, 15),
        font=FONT_B,
    )
    draw.text(
        (10, 24),
        (
            f'bold-blue=iso {skin:.2f}m (касательная)  black=закраска  thin=+20/30cm  '
            f'cyan=wish orange=slide/T purple=n  path={moved:.2f}m steps={len(steps)} slow={slow} furn={d["furn"]}'
        ),
        fill=(55, 55, 55),
        font=FONT_S,
    )
    img.save(out)
    print("wrote", out, img.size)
    return out


def main():
    for pid in "ABC":
        src = OUT / f"{pid}-live.json"
        if not src.exists():
            print("missing", src)
            continue
        render(src, zoom=False)
        render(src, zoom=True)


if __name__ == "__main__":
    main()
