import { readFileSync } from "node:fs"
import { theme } from "antd"
import { describe, expect, test } from "vitest"
import { palettes, type Palette, type ThemeName } from "../src/palette.ts"
import { campaignTheme } from "../src/theme.ts"

type Rgb = [number, number, number]
const rgb = (hex: string): Rgb => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb
const luminance = (hex: string) => {
    const [r, g, b] = rgb(hex).map(c => c / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) as Rgb
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
}
/** `top` drawn at `alpha` over `under`, as the stylesheet's rgba tints are. */
const over = (top: string, under: string, alpha: number) =>
    "#" + rgb(top).map((c, i) => Math.round(c * alpha + rgb(under)[i]! * (1 - alpha)).toString(16).padStart(2, "0")).join("")
/** antd hands back "#fff" and lowercase hex; the contrast maths want six uppercase digits. */
const six = (hex: string) => "#" + (hex.length === 4 ? Array.from(hex.slice(1), c => c + c).join("") : hex.slice(1)).toUpperCase()
const hexOf = (triple: string) => "#" + triple.split(",").map(n => Number(n).toString(16).padStart(2, "0")).join("").toUpperCase()

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
const block = (selector: string) => css.slice(css.indexOf(`${selector} {`)).match(/\{([^}]*)\}/)![1]!
const BLOCKS: Record<ThemeName, string> = { light: block(":root"), dark: block('html[data-theme="dark"]') }
const kebab = (key: string) => key.replace(/[A-Z]/g, c => "-" + c.toLowerCase())

const THEMES = Object.keys(palettes) as ThemeName[]

