"""Original SVG art for the NeiseBot landing mockup. Every colour that changes with the theme is a CSS variable."""
_n = 0

def _poly(d):
    """The path as polygons, with curves flattened."""
    from svgpathtools import parse_path, Line
    from shapely.geometry import Polygon
    from shapely.ops import unary_union
    ps = []
    for sub in parse_path(d).continuous_subpaths():
        pts = []
        for seg in sub:
            n = 1 if isinstance(seg, Line) else max(4, min(18, int(seg.length()/5)))
            pts += [seg.point(k/n) for k in range(n)]
        if len(pts) > 2:
            ps.append(Polygon([(p.real, p.imag) for p in pts]).buffer(0))
    return unary_union(ps)

def _path(g):
    out = ""
    for p in getattr(g, "geoms", [g]):
        if p.geom_type != "Polygon" or p.area < 3:
            continue
        for ring in (p.exterior, *p.interiors):
            c = list(ring.simplify(.25).coords)[:-1]
            out += "M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in c) + "Z"
    return out

def P(d, fill, s=9, h=3.5, sw=5, line="var(--line)", v=.8):
    """A shape with a shadow crescent on the lower right, a highlight on the upper left, and an ink outline.
    The crescents are cut here, not clipped in the browser: hundreds of clip paths stall the GPU."""
    from shapely.affinity import translate
    out = f'<path d="{d}" fill="{fill}"/>'
    if (s or h) and fill != "none":
        g = _poly(d)
        for w, dx, dy, c in ((s, -s, -s*v, "shade"), (h, h, h, "hi")):
            if w:
                e = _path(g.intersection(translate(g, dx, dy).boundary.buffer(w)))
                out += f'<path d="{e}" fill="var(--{c})" fill-rule="evenodd"/>' if e else ""
    return out + f'<path d="{d}" fill="none" stroke="{line}" stroke-width="{sw}"/>'

def L(d, w=4, c="var(--line)", extra=""):
    return f'<path d="{d}" fill="none" stroke="{c}" stroke-width="{w}" {extra}/>'

def F(d, c, extra=""):
    return f'<path d="{d}" fill="{c}" {extra}/>'

def C(x, y, r, c, extra=""):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{c}" {extra}/>'

def E(x, y, rx, ry):
    return f"M{x-rx} {y}a{rx} {ry} 0 1 0 {2*rx} 0a{rx} {ry} 0 1 0 {-2*rx} 0Z"

def R(x, y, w, h, r=0):
    return f"M{x+r} {y}h{w-2*r}q{r} 0 {r} {r}v{h-2*r}q0 {r} {-r} {r}h{-(w-2*r)}q{-r} 0 {-r} {-r}v{-(h-2*r)}q0 {-r} {r} {-r}Z"

def eyes(x1, x2, y, iris="#5a3418"):
    o = ""
    for x in (x1, x2):
        o += f'<ellipse cx="{x}" cy="{y}" rx="11" ry="10" fill="#fff" stroke="var(--line)" stroke-width="3"/>' + C(x+1, y+1, 6, iris) + C(x+1, y+1, 3.4, "#1a0f08") + C(x-1.5, y-2, 2.2, "#fff")
    return o

def G(body, sw=5):
    return f'<g stroke-linejoin="round" stroke-linecap="round" stroke-width="{sw}">{body}</g>'

def sym(i, vb, body):
    return f'<symbol id="{i}" viewBox="{vb}" overflow="visible">{G(body)}</symbol>\n'

SKIN, SKIN2, GOLD, STEEL = "#F7C08F", "#A9693F", "#F6BE3B", "#C3D2DE"

def steward():
    b = P("M80 292q-2-16 14-18h26v24H80ZM128 274h26q16 2 14 24h-40Z", "#5a3418", 5)
    b += P("M54 288Q40 176 88 148H156Q204 176 190 288Q122 304 54 288Z", "#12805E", 14)
    b += P("M102 152h40l10 146q-30 4-60 0Z", "#E9A92B", 8)
    b += L("M110 190l24 0M108 256l30 0M107 274l33 0", 3, "#a8700f")
    b += P("M52 270q70 18 140 0l2 20q-72 18-144 0Z", "#FFF1D6", 6)
    b += F("M68 280l4 8M92 285l3 8M118 287v8M146 285l-3 8M172 280l-4 8", "none", 'stroke="#8a7355" stroke-width="4"')
    b += P("M56 218q66 18 132 0l2 20q-68 18-136 0Z", "#7a4420", 5) + P(R(106, 220, 32, 28, 5), GOLD, 5)
    b += P(R(115, 228, 14, 12, 2), "#7a4420", 0, 0, 3)
    b += P("M62 158Q122 124 182 158Q192 190 172 198Q122 170 72 198Q52 190 62 158Z", "#FFF1D6", 8)
    b += L("M78 164l5 9M98 157l3 9M146 157l-3 9M166 164l-5 9", 4, "#8a7355")
    b += L("M88 178Q122 224 156 178", 9, "#8a5a0a") + L("M88 178Q122 224 156 178", 5, GOLD) + P(E(122, 204, 11, 11), "#C8203A", 4, 2, 4)
    # arm with scroll
    b += P("M70 164Q30 172 24 214L56 228Q62 204 84 192Z", "#12805E", 8) + P("M20 206l40 16-5 14-40-16Z", "#FFF1D6", 4)
    b += P("M4 196l44-8 10 66-44 8Z", "#FBEBC0", 6) + P("M-2 192q24-12 54-9l1 11q-28-2-54 9Z", "#E8CD92", 3, 2, 4) + P("M10 258q24-12 52-9l1 11q-28-2-52 9Z", "#E8CD92", 3, 2, 4)
    b += L("M14 210l26-5M16 222l26-5M18 234l18-3", 3.5) + P(E(54, 236, 15, 13), SKIN, 5)
    # arm on belly / lantern hand
    b += P("M174 164Q214 174 218 214L188 226Q182 202 160 192Z", "#12805E", 8) + P("M184 218l38-10 4 14-38 11Z", "#FFF1D6", 4) + P(E(208, 238, 15, 14), SKIN, 5)
    # head
    b += P(E(62, 104, 13, 15), SKIN, 4) + P(E(182, 104, 13, 15), SKIN, 4)
    b += P("M64 92Q62 44 122 44Q182 44 180 92V116Q180 156 122 156Q64 156 64 116Z", SKIN, 11)
    b += F(E(82, 118, 13, 8), "#EE8866", 'opacity=".55"') + F(E(162, 118, 13, 8), "#EE8866", 'opacity=".55"')
    b += eyes(98, 146, 94)
    b += P("M60 108Q74 126 98 120Q122 112 146 120Q170 126 184 108Q200 160 166 188Q148 200 122 224Q96 200 78 188Q44 160 60 108Z", "#EFEAE0", 12)
    b += L("M84 150q4 20 18 30M122 178v28M160 150q-4 20-18 30M102 170q4 14 12 22M142 170q-4 14-12 22", 3.5, "#b9ae9b")
    b += P("M106 146q16 12 32 0q-4 16-16 16t-16-16Z", "#7a2f26", 0, 0, 4)
    b += P("M122 126Q100 112 72 134Q78 140 70 146Q104 156 122 136Q140 156 174 146Q166 140 172 134Q144 112 122 126Z", "#fff", 6)
    b += P(E(122, 114, 18, 15), "#F0996F", 6, 4)
    b += P("M78 76q14-14 34-4l-2 8q-16-6-30 4ZM166 76q-14-14-34-4l2 8q16-6 30 4Z", "#fff", 3, 0, 3.5)
    # hat
    b += P("M166 36Q200-10 228 6Q232 40 176 56Z", "#D8304A", 6) + L("M176 44Q200 26 220 12", 3, "#7d1023")
    b += P("M54 68Q44 14 122 8Q200 14 190 68Q122 44 54 68Z", "#0B6A4D", 13) + P("M52 62Q122 34 192 62V82Q122 54 52 82Z", GOLD, 5)
    b += P(E(122, 56, 10, 10), "#C8203A", 4, 3, 4)
    return sym("steward", "-4 0 244 304", b)

