"""Makes CorviSymbols.ttf: the symbols that programs print in a terminal, out of three fonts with an open licence.

    uvx --from fonttools==4.69.1 python apps/desktop-blood/fonts/symbols.py

A symbol comes from Iosevka Term, or else from Noto Sans Symbols 2, and one that takes two columns from Noto Emoji. Left
out are the lines and blocks (U+2500 to U+259F) that the terminal draws itself, and the letters that flags are made of.
"""
import hashlib
import io
import unicodedata
import urllib.request
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

FROM = [
    (
        "https://raw.githubusercontent.com/ryanoasis/nerd-fonts/v3.5.1/patched-fonts/IosevkaTerm/IosevkaTermNerdFont-Regular.ttf",
        "5c12e7d30e97ff997c10e9b0acb2ed7f8495134e0f33b1176136f9e6d36d8e00",
    ),
    (
        "https://raw.githubusercontent.com/notofonts/notofonts.github.io/08a5a5754f1c3f50860e46818dcc46c8f0878099/fonts/NotoSansSymbols2/hinted/ttf/NotoSansSymbols2-Regular.ttf",
        "c4a0a80f0041ce4be81e2478faad22776d23edb98ae3f0d19bd37044820ecf9d",
    ),
    (
        "https://raw.githubusercontent.com/google/fonts/8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf",
        "de6c18832938afc99caf132b39d6a30a19bac7f2e812e28db2535b4608d27551",
    ),
]
BLOCKS = [(0x2190, 0x24FF), (0x25A0, 0x27FF), (0x2900, 0x297F), (0x2B00, 0x2BFF), (0x1F000, 0x1F1E5), (0x1F200, 0x1FBFF)]
EM = 1000
# How wide a column is: the window knows it as MARK_W.
WIDE = 500
TALL = 1000
# So much may stick out at a side, as between two that join.
MOST_OUT = 30


def font_at(url: str, sha256: str) -> TTFont:
    data = urllib.request.urlopen(url).read()
    found = hashlib.sha256(data).hexdigest()
    if found != sha256:
        raise SystemExit(f"{url}: sha256 {found}, expected {sha256}")
    return TTFont(io.BytesIO(data))


def main() -> None:
    fonts = [font_at(*one) for one in FROM]
    empty = TTGlyphPen(None).glyph()
    glyphs, letters, widths = {".notdef": empty}, {}, {".notdef": WIDE}
    for first, last in BLOCKS:
        for letter in range(first, last + 1):
            is_wide = unicodedata.east_asian_width(chr(letter)) in "WF"
            font = next((one for one in (reversed(fonts) if is_wide else fonts) if letter in one.getBestCmap()), None)
            if font is None:
                continue
            drawn = font.getGlyphSet()
            # Outlines only: the terminal takes none that are put together out of others.
            lines, box, pen = DecomposingRecordingPen(drawn), BoundsPen(drawn), TTGlyphPen(None)
            it = drawn[font.getBestCmap()[letter]]
            it.draw(lines)
            it.draw(box)
            if box.bounds is None:
                continue
            left, low, right, high = box.bounds
            size, room = EM / font["head"].unitsPerEm, WIDE * (2 if is_wide else 1)
            by, along, up = size, 0.0, 0.0
            if round(it.width * size) != room or left * size < -MOST_OUT or right * size > room + MOST_OUT:
                # One of another width is made to fit, in the middle, around the height that it had.
                by = min(size, room / (right - left), TALL / (high - low))
                along, up = room / 2 - (left + right) / 2 * by, (low + high) / 2 * (size - by)
            lines.replay(TransformPen(pen, (by, 0, 0, by, along, up)))
            name = f"u{letter:X}"
            glyphs[name], letters[letter], widths[name] = pen.glyph(), name, room
    made = FontBuilder(EM, isTTF=True)
    made.setupGlyphOrder(list(glyphs))
    # A character past U+FFFF makes the table for all characters, which is the one the window reads.
    made.setupCharacterMap(letters)
    made.setupGlyf(glyphs)
    made.setupHorizontalMetrics({name: (widths[name], getattr(it, "xMin", 0)) for name, it in glyphs.items()})
    made.setupHorizontalHeader(ascent=965, descent=-215)
    made.setupNameTable({"familyName": "Corvi Symbols", "styleName": "Regular"})
    made.setupOS2()
    made.setupPost(keepGlyphNames=False)
    # The same file comes out every time.
    made.font["head"].created = made.font["head"].modified = 0
    made.font.recalcTimestamp = False
    to = Path(__file__).with_name("CorviSymbols.ttf")
    made.save(to)
    print(f"{len(letters)} symbols, {to.stat().st_size} bytes in {to}")


if __name__ == "__main__":
    main()