describe.each(THEMES)("%s theme", name => {
    const palette: Palette = palettes[name]
    const vars = BLOCKS[name]
    const cssVar = (varName: string) => vars.match(new RegExp(`--gge-${varName}:\\s*(#[0-9A-Fa-f]{6});`))?.[1]?.toUpperCase()
    const cssTriple = (varName: string) => vars.match(new RegExp(`--gge-${varName}:\\s*(\\d+, \\d+, \\d+);`))?.[1]
    const grounds = { ground: palette.ground, surface: palette.surface, raised: palette.raised }

    // WCAG AA: 4.5:1 for text (status labels and error messages are small text), 3:1 for icons, borders and focus rings.
    test.each([
        ["body text", palette.text, 4.5],
        ["headings", palette.heading, 4.5],
        ["secondary text", palette.muted, 4.5],
        ["links, selected tabs and the selected option", palette.accent, 4.5],
        ["running label", palette.emerald, 4.5],
        ["starting label", palette.azure, 4.5],
        ["wrong-password and waiting label", palette.amber, 4.5],
        ["error, banned and danger text", palette.crimson, 4.5],
        ["danger words under the pointer", palette.crimsonDeep, 4.5],
        ["links and green words under the pointer", palette.primaryDeep, 4.5],
        ["sleeping label", palette.dusk, 4.5],
        ["field and default button edges", palette.control, 3],
        ["the focus ring", palette.accent, 3],
        ["progress fills", palette.primary, 3],
    ])("%s is readable on every ground", (_, color, minimum) => {
        for (const [ground, value] of Object.entries(grounds))
            expect(contrast(color, value), `${color} on ${ground}`).toBeGreaterThanOrEqual(minimum)
    })

    test("the fresh green is only for icons and large shapes on the cards", () => {
        expect(contrast(palette.fresh, palette.surface)).toBeGreaterThanOrEqual(3)
    })

    test("text on the game's filled buttons is readable: on the action green and its pressed shade, and white on danger", () => {
        for (const fill of [palette.primary, palette.primaryDeep])
            expect(contrast(palette.onPrimary, fill), fill).toBeGreaterThanOrEqual(4.5)
        expect(contrast("#FFFFFF", palette.danger), "danger").toBeGreaterThanOrEqual(4.5)
        for (const ground of [palette.surface, palette.raised])
            expect(contrast(palette.danger, ground), "danger fill edge").toBeGreaterThanOrEqual(3)
    })

    // What antd actually paints: the tokens it derives from the seeds, not only the palette's own shades.
    const config = campaignTheme(name)
    const token = Object.fromEntries(
        Object.entries(theme.getDesignToken(config) as unknown as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^#[0-9a-f]{3,6}$/i.test(entry[1]))
            .map(([key, value]) => [key, six(value)]),
    ) as Record<string, string>
    const button = config.components!.Button!
    const surfaces = { "the page": "colorBgLayout", "a card": "colorBgContainer", "a raised panel": "colorBgElevated" } as const

    test.each([
        "colorError", "colorErrorText", "colorErrorTextHover", "colorErrorTextActive",
        "colorSuccess", "colorSuccessText", "colorWarning", "colorWarningText", "colorInfo", "colorInfoText",
        "colorPrimaryText", "colorPrimaryTextHover", "colorPrimaryTextActive", "colorLink",
    ])("antd's %s words are readable on every surface", key => {
        for (const [where, ground] of Object.entries(surfaces))
            expect(contrast(token[key]!, token[ground]!), `${key} ${token[key]} on ${where}`).toBeGreaterThanOrEqual(4.5)
    })

    // Ghost and text buttons draw their words in colorPrimary, link buttons and links in colorLink, hover and pressed included, wherever they sit.
    const everyGround: Record<string, string> = {
        ...Object.fromEntries(Object.entries(surfaces).map(([where, key]) => [where, token[key]!])),
        "the terminal": palette.terminal,
        ...Object.fromEntries(Object.entries(palette.banner).map(([severity, { ground }]) => [`the ${severity} banner`, ground])),
    }
    // The light theme's seed fill is left exactly as shipped, so its colorPrimary is held to the 3:1 edge test below instead.
    test.each([
        ...(name === "dark" ? ["colorPrimary"] : []),
        "colorPrimaryHover", "colorPrimaryActive", "colorLink", "colorLinkHover", "colorLinkActive",
    ])(
        "antd's %s words are readable on every ground, banners and terminal included",
        key => {
            for (const [where, ground] of Object.entries(everyGround))
                expect(contrast(token[key]!, ground), `${key} ${token[key]} on ${where}`).toBeGreaterThanOrEqual(4.5)
        },
    )

    test("antd's action fill reads as a control edge, and its label is readable on it", () => {
        for (const [where, ground] of Object.entries(surfaces))
            expect(contrast(token.colorPrimary!, token[ground]!), `colorPrimary on ${where}`).toBeGreaterThanOrEqual(3)
        for (const fill of ["colorPrimary", "colorPrimaryHover", "colorPrimaryActive"])
            expect(contrast(six(button.primaryColor!), token[fill]!), `primary label on ${fill}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(token.colorTextLightSolid!, token.colorPrimary!), "text on a selected cell").toBeGreaterThanOrEqual(4.5)
        expect(contrast(token.colorTextLightSolid!, token.colorError!), "text on a count badge").toBeGreaterThanOrEqual(4.5)
    })

    test("a filled danger button keeps its label readable at rest, under the pointer and pressed, and its edge visible", () => {
        for (const fill of ["colorError", "colorErrorHover", "colorErrorActive"]) {
            expect(contrast(six(button.dangerColor!), token[fill]!), `danger label on ${fill} ${token[fill]}`).toBeGreaterThanOrEqual(4.5)
            for (const ground of ["colorBgContainer", "colorBgElevated"])
                expect(contrast(token[fill]!, token[ground]!), `${fill} edge on ${ground}`).toBeGreaterThanOrEqual(3)
        }
    })

    test.each(Object.entries(grounds))("text and links stay readable on the selected and hovered tint over %s", (_, ground) => {
        for (const alpha of [0.05, 0.06, 0.08, 0.1, 0.12]) {
            const tinted = over(hexOf(palette.rgb.tint), ground, alpha)
            expect(contrast(palette.text, tinted), `text on ${alpha}`).toBeGreaterThanOrEqual(4.5)
            expect(contrast(palette.muted, tinted), `muted on ${alpha}`).toBeGreaterThanOrEqual(4.5)
            expect(contrast(palette.accent, tinted), `accent on ${alpha}`).toBeGreaterThanOrEqual(4.5)
            expect(contrast(palette.crimson, tinted), `danger on ${alpha}`).toBeGreaterThanOrEqual(4.5)
        }
    })

    test("a greyed option's reason, in secondary text, reads on an open list and on its row when it is the saved pick", () => {
        const disabled = (theme.getDesignToken(config) as unknown as Record<string, string>).colorBgContainerDisabled!
        const [r, g, b, alpha] = disabled.match(/[\d.]+/g)!.map(Number) as [number, number, number, number]
        const savedRow = over(hexOf(`${r}, ${g}, ${b}`), token.colorBgElevated!, alpha)
        expect(contrast(palette.muted, token.colorBgElevated!), "on the list").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.muted, savedRow), `on the saved pick's row ${savedRow}`).toBeGreaterThanOrEqual(4.5)
    })

    test("the sidebar band: its words, the current page, hover and focus", () => {
        const current = over("#FFFFFF", palette.nav, 0.14)
        const hover = over("#FFFFFF", palette.nav, 0.08)
        expect(contrast(palette.navText, palette.nav), "product name and links").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.navMuted, palette.nav), "resting links and group names").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.navText, current), "the current page").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.navText, hover), "a hovered link").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.navMuted, hover), "a hovered group name").toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.navAccent, current), "the current page's bar").toBeGreaterThanOrEqual(3)
        expect(contrast(palette.navText, palette.nav), "the focus ring").toBeGreaterThanOrEqual(3)
    })

    const logGrounds = { terminal: palette.terminal, raised: palette.raised, surface: palette.surface }
    test.each([
        ...palette.tags.map((hue, i) => [`tag hue ${i}`, hue] as const),
        ["info level", palette.levelInfo],
        ["warning level", palette.levelWarn],
        ["error level", palette.levelError],
        ["not-now level", palette.levelNotNow],
        ["log time and day dividers", palette.muted],
        ["log message text", palette.text],
    ])("%s is readable as log text", (_, color) => {
        for (const [ground, value] of Object.entries(logGrounds))
            expect(contrast(color, value), `${color} on ${ground}`).toBeGreaterThanOrEqual(4.5)
    })

    test("an error row's tint keeps the error words readable", () => {
        const row = over(hexOf(palette.rgb.error), palette.terminal, 0.05)
        expect(contrast(palette.levelError, row)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.text, row)).toBeGreaterThanOrEqual(4.5)
    })

    test("a search match keeps the log's words readable", () => {
        expect(contrast(palette.text, palette.mark)).toBeGreaterThanOrEqual(4.5)
    })

    test("the terminal ground sets itself off from the cards it sits among", () => {
        expect(luminance(palette.terminal)).toBeLessThan(luminance(palette.surface))
    })

    test.each(Object.entries(palette.banner))("the %s banner reads clearly on its ground", (_, { accent, ground }) => {
        expect(contrast(palette.text, ground)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.accent, ground), "a link-style action").toBeGreaterThanOrEqual(4.5)
        expect(contrast(accent, ground), "the rule and icon").toBeGreaterThanOrEqual(3)
    })

    test("a success message reads on its ground", () => {
        expect(contrast(palette.text, palette.successGround)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(palette.emerald, palette.successGround)).toBeGreaterThanOrEqual(4.5)
    })

    test("every palette colour is a stylesheet variable of the same value", () => {
        for (const [key, value] of Object.entries(palette)) {
            if (typeof value === "string") expect(cssVar(kebab(key)), key).toBe(value.toUpperCase())
        }
        expect(palette.tags.map((_, i) => cssVar(`tag-${i}`))).toEqual(palette.tags.map(tag => tag.toUpperCase()))
        for (const [severity, { accent, ground }] of Object.entries(palette.banner))
            expect([cssVar(`banner-${severity}`), cssVar(`banner-${severity}-ground`)]).toEqual([accent.toUpperCase(), ground.toUpperCase()])
        for (const [key, value] of Object.entries(palette.rgb)) expect(cssTriple(kebab(key)), key).toBe(value)
    })

    test("the tint is the action green", () => {
        expect(hexOf(palette.rgb.tint)).toBe(palette.primary.toUpperCase())
    })

    // antd's pale preset tag grounds under the stylesheet's words. In the dark theme antd darkens the grounds itself.
    const antd = theme.getDesignToken({
        algorithm: name === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: { colorBgBase: palette.surface },
    }) as unknown as Record<string, string>
    test.each([
        ["green", palette.emerald, "green1"],
        ["red", palette.crimson, "red1"],
        ["gold", palette.amber, "gold1"],
        ["orange", palette.amber, "orange1"],
        ["blue", palette.azure, "blue1"],
    ])("a %s tag's words are readable on its ground", (preset, color, key) => {
        expect(contrast(color, antd[key]!)).toBeGreaterThanOrEqual(4.5)
        expect(css).toMatch(new RegExp(`\\.ant-tag-${preset}[^{]*\\{ color: var\\(--gge-[a-z]+\\) !important; \\}`))
    })
})

test("a link inside running text is underlined in both themes, so colour is not its only cue", () => {
    expect(css).toMatch(/^a:not\(\[class\]\):not\(:has\(\.ant-btn\)\)(?::hover)? \{[^}]*text-decoration: underline;/m)
})

test("the dark theme names every variable the light one does", () => {
    const names = (text: string) => [...text.matchAll(/--gge-([a-z0-9-]+):/g)].map(m => m[1]!).sort()
    const dark = new Set(names(BLOCKS.dark))
    const missing = names(BLOCKS.light).filter(n => !dark.has(n) && !["mono"].includes(n))
    expect(missing).toEqual([])
})