def knight():
    b = P("M202 176L250 22l10-8 5 13-46 156Z", "#EAF2F7", 5) + L("M213 168L254 34", 2.5, "#9db0be")
    b += P("M84 252h40v48H68q-2-20 16-24ZM140 252h40v24q18 4 16 24h-56Z", STEEL, 7) + L("M72 288h50M142 288h50", 3)
    b += P("M72 262Q62 176 98 156H166Q202 176 192 262L166 272 132 258 98 272Z", "#C8203A", 12) + P("M112 158h40l-4 100-16 8-16-8Z", "#E9A92B", 6)
    b += F("M132 178l12 12v18l-12 12-12-12v-18Z", "#C8203A") + P("M74 226q58 14 116 0l1 18q-59 14-118 0Z", "#6b3a1a", 5) + P(R(118, 228, 28, 22, 4), GOLD, 4)
    b += P("M164 156q42-6 48 32l-24 16q-24-8-28-28Z", STEEL, 8) + P("M100 156q-42-6-48 32l24 16q24-8 28-28Z", STEEL, 8)
    b += L("M186 164q12 8 16 24M78 164q-12 8-16 24", 3, "#7d90a0")
    b += P("M182 170l52 14-4 13-52-14Z", GOLD, 4) + P("M196 192l16 5-7 26-16-5Z", "#7a4420", 3) + P(E(202, 204, 17, 16), STEEL, 6) + L("M192 200l16 5M190 209l16 5", 3)
    b += P("M0 176Q42 176 54 158Q66 176 108 176Q112 250 54 280Q-4 250 0 176Z", GOLD, 8) + P("M12 188Q44 186 54 174Q64 186 96 188Q98 242 54 264Q10 242 12 188Z", "#12805E", 9)
    b += P("M24 222l30-26 30 26v16l-30-25-30 25Z", GOLD, 3, 2, 4) + C(12, 178, 3, "#7a5208") + C(96, 178, 3, "#7a5208") + C(54, 272, 3, "#7a5208")
    b += P("M132 26Q112-14 54 2Q66 12 54 22Q72 24 66 42Q100 22 130 48Z", "#D8304A", 9) + L("M116 26Q92 10 68 12M118 36Q96 22 78 30", 3, "#7d1023")
    b += P("M74 104Q68 34 132 32Q196 34 190 104V140Q166 168 132 168Q98 168 74 140Z", STEEL, 13)
    b += P("M88 84h88v32Q132 128 88 116Z", SKIN, 6, 0) + eyes(112, 152, 102, "#2e6fb0") + L("M96 86l27 8M168 86l-27 8", 7, "#6b3a1a")
    b += P("M126 104q6-4 12 0l6 20q-12 8-24 0Z", "#F0996F", 4, 2, 4)
    b += P("M70 76Q132 56 194 76V94Q132 74 70 94Z", "#EAF2F7", 5) + P("M124 30h16v44h-16Z", GOLD, 4) + C(82, 84, 3, "#5b6d7b") + C(182, 84, 3, "#5b6d7b")
    b += P("M76 118Q132 142 188 118V146Q162 174 132 174Q102 174 76 146Z", "#DCE7EE", 9) + L("M108 142v16M124 145v18M140 145v18M156 142v16", 5)
    return sym("knight", "-6 -8 274 310", b)

