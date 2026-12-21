#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.61.1"]
# ///
"""Draws the SecretGuard icon and wordmark, and exports them.

Usage: uv run scripts/icon.py

Each image has scan corners and a scan beam that crosses a word.
- icon.svg: the beam crosses "Secret". The letters before the beam are the
  original value, and the dots after it are the replaced value.
- icon-small.svg: a simpler version of the icon for 16 to 64 px, with "S" only.
- wordmark.svg: the beam crosses "SecretGuard" in front of the G, and "Guard"
  fades out. The README shows it.

It writes docs/images/icon/: icon.svg, icon-small.svg, wordmark.svg,
icon-<size>.png, and favicon.ico.

The letters are glyph outlines of JetBrains Mono ExtraBold (SIL Open Font
License), so the SVG files do not need the font. The script downloads the pinned
font release and checks its SHA-256. It needs rsvg-convert (librsvg) and magick
(ImageMagick 7) on PATH.
"""
import hashlib
import io
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
OUTPUT_DIR = ROOT / "docs" / "images" / "icon"
FONT_URL = "https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip"
FONT_SHA256 = "6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf"
FONT_MEMBER = "fonts/ttf/JetBrainsMono-ExtraBold.ttf"
TEXT_COLOR = "#ececef"
ACCENT_COLOR = "#6fb4e8"
FADE_START_OPACITY = 0.6
LARGE_PNG_SIZES = (128, 256, 512, 1024)
SMALL_PNG_SIZES = (16, 32, 48, 64)


@dataclass(frozen=True)
class Layout:
    """One image. The beam is followed by dots, or by letters that fade out."""

    width: int
    height: int
    corner_inset_x: float
    corner_inset_y: float
    corner_length: float
    corner_stroke: float
    font_size: float
    original_text: str
    beam_width: float
    beam_height: float
    trail_height: float
    beam_gap_cells: float
    dot_count: int = 0
    dot_radius: float = 0
    faded_text: str = ""


# LARGE and WORDMARK share the font size, so their strokes, beam, and corners match.
LARGE = Layout(
    width=512, height=512, corner_inset_x=56, corner_inset_y=128, corner_length=60, corner_stroke=22,
    font_size=92, original_text="Secr", dot_count=2, dot_radius=14,
    beam_width=11, beam_height=176, trail_height=128, beam_gap_cells=0.65)

# 16 px cannot show six cells, so the small icon keeps "S" and two dots.
SMALL = Layout(
    width=64, height=64, corner_inset_x=6, corner_inset_y=10, corner_length=11, corner_stroke=4,
    font_size=24, original_text="S", dot_count=2, dot_radius=3.6,
    beam_width=2.5, beam_height=30, trail_height=20, beam_gap_cells=0.55)

WORDMARK = Layout(
    width=960, height=320, corner_inset_x=56, corner_inset_y=44, corner_length=60, corner_stroke=22,
    font_size=92, original_text="Secret", faded_text="Guard",
    beam_width=11, beam_height=176, trail_height=128, beam_gap_cells=0.65)


def number(value):
    return f"{value:.2f}".rstrip("0").rstrip(".")


def download_font():
    with urllib.request.urlopen(FONT_URL) as response:
        archive = response.read()
    digest = hashlib.sha256(archive).hexdigest()
    if digest != FONT_SHA256:
        sys.exit(f"{FONT_URL} has SHA-256 {digest}, expected {FONT_SHA256}")
    with zipfile.ZipFile(io.BytesIO(archive)) as zip_file:
        return TTFont(io.BytesIO(zip_file.read(FONT_MEMBER)))


