"""Draws the website's scenes and characters, and writes them to apps/site/src/art. The output is committed,
so building the site needs no Python. All of it is our own drawing; nothing comes from the game.

    python3 -m venv .venv && .venv/bin/pip install -r tools/site-art/requirements.txt
    .venv/bin/python tools/site-art/generate.py

Colours are the names in apps/site/src/styles/tokens.css, which give each one a day and a night value.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import art

OUT = os.path.join(HERE, "..", "..", "apps", "site", "src", "art")


def svg(view_box, body, cls="", extra=""):
    attrs = (f' class="{cls}"' if cls else "") + f' viewBox="{view_box}"' + extra
    return f'<svg xmlns="http://www.w3.org/2000/svg"{attrs} aria-hidden="true">{body}</svg>\n'


LANTERN = '<g class="by-night"><use href="#lantern" x="{}" y="{}" width="60" height="80"/></g>'
STEWARD = '<g class="steward-hero"><use href="#steward" x="700" y="456" width="188" height="234"/>' + LANTERN.format(832, 628) + "</g>"
GATE = ('<path d="M-10 120Q300 40 720 90T1450 60V200H-10Z" fill="var(--hill2)"/><path d="M-10 160Q360 90 760 140T1450 120V200H-10Z" fill="var(--hill3)"/>'
        + "".join(f'<use href="#{i}" x="{x}" y="{y}" width="{w}" height="{h}"/>' for i, x, y, w, h in [
            ("pine", 60, 26, 80, 120), ("pine", 130, 44, 62, 93), ("tree", 1290, 20, 84, 118), ("scout", 556, 26, 128, 143),
            ("knight", 792, 18, 134, 152), ("smith", 712, 42, 112, 135), ("steward", 634, 34, 118, 147)]))

files = {
    "symbols": f'<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>{art.defs()}</defs></svg>\n',
    "hero": svg("0 0 1440 900", art.hero() + STEWARD, "scene", ' preserveAspectRatio="xMaxYMax slice"'),
    "map": svg("0 0 1200 960", art.map_svg()),
    "gate": svg("0 0 1440 190", GATE, extra=' preserveAspectRatio="xMidYMax slice"'),
    "steward": svg("-6 0 280 310", '<use href="#steward" x="0" y="0" width="244" height="304"/>' + LANTERN.format(178, 234)),
    "candle": svg("0 0 120 210", art.candle()),
    "coins": svg("0 0 170 140", art.coins()),
    **{f"post-{name}": svg("0 -76 460 384", body) for name, body in art.posts().items()},
}
os.makedirs(OUT, exist_ok=True)
for name, body in files.items():
    with open(os.path.join(OUT, f"{name}.svg"), "w") as f:
        f.write(body)
    print(f"{name}.svg {len(body) // 1024} KB")