def smith():
    b = P("M82 258h38v44H64q0-20 18-22ZM134 258h38v22q18 2 18 22h-56Z", "#4c3a30", 6)
    b += P("M70 270Q62 178 94 156H160Q192 178 184 270Q127 284 70 270Z", "#2F74B5", 12)
    b += P("M90 178h74l14 96Q127 292 76 274Z", "#A9622E", 11) + L("M94 180l10-24M160 180l-10-24", 9) + L("M94 180l10-24M160 180l-10-24", 5, "#A9622E")
    b += P(R(102, 218, 50, 32, 5), "#8b4d22", 5) + L("M108 226h38", 3, "#e0a56a", 'stroke-dasharray="5 6"') + P("M136 212l5-22 10 2-5 24Z", STEEL, 2, 1, 3.5)
    b += P("M208 214L196 88l15-1 12 126Z", "#8a5528", 4) + P("M160 50h84l10 10v28l-10 10h-84l-8-10V60Z", "#93A6B5", 9) + L("M172 52v44M234 52v44", 3.5) + L("M180 62h44", 4, "#d9e5ee")
    b += P("M168 162q42 6 50 42l-26 18q-24-16-30-40Z", SKIN, 8) + P(E(212, 214, 18, 17), "#7a4420", 6) + P("M194 198l28-12 6 14-28 12Z", "#7a4420", 3)
    b += P("M84 162q-46 10-52 52l30 14q22-18 30-44Z", SKIN, 8) + P(E(44, 228, 18, 17), "#7a4420", 6) + P("M30 206l32 12-5 14-32-12Z", "#7a4420", 3)
    # braids behind
    b += P("M76 108Q52 120 56 150Q50 176 62 196Q78 190 80 168Q90 140 86 112Z", "#C9521F", 7) + P("M178 108Q202 120 198 150Q204 176 192 196Q176 190 174 168Q164 140 168 112Z", "#C9521F", 7)
    b += L("M60 134q12 8 24 0M57 156q12 8 24 0M194 134q-12 8-24 0M197 156q-12 8-24 0", 3, "#7a2b0c") + P("M56 180l22 4-2 9-21-4ZM198 180l-22 4 2 9 21-4Z", GOLD, 2, 1, 3)
    b += P("M74 88Q72 42 127 40Q182 42 180 88V116Q178 160 127 162Q76 160 74 116Z", SKIN, 11)
    b += F(E(94, 124, 13, 8), "#EE7F62", 'opacity=".6"') + F(E(160, 124, 13, 8), "#EE7F62", 'opacity=".6"') + eyes(104, 150, 104, "#3f7d3a")
    b += L("M90 86q13-9 27-1M164 86q-13-9-27-1", 6, "#8f3412") + P("M119 112q8-7 16 0l4 10q-12 9-24 0Z", "#F0996F", 4, 2, 4)
    b += P("M102 136q25 10 50 0q-6 20-25 20t-25-20Z", "#fff", 0, 0, 4) + L("M88 138l12 4M166 134l-10 6", 5, "#6d4a38", 'opacity=".7"')
    b += P("M68 96Q58 26 127 20Q196 26 186 96Q180 72 158 62Q134 78 100 70Q80 74 68 96Z", "#D95F26", 12) + L("M100 34q-16 12-20 30M127 28v34M154 34q16 12 20 28", 3, "#8f3412")
    b += P("M66 74Q127 48 188 74V92Q127 66 66 92Z", "#D8304A", 5) + P("M184 78l28-12-2 18 12 10-34 2Z", "#D8304A", 4)
    return sym("smith", "18 12 244 294", b)

def scout():
    b = P("M84 262h32v40H70q0-18 14-20ZM130 262h32v20q14 2 14 20h-46Z", "#6b4425", 6)
    b += P("M48 278Q50 172 92 150H154Q196 172 198 278L174 266 150 282 123 266 96 282 72 266Z", "#5E3EA3", 14)
    b += P("M98 160h50l10 94Q123 266 90 254Z", "#C9955A", 9) + L("M123 168v80M104 186l38 14M104 204l38-14", 3, "#7a4d1f")
    b += P("M92 222q31 10 62 0l1 14q-32 10-64 0Z", "#5a3418", 4) + P(R(113, 222, 20, 18, 3), GOLD, 3, 2, 4)
    b += P("M170 176q44-2 52-40l-26-12q-10 24-38 28Z", "#5E3EA3", 7) + P(E(212, 126, 15, 14), SKIN2, 5)
    b += P("M74 170q-32 20-28 56l28 6q4-28 20-42Z", "#5E3EA3", 7)
    b += P("M18 206l54 24-9 21-54-24Z", "#8a5528", 5) + P("M64 222l34 15-13 30-34-15Z", GOLD, 6) + P("M12 200l12 5-13 28-12-5Z", GOLD, 3) + P(E(52, 234, 15, 14), SKIN2, 5)
    b += P("M50 112Q38 32 128 6Q200 34 194 112Q192 166 122 168Q52 166 50 112Z", "#7A56C9", 14) + L("M128 10Q160 40 168 70M66 60Q80 40 100 30", 3, "#3f2478")
    b += P("M74 108Q74 62 122 60Q170 62 170 108Q170 154 122 156Q74 154 74 108Z", SKIN2, 11, 3)
    b += F(E(90, 124, 12, 7), "#C2563c", 'opacity=".45"') + F(E(154, 124, 12, 7), "#C2563c", 'opacity=".45"') + eyes(100, 146, 106, "#3a2312")
    b += P("M74 104Q84 66 126 84Q152 66 170 104Q168 58 122 54Q76 58 74 104Z", "#2a1710", 5, 2) + L("M88 92q11-7 23-1M157 92q-11-7-23-1", 5, "#1c0e08")
    b += P("M115 112q8-6 16 0l3 9q-11 8-22 0Z", "#8c5230", 3, 2, 4) + L("M104 136q18 13 38-5", 5) + L("M142 131q5-1 6-5", 4)
    b += P("M82 162Q122 186 162 162Q170 184 154 190Q122 202 90 190Q74 184 82 162Z", "#E9A92B", 7) + P("M96 186l-14 32 20 4 12-30Z", "#E9A92B", 5)
    # raven
    b += P("M200 114Q184 84 206 72Q208 46 232 48Q246 50 246 64L264 72 246 80Q248 110 222 118L206 138Z", "#30364c", 8) + L("M212 84q8 18 22 18", 3, "#6d7898") + C(233, 62, 5, "#fff") + C(234, 62, 2.6, "#111") + P("M245 62l20 10-20 7Z", GOLD, 2, 1, 3)
    return sym("scout", "-6 0 274 306", b)

def soldier():
    b = P("M14 78h12v16H10ZM32 78h12l4 16H32Z", "#5a3418", 3, 1, 4) + P("M8 82Q6 48 29 46Q52 48 50 82Q29 90 8 82Z", "var(--troop)", 6, 2, 4) + P("M9 66q20 6 40 0v7q-20 6-40 0Z", "#5a3418", 2, 0, 3)
    b += P("M10 30Q10 10 29 10Q48 10 48 30Q48 50 29 50Q10 50 10 30Z", SKIN, 5, 2, 4) + C(17, 32, 3.2, "#1a0f08") + C(35, 32, 3.2, "#1a0f08") + F(E(26, 37, 5.5, 4.2), "#E58258") + L("M17 43q9 6 18 0", 3)
    b += P("M6 28Q6 2 29 2Q52 2 52 28Q29 18 6 28Z", STEEL, 6, 2, 4) + L("M2 28q27-10 54 0", 5)
    b += L("M60 96V-22", 6) + L("M60 96V-22", 2.5, "#a56b38")
    b += '<g class="by-day">' + P("M60-20l34 10-34 14Z", "#D8304A", 4, 2, 4) + "</g>"
    b += '<g class="by-night">' + C(60, -30, 26, "url(#fireglow)") + '<g class="flame">' + F("M60-54Q80-32 60-14Q40-32 60-54Z", "#FF9A2B") + F("M60-42Q70-30 60-18Q50-30 60-42Z", "#FFE27A") + "</g></g>"
    b += P("M34 54q12 0 16-5q4 5 16 5q1 24-16 32q-17-8-16-32Z", GOLD, 4, 2, 4) + F("M42 60q6 0 8-3q2 3 8 3q1 14-8 19q-9-5-8-19Z", "#12805E")
    return sym("soldier", "0 -60 96 158", b)