class Typeface:
    """Glyph outlines of a monospace font, placed one glyph per cell."""

    def __init__(self, font):
        self.glyph_set = font.getGlyphSet()
        self.cmap = font.getBestCmap()
        self.units_per_em = font["head"].unitsPerEm
        self.x_height = font["OS/2"].sxHeight
        self.cap_height = font["OS/2"].sCapHeight
        self.advance = self.glyph_set[self.cmap[ord("s")]].width
        hyphen_bounds = self.bounds("-")
        self.hyphen_center = (hyphen_bounds[1] + hyphen_bounds[3]) / 2

    def bounds(self, character):
        pen = BoundsPen(self.glyph_set)
        self.glyph_set[self.cmap[ord(character)]].draw(pen)
        return pen.bounds

    def outline(self, character, size, center_x, baseline_y):
        """SVG path data of one glyph whose ink is centered on center_x."""
        scale = size / self.units_per_em
        ink_left, _, ink_right, _ = self.bounds(character)
        origin_x = center_x - (ink_left + ink_right) / 2 * scale
        pen = SVGPathPen(self.glyph_set, ntos=number)
        transform = (scale, 0, 0, -scale, origin_x, baseline_y)
        self.glyph_set[self.cmap[ord(character)]].draw(TransformPen(pen, transform))
        return pen.getCommands()


def scan_corners(layout):
    """Viewfinder corners: SecretGuard finds the value in the request."""
    left, right = layout.corner_inset_x, layout.width - layout.corner_inset_x
    top, bottom = layout.corner_inset_y, layout.height - layout.corner_inset_y
    length = layout.corner_length
    corners = " ".join([
        f"M{number(left)} {number(top + length)} V{number(top)} H{number(left + length)}",
        f"M{number(right - length)} {number(top)} H{number(right)} V{number(top + length)}",
        f"M{number(right)} {number(bottom - length)} V{number(bottom)} H{number(right - length)}",
        f"M{number(left + length)} {number(bottom)} H{number(left)} V{number(bottom - length)}",
    ])
    return (f'  <path d="{corners}" fill="none" stroke="{TEXT_COLOR}" '
            f'stroke-width="{number(layout.corner_stroke)}" stroke-linecap="round" stroke-linejoin="round"/>\n')


def scan_beam(typeface, layout):
    """The original letters, the beam, and the dots or faded letters after it."""
    scale = layout.font_size / typeface.units_per_em
    cell = typeface.advance * scale
    original_cells = len(layout.original_text)
    after_beam_cell = original_cells + layout.beam_gap_cells
    total_cells = after_beam_cell + layout.dot_count + len(layout.faded_text)
    # Center the ink, not the cells, so side bearings do not shift the image.
    first_left, _, first_right, _ = typeface.bounds(layout.original_text[0])
    ink_left = cell / 2 - (first_right - first_left) / 2 * scale
    if layout.dot_count:
        ink_right = (total_cells - 0.5) * cell + layout.dot_radius
    else:
        last_left, _, last_right, _ = typeface.bounds(layout.faded_text[-1])
        ink_right = (total_cells - 0.5) * cell + (last_right - last_left) / 2 * scale
    left_x = (layout.width - ink_left - ink_right) / 2
    right_x = left_x + total_cells * cell
    if any(character.isupper() for character in layout.original_text + layout.faded_text):
        # Mixed case: center between the x-height and the cap height.
        baseline_y = layout.height / 2 + (typeface.x_height + typeface.cap_height) / 4 * scale
    else:
        baseline_y = layout.height / 2 + typeface.x_height / 2 * scale
    middle_y = layout.height / 2
    # Dots stand for lowercase letters, so they sit at the height of a hyphen.
    dot_y = baseline_y - typeface.hyphen_center * scale
    beam_x = left_x + (original_cells + layout.beam_gap_cells / 2) * cell
    after_beam_x = left_x + after_beam_cell * cell

    def outlines(text, first_cell):
        return " ".join(
            typeface.outline(character, layout.font_size, left_x + (first_cell + index + 0.5) * cell, baseline_y)
            for index, character in enumerate(text))

    gradients = (
        '<linearGradient id="trail" x1="0" y1="0" x2="1" y2="0">'
        f'<stop offset="0" stop-color="{ACCENT_COLOR}" stop-opacity="0.28"/>'
        f'<stop offset="1" stop-color="{ACCENT_COLOR}" stop-opacity="0"/></linearGradient>')
    after_beam = ""
    if layout.faded_text:
        gradients += (
            f'<linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="{number(after_beam_x)}" y1="0" '
            f'x2="{number(right_x)}" y2="0">'
            f'<stop offset="0" stop-color="{TEXT_COLOR}" stop-opacity="{FADE_START_OPACITY}"/>'
            f'<stop offset="1" stop-color="{TEXT_COLOR}" stop-opacity="0"/></linearGradient>')
        after_beam += f'  <path fill="url(#fade)" d="{outlines(layout.faded_text, after_beam_cell)}"/>\n'
    if layout.dot_count:
        dots = "".join(
            f'<circle cx="{number(left_x + (after_beam_cell + index + 0.5) * cell)}" cy="{number(dot_y)}" '
            f'r="{number(layout.dot_radius)}"/>' for index in range(layout.dot_count))
        after_beam += f'  <g fill="{ACCENT_COLOR}">{dots}</g>\n'

    glow_width = layout.beam_width * 3
    beam_top = middle_y - layout.beam_height / 2
    return (
        f'  <defs>{gradients}</defs>\n'
        f'  <rect x="{number(beam_x)}" y="{number(middle_y - layout.trail_height / 2)}" '
        f'width="{number(right_x - beam_x)}" height="{number(layout.trail_height)}" fill="url(#trail)"/>\n'
        f'  <path fill="{TEXT_COLOR}" d="{outlines(layout.original_text, 0)}"/>\n'
        + after_beam
        + f'  <rect x="{number(beam_x - glow_width / 2)}" y="{number(beam_top)}" width="{number(glow_width)}" '
          f'height="{number(layout.beam_height)}" rx="{number(glow_width / 2)}" fill="{ACCENT_COLOR}" '
          'fill-opacity="0.22"/>\n'
        + f'  <rect x="{number(beam_x - layout.beam_width / 2)}" y="{number(beam_top)}" '
          f'width="{number(layout.beam_width)}" height="{number(layout.beam_height)}" '
          f'rx="{number(layout.beam_width / 2)}" fill="{ACCENT_COLOR}"/>\n')


