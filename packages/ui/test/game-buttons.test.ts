import { readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import { palettes, type ThemeName } from "../src/index.ts"

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
const blocks = { light: css.match(/html\.gge-game \{([^}]*)\}/)![1]!, dark: css.match(/html\.gge-game\[data-theme="dark"\] \{([^}]*)\}/)![1]! }
const tokenIn = (theme: ThemeName, name: string) => {
    const hex = blocks[theme].match(new RegExp(`--gge-btn-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1]
    if (!hex) throw new Error(`--gge-btn-${name} is not defined for ${theme}`)
    return hex.toUpperCase()
}

const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi! + 0.05) / (lo! + 0.05)
}

describe.each(["light", "dark"] as const)("%s theme", theme => {
    const palette = palettes[theme]
    const token = (name: string) => tokenIn(theme, name)

    test.each(["primary", "default", "danger"])("the %s game button's text is readable on both ends of its gradient", variant => {
        for (const end of ["top", "bottom"])
            expect(contrast(token(`${variant}-text`), token(`${variant}-${end}`)), `${variant} ${end}`).toBeGreaterThanOrEqual(4.5)
    })

    test.each(["primary", "danger"])("the %s game button's press edge is darker than its face", variant => {
        expect(luminance(token(`${variant}-edge`))).toBeLessThan(luminance(token(`${variant}-bottom`)))
    })

    test("the primary button ends on the palette's action shade, and danger on its fill", () => {
        expect(token("primary-bottom")).toBe(theme === "light" ? palette.primaryDeep : palette.primary)
        expect(token("danger-bottom")).toBe(palette.danger)
        expect(token("primary-text")).toBe(palette.onPrimary)
    })

    test("a default button stands out from the card by its edge", () => {
        expect(contrast(token("default-edge"), palette.surface)).toBeGreaterThanOrEqual(2)
        expect(contrast(palette.control, palette.surface)).toBeGreaterThanOrEqual(3)
    })

    test("the green focus ring is visible on the grounds the buttons sit on", () => {
        for (const ground of [palette.ground, palette.surface, palette.raised])
            expect(contrast(palette.accent, ground)).toBeGreaterThanOrEqual(3)
    })
})

test("no travel under reduced motion, and only the player app's page opts in", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*html\.gge-game[^}]*transform: none/)
    expect(css).not.toMatch(/^\.ant-btn/m)
})