def bricks(x, y, w, h, seed=1):
    import random
    r = random.Random(seed)
    o = ""
    for _ in range(int(w*h/3400)):
        bx, by = x+12+r.random()*max(1, w-52), y+14+r.random()*max(1, h-34)
        o += f"M{bx:.0f} {by:.0f}h{r.randint(14, 30)}v10"
    return L(o, 3.5, "var(--mortar)")

def flag(x, y, h, c="var(--banner)"):
    return L(f"M{x} {y}v{-h}", 7) + L(f"M{x} {y}v{-h}", 3, "#a56b38") + C(x, y-h, 6, GOLD, 'stroke="var(--line)" stroke-width="3.5"') + \
        f'<g class="flag" style="transform-origin:{x}px {y-h+20}px">' + P(f"M{x+3} {y-h+7}q22-9 40 0t36-2l-14 16 14 16q-18 8-36 0t-40 2Z", c, 5, 2, 4.5) + "</g>"

def roof(x, y, w, h):
    m = x+w/2
    b = P(f"M{x-20} {y}Q{m-w*.22} {y-h*.42} {m} {y-h}Q{m+w*.22} {y-h*.42} {x+w+20} {y}Q{m} {y+20} {x-20} {y}Z", "var(--roof)", min(22, w*.1), 5, 6)
    t = ""
    for k, f in enumerate((.2, .4, .6)):
        yy, half = y-h*f*.8, (w/2+14)*(1-f)**1.25
        t += f"M{m-half:.0f} {yy:.0f}q{half/3:.0f} 14 {half*2/3:.0f} 0t{half*2/3:.0f} 0t{half*2/3:.0f} 0"
    return b + L(t, 3.5, "var(--roofD)")

def tower(x, y, w, h, rh, seed, win=True, fl=60):
    m = x+w/2
    b = flag(m, y-rh+6, fl) if fl else ""
    b += P(f"M{x} {y-6}h{w}v{h}h{-w}Z", "var(--stone)", w*.16, 4, 6, v=0) + bricks(x, y+20, w, h-20, seed)
    b += P(f"M{x-9} {y-4}h{w+18}v20h{-w-18}Z", "var(--stoneL)", 5, 3, 5) + roof(x, y, w, rh)
    if win:
        b += C(m, y+66, 46, "url(#winglow)", 'class="by-night"') + P(f"M{m-15} {y+90}v-26q0-20 15-20t15 20v26Z", "var(--window)", 4, 0, 5) + L(f"M{m} {y+46}v44M{m-15} {y+70}h30", 3.5) + P(f"M{m-21} {y+88}h42v9h-42Z", "var(--stoneL)", 2, 2, 4)
    return b

def crenel(x, y, w, h, n, seed):
    s = w/(2*n-1)
    d = f"M{x} {y+h}V{y}"
    for k in range(n):
        d += f"h{s:.1f}"
        if k < n-1:
            d += f"v24h{s:.1f}v-24"
    return P(d+f"V{y+h}Z", "var(--stoneL)", 12, 4, 6) + bricks(x, y+44, w, h-44, seed) + L(f"M{x+3} {y+40}h{w-6}", 4, "var(--mortar)")

def banner(x, y):
    return P(f"M{x-24} {y}h48v80l-24-18-24 18Z", "var(--banner)", 7, 3, 5) + P(f"M{x-30} {y-6}h60v10h-60Z", GOLD, 3, 2, 4) + P(f"M{x-14} {y+38}l14-12 14 12v9l-14-12-14 12Z", GOLD, 2, 1, 3)

def tree(i):
    if i == "tree":
        return sym(i, "0 0 100 140", P("M42 92h16l4 44H38Z", "#7a4a26", 5) + P("M50 6Q74 0 82 24Q100 34 92 58Q98 88 68 92Q50 106 32 92Q2 88 8 58Q0 34 18 24Q26 0 50 6Z", "var(--leaf)", 14, 5) + L("M30 40q6-10 16-10M58 60q10 0 14-8M30 72q8 6 16 2", 4, "var(--leafD)"))
    return sym(i, "0 0 100 150", P("M42 118h16v28H42Z", "#6b3f1f", 5) + P("M50 62L90 122Q50 136 10 122Z", "var(--pine)", 12, 4) + P("M50 34L82 86Q50 98 18 86Z", "var(--pine)", 11, 4) + P("M50 4L74 50Q50 60 26 50Z", "var(--pine)", 9, 4))