def image_svg(typeface, layout):
    width, height = layout.width, layout.height
    radius = min(width, height) * 114 / 512
    border = min(width, height) * 4 / 512
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">\n'
        '  <title>SecretGuard</title>\n'
        '  <defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">'
        '<stop offset="0" stop-color="#24242b"/><stop offset="1" stop-color="#111114"/></linearGradient></defs>\n'
        f'  <rect width="{width}" height="{height}" rx="{number(radius)}" fill="url(#tile)"/>\n'
        f'  <rect x="{number(border / 2)}" y="{number(border / 2)}" width="{number(width - border)}" '
        f'height="{number(height - border)}" rx="{number(radius - border / 2)}" fill="none" stroke="#ffffff" '
        f'stroke-opacity="0.08" stroke-width="{number(border)}"/>\n'
        + scan_corners(layout)
        + scan_beam(typeface, layout)
        + '</svg>\n')


def run(*command):
    subprocess.run(command, check=True)


def main():
    for tool in ("rsvg-convert", "magick"):
        if shutil.which(tool) is None:
            sys.exit(f"{tool} is not on PATH")
    typeface = Typeface(download_font())
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    large_svg = OUTPUT_DIR / "icon.svg"
    small_svg = OUTPUT_DIR / "icon-small.svg"
    large_svg.write_text(image_svg(typeface, LARGE))
    small_svg.write_text(image_svg(typeface, SMALL))
    (OUTPUT_DIR / "wordmark.svg").write_text(image_svg(typeface, WORDMARK))
    for svg, sizes in ((large_svg, LARGE_PNG_SIZES), (small_svg, SMALL_PNG_SIZES)):
        for size in sizes:
            run("rsvg-convert", "-w", str(size), "-h", str(size), str(svg),
                "-o", str(OUTPUT_DIR / f"icon-{size}.png"))
    run("magick", *(str(OUTPUT_DIR / f"icon-{size}.png") for size in SMALL_PNG_SIZES),
        str(OUTPUT_DIR / "favicon.ico"))
    print(f"Wrote {OUTPUT_DIR.relative_to(ROOT)}/")


if __name__ == "__main__":
    main()
