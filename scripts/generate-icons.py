"""Generate dependency-free PWA icons in the app's existing palette."""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path


BACKGROUND = (23, 63, 53, 255)
GOLD = (231, 202, 141, 255)
CREAM = (248, 246, 239, 255)
SUPERSAMPLE = 4


def distance_to_segment(px, py, ax, ay, bx, by):
    dx = bx - ax
    dy = by - ay
    length_sq = dx * dx + dy * dy
    if length_sq == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def blend(base, top, alpha):
    return tuple(
        round(base[index] * (1 - alpha) + top[index] * alpha) for index in range(4)
    )


def render_icon(size):
    hi_size = size * SUPERSAMPLE
    hi_pixels = [BACKGROUND] * (hi_size * hi_size)
    cx = cy = hi_size / 2

    for y in range(hi_size):
        for x in range(hi_size):
            index = y * hi_size + x
            nx = (x + 0.5 - cx) / hi_size
            ny = (y + 0.5 - cy) / hi_size
            radius = math.hypot(nx, ny)
            color = BACKGROUND

            if 0.31 < radius < 0.43:
                color = blend(color, GOLD, 0.24)
            if radius < 0.27:
                color = blend(color, CREAM, 0.035)

            hi_pixels[index] = color

    stroke = hi_size * 0.045
    points = [
        (0.67 * hi_size, 0.28 * hi_size),
        (0.34 * hi_size, 0.28 * hi_size),
        (0.53 * hi_size, 0.50 * hi_size),
        (0.34 * hi_size, 0.72 * hi_size),
        (0.69 * hi_size, 0.72 * hi_size),
    ]

    for y in range(hi_size):
        for x in range(hi_size):
            px = x + 0.5
            py = y + 0.5
            if any(
                distance_to_segment(px, py, *start, *end) <= stroke
                for start, end in zip(points, points[1:])
            ):
                hi_pixels[y * hi_size + x] = GOLD

    pixels = bytearray()
    sample_count = SUPERSAMPLE * SUPERSAMPLE
    for y in range(size):
        for x in range(size):
            sums = [0, 0, 0, 0]
            for sy in range(SUPERSAMPLE):
                row = (y * SUPERSAMPLE + sy) * hi_size
                for sx in range(SUPERSAMPLE):
                    color = hi_pixels[row + x * SUPERSAMPLE + sx]
                    for channel in range(4):
                        sums[channel] += color[channel]
            pixels.extend(round(value / sample_count) for value in sums)

    return bytes(pixels)


def write_png(path, size):
    raw = render_icon(size)
    stride = size * 4
    scanlines = b"".join(
        b"\x00" + raw[offset : offset + stride] for offset in range(0, len(raw), stride)
    )

    def chunk(kind, payload):
        body = kind + payload
        return (
            struct.pack(">I", len(payload))
            + body
            + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(scanlines, 9))
        + chunk(b"IEND", b"")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def main():
    icon_dir = Path(__file__).resolve().parent.parent / "public" / "icons"
    for filename, size in (
        ("icon-192.png", 192),
        ("icon-512.png", 512),
        ("apple-touch-icon.png", 180),
    ):
        write_png(icon_dir / filename, size)
        print(f"generated {filename} ({size}x{size})")


if __name__ == "__main__":
    main()