def lord():
    awake = eyes(1100, 1148, 470, "#3b6ea5") + L("M1086 452q13-8 26 0M1162 452q-13-8-26 0", 6, "#6b3413")
    asleep = L("M1088 472q12 9 24 0M1136 472q12 9 24 0", 5) + L("M1088 456q12-6 24 1M1160 456q-12-6-24 1", 6, "#6b3413")
    b = P("M1014 592Q1016 526 1078 516H1170Q1232 526 1234 592Z", "#C8203A", 14)
    b += P("M1040 540Q1124 500 1208 540Q1216 566 1194 570Q1124 540 1054 570Q1032 566 1040 540Z", "#FFF1D6", 7) + L("M1062 546l4 9M1090 536l3 10M1158 536l-3 10M1186 546l-4 9", 4, "#8a7355")
    b += '<g class="snooze">'
    b += P(E(1064, 482, 13, 15), SKIN, 4) + P(E(1184, 482, 13, 15), SKIN, 4)
    b += P("M1066 470Q1064 420 1124 420Q1184 420 1182 470V500Q1180 546 1124 546Q1068 546 1066 500Z", SKIN, 11)
    b += F(E(1086, 494, 13, 8), "#EE8866", 'opacity=".55"') + F(E(1162, 494, 13, 8), "#EE8866", 'opacity=".55"')
    b += f'<g class="by-day">{awake}</g><g class="by-night">{asleep}</g>'
    b += P("M1062 492Q1080 510 1104 504Q1124 498 1144 504Q1168 510 1186 492Q1194 560 1124 578Q1054 560 1062 492Z", "#9A4F1E", 12) + L("M1090 530q6 16 16 24M1124 548v20M1158 530q-6 16-16 24", 3.5, "#5e2c0c")
    b += '<g class="by-day">' + P("M1104 524q20 12 40 0q-4 18-20 18t-20-18Z", "#fff", 0, 0, 4) + '</g><g class="by-night">' + P(E(1124, 532, 11, 10), "#5a1f1a", 0, 0, 4) + "</g>"
    b += P("M1124 506Q1102 496 1084 512Q1104 526 1124 514Q1144 526 1164 512Q1146 496 1124 506Z", "#B8652B", 4, 2, 4.5) + P(E(1124, 492, 18, 14), "#F0996F", 6, 4)
    b += '<g class="crown">' + P("M1070 442L1060 384 1090 410 1124 370 1158 410 1188 384 1178 442Q1124 424 1070 442Z", GOLD, 9, 4) + P("M1068 430Q1124 410 1180 430V446Q1124 426 1068 446Z", "#C8203A", 4, 2) + C(1124, 372, 6, "#C8203A", 'stroke="var(--line)" stroke-width="4"') + C(1061, 386, 5, "#2F74B5", 'stroke="var(--line)" stroke-width="4"') + C(1187, 386, 5, "#2F74B5", 'stroke="var(--line)" stroke-width="4"') + "</g>"
    b += '<g class="cap">' + P("M1058 446Q1060 384 1130 380Q1206 372 1234 446Q1202 424 1188 446Z", "#2F74B5", 10) + L("M1090 398q10 14 6 34M1134 384q10 16 6 40M1174 390q12 12 12 30", 4, "#1d4f85") + P("M1056 440Q1124 416 1192 440V460Q1124 436 1056 460Z", "#fff", 5) + P(E(1236, 452, 14, 14), "#fff", 5) + "</g></g>"
    # goblet by day
    b += '<g class="by-day">' + P("M1196 530h36q2 26-12 30v14h12v8h-36v-8h12v-14q-14-4-12-30Z", GOLD, 5, 3) + P(E(1200, 562, 15, 13), SKIN, 5) + "</g>"
    return b

def hero():
    o = []
    a = o.append
    a('<rect width="1440" height="900" fill="url(#sky)"/>')
    a('<g class="stars">' + "".join(C(x, y, r, "#FFF3C4", f'style="animation-delay:{(x*7%31)/10}s"') for x, y, r in [(60,130,3),(170,95,2),(300,160,2.4),(420,105,3),(560,140,2),(640,240,2.6),(700,110,2),(870,120,3),(930,250,2.2),(1010,100,2),(1290,120,3),(1390,190,2.4),(1330,250,2),(30,300,2),(690,350,2),(840,330,2.4),(970,330,2)]) + "</g>")
    a('<g class="orbs"><g class="orb sun"><circle cx="800" cy="200" r="150" fill="url(#sunglow)"/><g class="rays">' + "".join(f'<path d="M792 118l8-30 8 30Z" fill="#FFD65A" transform="rotate({k*30} 800 200)"/>' for k in range(12)) + "</g>" + P(E(800, 200, 62, 62), "#FFD04A", 8, 5, 5, "#b8720f") + "</g>")
    a('<g class="orb moon"><circle cx="800" cy="200" r="170" fill="url(#moonglow)"/>' + P(E(800, 200, 62, 62), "#FFEFC0", 8, 5, 5, "#8d7a4e") + C(778, 184, 12, "#E8D093") + C(822, 222, 17, "#E8D093") + C(826, 170, 7, "#E8D093") + "</g>" + "</g>")
    cl = "M30 84Q0 80 8 56Q14 38 38 44Q46 8 88 16Q110-4 138 20Q176 14 180 46Q214 44 212 66Q208 84 184 84Z"
    a('<g class="cloud" fill="var(--cloud)">' + "".join(f'<g transform="translate({x} {y}) scale({s})"><path d="{cl}"/><path d="M30 84Q0 80 8 60Q60 78 212 62Q208 84 184 84Z" fill="var(--cloudD)"/></g>' for x, y, s in [(560,250,.9),(900,150,.7),(1300,300,1),(40,110,.9),(330,70,.6)]) + "</g>")
    a('<g data-depth="6">' + F("M-40 520Q120 380 260 470T560 430T820 470T1160 420T1480 470V900H-40Z", "var(--hill1)"))
    a(L("M-40 520Q120 380 260 470T560 430T820 470T1160 420T1480 470", 4, "var(--hillline)") + "</g>")
    a('<g data-depth="12">' + F("M-40 600Q200 490 470 560T860 540T1480 560V900H-40Z", "var(--hill2)") + L("M-40 600Q200 490 470 560T860 540T1480 560", 4, "var(--hillline)"))
    # windmill
    a('<g transform="translate(-616 20)">' + G(P("M640 566l14-84h40l14 84Z", "var(--stoneL)", 8, 3) + P("M644 486q30-46 60 0Z", "var(--roof)", 8, 3) + P("M664 566v-24q0-12 10-12t10 12v24Z", "#6b3a1a", 3, 1, 4) + '<g class="mill">' + "".join(f'<g transform="rotate({r} 674 494)">' + L("M674 494v-66", 5) + P("M676 434h16v44h-16Z", "var(--cloud)", 3, 0, 3.5) + "</g>" for r in (0, 90, 180, 270)) + "</g>" + C(674, 494, 6, GOLD)) + "</g>")
    a('<use href="#pine" x="106" y="470" width="60" height="90"/><use href="#pine" x="150" y="492" width="48" height="72"/><use href="#tree" x="716" y="500" width="54" height="76"/></g>')
    a(F("M-40 700Q300 600 700 660T1480 640V900H-40Z", "var(--hill3)") + L("M-40 700Q300 600 700 660T1480 640", 4, "var(--hillline)"))
    # castle
    c = tower(884, 470, 92, 200, 150, 3, True, 44) + tower(1306, 430, 108, 240, 170, 4, True, 46)
    c += flag(1124, 150, 62) + P("M972 346h304v330H972Z", "var(--stone)", 26, 5, 6, v=0) + bricks(976, 360, 90, 300, 8) + bricks(1230, 380, 60, 280, 9)
    c += P("M960 340h328v24H960Z", "var(--stoneL)", 6, 4, 5) + roof(972, 344, 304, 206)
    c += '<g class="by-night"><circle cx="1124" cy="490" r="190" fill="url(#winglow)"/></g>'
    c += P("M1004 604V462q0-94 120-94t120 94v142Z", "var(--stoneL)", 9, 5, 6) + P("M1022 604V466q0-80 102-80t102 80v138Z", "var(--room)", 0, 0, 5)
    c += P("M1022 604V466q0-80 102-80Q1052 400 1050 500Q1050 560 1034 604ZM1226 604V466q0-80-102-80Q1196 400 1198 500Q1198 560 1214 604Z", "#A3172E", 7, 3, 5) + "@@LORD@@"
    c += P("M990 590h268v26H990Z", "var(--stoneL)", 6, 5, 6)
    c += banner(1124, 622).replace("@", "")
    c += crenel(676, 672, 800, 260, 10, 11)
    c += P("M1012 900v-76q0-74 88-74t88 74v76Z", "var(--stone)", 10, 4, 6) + P("M1030 900v-72q0-60 70-60t70 60v72Z", "#2a1710", 0, 0, 5) + L("M1052 780v120M1076 770v130M1100 768v132M1124 770v130M1148 780v120M1030 820h140M1030 860h140", 6, "#7d6a58") + banner(944, 742) + banner(1256, 742)
    a(G(c))
    # road and army
    a(F("M1024 900Q900 846 640 838T-40 850V900Z", "var(--path)") + L("M1024 900Q900 846 640 838T-40 850", 4, "var(--hillline)"))
    a('<g class="army">' + "".join(f'<g class="walk" style="animation-delay:{-k*.17:.2f}s"><use href="#soldier" x="{120+k*92}" y="{(748 if k%2 else 756)}" width="82" height="135"/></g>' for k in range(6)) + "</g>")
    a('<use href="#tree" x="-26" y="716" width="110" height="154"/><g data-depth="-14">' + G(P("M-20 910Q-10 860 40 866Q60 836 100 858Q140 846 150 884Q176 890 170 910ZM560 912Q566 874 606 878Q626 852 660 872Q700 866 704 912Z", "var(--leaf)", 12, 4)) + "</g>")
    a('<g class="fly">' + "".join(C(x, y, 3.4, "#FFE27A", f'class="ff" style="animation-delay:{-k*.8}s"') for k, (x, y) in enumerate([(90,700),(260,730),(430,690),(590,720),(720,640),(520,640),(180,650),(820,700)])) + "</g>")
    a('<g class="shoot">' + L("M0 0l-120-44", 4, "url(#tail)") + C(0, 0, 4, "#FFF3C4") + "</g>")
    ow = P("M1350 634l10 12h20l10-12 2 24q4 40-22 42q-26-2-22-42Z", "#8A6A4E", 7, 3, 4.5) + P("M1358 672q12 10 24 0v20q-12 10-24 0Z", "#E8D3AE", 3, 0, 3) + '<g class="blink">' + C(1361, 660, 7.5, "#FFE27A", 'stroke="var(--line)" stroke-width="3"') + C(1379, 660, 7.5, "#FFE27A", 'stroke="var(--line)" stroke-width="3"') + C(1361, 660, 3.2, "#111") + C(1379, 660, 3.2, "#111") + "</g>" + P("M1366 666h8l-4 8Z", GOLD, 0, 0, 3)
    ro = P("M1384 676Q1412 672 1408 634Q1392 640 1384 656Q1378 644 1364 642Q1366 622 1350 622Q1336 624 1338 642Q1334 700 1364 700Q1382 698 1384 676Z", "#F4EAD3", 7, 3, 4.5) + P("M1340 624q-4-14 6-12q2-10 9-2q10-4 7 14Z", "#D8304A", 3, 1, 4) + P("M1338 634l-15 5 15 6Z", GOLD, 2, 1, 3.5) + P("M1340 646q-8 14 3 16q8-4 4-15Z", "#D8304A", 2, 0, 3.5) + C(1350, 634, 3, "#111") + P("M1356 664q16-4 22 8q-10 14-22 6Z", "#D8B98A", 3, 1, 3.5)
    a(G('<g class="by-night">' + ow + '</g><g class="by-day">' + ro + "</g>"))
    a('<g class="birds">' + "".join(L(f"M{x} {y}q10-12 18 0q8-12 18 0", 4) for x, y in [(700,330),(748,312),(790,342)]) + "</g>")
    a('<g class="zs" fill="#FFE9AE" stroke="var(--line)" stroke-width="5" paint-order="stroke">' + "".join(f'<text class="zz" style="animation-delay:{d}s" x="{x}" y="{y}" font-size="{f}">z</text>' for x, y, f, d in [(1236,440,46,0),(1270,396,62,1.1),(1312,344,80,2.2)]) + "</g>")
    return "".join(o).replace("@@LORD@@", '<g class="lord">' + lord() + "</g>")

def lantern(x, y):
    b = C(x, y+34, 92, "url(#fireglow)") + L(f"M{x} {y-6}q-16 0-14 18M{x} {y-6}q16 0 14 18", 4.5) + P(f"M{x-20} {y+12}h40l-6-12h-28Z", GOLD, 4, 2, 4.5) + P(f"M{x-17} {y+12}h34v38h-34Z", "#FFE27A", 5, 3, 4.5) + F(f"M{x} {y+18}q12 14 0 28q-12-14 0-28Z", "#FF8A1F", 'class="flame"') + P(f"M{x-22} {y+50}h44v10h-44Z", GOLD, 3, 2, 4.5)
    return b

# --- the four posts on the war map: a landmark with its crew member ---
def ground(cx=230, rx=205):
    return F(E(cx, 272, rx, 30), "var(--mapground)")

def tent(x, y, s, c1, c2):
    return f'<g transform="translate({x} {y}) scale({s})">' + flag(100, 22, 34) + P("M100 14Q132 90 192 160H8Q68 90 100 14Z", c1, 16, 5) + P("M100 14Q112 90 134 160H66Q88 90 100 14Z", c2, 7, 0) + P("M100 62Q104 120 122 160H78Q96 120 100 62Z", "#2a1710", 0, 0, 5) + L("M8 160h184", 7, "var(--line)") + "</g>"

def posts():
    camp = ground() + tent(122, 60, .8, "#C8203A", "#FBD9A0") + tent(4, 92, 1.02, "#E07B2C", "#FBD9A0")
    camp += C(254, 254, 60, "url(#fireglow)") + P("M224 276l58-14 4 11-58 14ZM286 276l-58-14-4 11 58 14Z", "#7a4420", 3, 2, 4) + '<g class="flame">' + P("M255 206Q290 244 255 272Q220 244 255 206Z", "#FF8A1F", 0, 0, 4, "#a8420c") + F("M255 232Q272 252 255 270Q238 252 255 232Z", "#FFE27A") + "</g>"
    camp += '<use href="#knight" x="258" y="62" width="196" height="222"/>'
    forge = ground() + P("M206 34h44v96h-44Z", "var(--stone)", 8) + P("M198 26h60v16h-60Z", "var(--stoneL)", 4)
    forge += '<g class="smoke">' + C(228, 6, 16, "var(--smoke)") + C(244, -18, 22, "var(--smoke)") + C(226, -46, 28, "var(--smoke)") + "</g>"
    forge += P("M42 132h226v140H42Z", "var(--stoneL)", 16, 5) + bricks(50, 140, 210, 120, 21) + P("M18 142Q40 70 78 60H236Q272 70 292 142Q156 122 18 142Z", "var(--roof)", 18, 5) + L("M52 112q30 12 60 0t60 0t60 0t30 0M76 86q26 10 52 0t52 0t50 0", 3.5, "var(--roofD)")
    forge += C(114, 226, 96, "url(#fireglow)") + P("M64 272v-58q0-48 50-48t50 48v58Z", "#3a1c10", 0, 0, 6) + '<g class="flame">' + F("M114 186Q156 236 142 270H86Q72 236 114 186Z", "#FF7A1A") + F("M114 216Q138 248 130 270H98Q90 248 114 216Z", "#FFE27A") + "</g>"
    forge += P("M182 236h92l14 10q-20 14-46 14v12h18v12h-62v-12h16v-14q-24-2-32-22Z", "#7C8E9D", 7) + '<use href="#smith" x="258" y="56" width="188" height="227"/>'
    treas = ground() + P("M44 118h212v154H44Z", "var(--stoneL)", 16, 5) + bricks(50, 130, 200, 130, 31) + P("M22 124L150 34 278 124Z", "var(--roof)", 18, 5) + P(E(150, 92, 17, 17), GOLD, 5) + L("M150 82v20M144 86h9q6 5 0 7h-6q-6 5 0 7h9", 3, "#7a5208")
    treas += P("M74 140h20v132H74ZM206 140h20v132h-20Z", "var(--stone)", 5, 3) + P("M112 272v-74q0-38 38-38t38 38v74Z", "#7a4420", 9) + L("M150 160v112M114 200h72M114 238h72", 4) + P(E(150, 220, 10, 10), GOLD, 3)
    treas += P("M176 288Q176 246 210 244Q222 220 246 234Q276 232 280 262Q300 270 296 288Z", GOLD, 12, 5) + L("M200 268q10-7 20 0M232 256q10-7 20 0M228 278q10-7 20 0M256 276q10-7 20 0M212 252q8-6 16 0", 4, "#a8700f") + F("M262 226l5 11 11 5-11 5-5 11-5-11-11-5 11-5Z", "#fff", 'class="glint"')
    treas += '<use href="#steward" x="262" y="66" width="178" height="221"/>'
    watch = ground() + P("M74 276L98 112h12L92 276ZM226 276L202 112h-12l18 164Z", "#8a5528", 5) + L("M88 236L210 176M212 236L92 176", 11) + L("M88 236L210 176M212 236L92 176", 5, "#a56b38") + P("M130 276V120M130 276", "none", 0, 0, 1)
    watch += L("M136 276V130M164 276V130M136 250h28M136 226h28M136 202h28M136 178h28M136 154h28", 9) + L("M136 276V130M164 276V130M136 250h28M136 226h28M136 202h28M136 178h28M136 154h28", 4, "#c98f55")
    watch += P("M88 44h12v62H88ZM200 44h12v62h-12Z", "#8a5528", 3) + C(150, 70, 80, "url(#fireglow)") + '<g class="flame">' + F("M150 40Q174 70 150 92Q126 70 150 40Z", "#FF8A1F") + F("M150 60Q162 76 150 90Q138 76 150 60Z", "#FFE27A") + "</g>" + P("M128 88h44l-8 18h-28Z", "#5b6d7b", 5)
    watch += P("M66 100h168l-8 32H74Z", "#A9622E", 10, 4) + L("M96 102v28M124 102v28M152 102v28M180 102v28M208 102v28", 3.5) + P("M62 50L150-10 238 50Q150 34 62 50Z", "var(--roof)", 12, 5) + flag(150, -6, 40)
    watch += '<use href="#scout" x="246" y="58" width="203" height="226"/>'
    return {"camp": G(camp), "forge": G(forge), "treasury": G(treas), "watch": G(watch)}

def map_svg():
    b = P("M26 40Q180 12 340 34T640 26T940 34T1174 30Q1190 200 1172 330T1180 640T1172 920Q1010 946 840 926T540 938T240 926T24 934Q8 760 28 620T20 320T26 40Z", "var(--paperedge)", 0, 0, 7)
    inner = "M48 60Q190 34 340 56T640 48T940 56T1152 52Q1168 200 1150 330T1158 640T1150 898Q1010 924 840 904T540 916T240 904T46 912Q30 760 50 620T42 320T48 60Z"
    b += f'<clipPath id="mapclip"><path d="{inner}"/></clipPath><g clip-path="url(#mapclip)"><path d="{inner}" fill="var(--paper1)"/><rect width="1200" height="960" fill="url(#papervig)"/>'
    b += F("M0 250Q200 180 400 260T800 230T1200 280V720Q1000 780 780 730T380 760T0 700Z", "var(--mapland)") + F("M470 960Q520 860 640 850T800 900T900 960Z", "var(--mapsea)") + F("M1000 0Q1010 70 1090 90T1200 80V0Z", "var(--mapsea)")
    b += L("M556 896q14-10 28 0t28 0M650 886q14-10 28 0t28 0M600 924q14-10 28 0t28 0M1090 40q14-10 28 0t28 0", 4, "var(--mapink)", 'opacity=".5"')
    b += L("M0 330h1200M0 640h1200M300 0v960M600 0v960M900 0v960", 2, "var(--mapink)", 'opacity=".14"')
    mt = lambda x, y, s: f'<g transform="translate({x} {y}) scale({s})">' + P("M0 80L46 6 68 40 88 16 134 80Z", "var(--mapmount)", 12, 4, 4, "var(--mapink)") + F("M46 6L62 32 48 30 40 38 32 28Z", "var(--paper1)") + "</g>"
    b += mt(500, 86, 1) + mt(604, 110, .8) + mt(440, 126, .7)
    b += "</g>"
    for x, y, s in [(470,250,56),(700,236,60),(744,254,48),(66,520,60),(110,540,48),(1080,560,56),(486,640,46),(672,640,50)]:
        b += f'<use href="#{"pine" if (x+y)%3 else "tree"}" x="{x}" y="{y}" width="{s}" height="{s*1.5:.0f}"/>'
    t = ["M520 440Q450 340 410 330T330 300", "M680 440Q750 340 790 330T870 300", "M530 540Q470 640 420 660T350 730", "M670 540Q730 640 780 660T850 730"]
    b += "".join(L(d, 9, "var(--trail)", 'class="trail" stroke-dasharray="3 22"') for d in t)
    b += "".join(f'<g class="scouting"><circle r="24" fill="url(#fireglow)" class="by-night"/>' + P("M-11-13h22v14q-1 11-11 17q-10-6-11-17Z", GOLD if k % 2 else "#D8304A", 4, 2, 4) + f'<animateMotion dur="{9+k}s" repeatCount="indefinite" keyPoints="0;1;1;0;0" keyTimes="0;.4;.5;.9;1" calcMode="linear" path="{d}"/></g>' for k, d in enumerate(t))
    b += '<g transform="translate(600 800)" class="compass">' + "</g>"
    b += '<g transform="translate(600 748) scale(.92)">' + P(E(0, 0, 52, 52), "var(--paper1)", 6, 3, 5, "var(--mapink)") + "".join(f'<g transform="rotate({r})">' + P("M0-74L12-12H-12Z", c, 4, 0, 4, "var(--mapink)") + "</g>" for r, c in ((90, GOLD), (180, GOLD), (270, GOLD), (0, "#D8304A"))) + C(0, 0, 9, "var(--mapink)") + "</g>"
    cast = tower(494, 408, 52, 120, 84, 41, False, 30) + tower(654, 408, 52, 120, 84, 42, False, 30) + P("M548 384h104v140H548Z", "var(--stone)", 14, 4) + roof(548, 384, 104, 98) + flag(600, 292, 40) + C(600, 430, 60, "url(#winglow)", 'class="by-night"') + P("M584 450v-26q0-20 16-20t16 20v26Z", "var(--window)", 3, 0, 5) + crenel(510, 478, 180, 84, 5, 43) + P("M574 562v-34q0-30 26-30t26 30v34Z", "#7a4420", 6) + L("M600 498v64M576 530h48", 4)
    b += F(E(600, 562, 140, 20), "var(--mapground)") + cast
    return G(b)

DEFS = """
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--sky1)"/><stop offset=".42" stop-color="var(--sky2)"/><stop offset=".68" stop-color="var(--sky3)"/></linearGradient>
<radialGradient id="sunglow"><stop offset=".3" stop-color="#FFF3B8" stop-opacity=".85"/><stop offset="1" stop-color="#FFF3B8" stop-opacity="0"/></radialGradient>
<radialGradient id="moonglow"><stop offset=".3" stop-color="#FFEFC0" stop-opacity=".42"/><stop offset="1" stop-color="#FFEFC0" stop-opacity="0"/></radialGradient>
<radialGradient id="winglow"><stop offset="0" stop-color="#FFC24A" stop-opacity=".75"/><stop offset="1" stop-color="#FFC24A" stop-opacity="0"/></radialGradient>
<radialGradient id="fireglow"><stop offset="0" stop-color="#FFB03A" stop-opacity="var(--fire)"/><stop offset="1" stop-color="#FFB03A" stop-opacity="0"/></radialGradient>
<linearGradient id="tail" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="-120" y2="-44"><stop stop-color="#FFF3C4"/><stop offset="1" stop-color="#FFF3C4" stop-opacity="0"/></linearGradient><radialGradient id="papervig" r=".75"><stop offset=".55" stop-color="var(--paper2)" stop-opacity="0"/><stop offset="1" stop-color="var(--paper2)"/></radialGradient>
<symbol id="crest" viewBox="0 0 40 46"><path d="M20 1 38 6V22C38 34 30 41 20 45 10 41 2 34 2 22V6Z" fill="#16A477" stroke="#E0A526" stroke-width="2"/><path d="M5 27 20 15 35 27V32L20 20 5 32Z" fill="#E0A526"/><path d="M16 36V28H18V30H19V28H21V30H22V28H24V36Z" fill="#0A3A2C"/></symbol>
"""

def candle():
    b = '<g class="by-night">' + C(60, 40, 170, "url(#winglow)") + "</g>" + P("M8 176Q60 214 112 176Q116 200 60 206Q4 200 8 176Z", GOLD, 6, 3) + P(E(60, 178, 52, 13), GOLD, 5, 3)
    b += P("M36 74Q48 66 60 72Q74 64 84 76V170Q60 184 36 170Z", "#FBEFCF", 9, 4) + P("M34 78q-4 34 6 36t8-20q2-14 10-8t8 24q8 10 10-10t10-26Q72 62 34 78Z", "#fff", 3, 0, 4) + L("M60 72V54", 4)
    return G(b + '<g class="by-night"><g class="flame">' + F("M60 2Q84 36 60 60Q36 36 60 2Z", "#FF9A2B") + F("M60 26Q72 44 60 58Q48 44 60 26Z", "#FFE27A") + "</g></g>")

def coins():
    c = lambda x, y: P(f"M{x-26} {y}v10q26 18 52 0v-10Z", "#D99A1C", 4, 1, 4) + P(E(x, y, 26, 12), GOLD, 3, 2, 4)
    return G(c(40, 92) + c(42, 80) + c(38, 68) + c(96, 104) + c(98, 92) + c(140, 118))

def defs():
    return DEFS + steward() + knight() + smith() + scout() + soldier() + tree("tree") + tree("pine") + sym("lantern", "0 0 60 80", lantern(30, 12))
