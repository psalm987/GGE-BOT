import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { ICON_IDS } from "@gge/contracts"
import { FRAMES, frameOf, itemArt, type ArtInput } from "../src/store/item-art.ts"
import fixture from "../../../packages/bot-core/test/fixtures/protocol/shops-20261209.json"
import shops from "../../../packages/bot-core/test/fixtures/protocol/sei-shops-20261219.json"

const require = createRequire(import.meta.url)
const { shopView } = require("../../../packages/bot-core/shopView.js") as { shopView: (shop: object, read: object) => { currency: string; items: { pid: number; price: number }[] }[] }

const packagesIn = (value: unknown): number[] =>
    Array.isArray(value) ? value.flatMap(packagesIn)
        : value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => key === "PID" && typeof inner === "number" ? [inner] : packagesIn(inner))
            : []

const input = (patch: Partial<ArtInput>): ArtInput => ({ pid: 1, price: 100, shop: "blacksmith", currency: "goldToken", ...patch })

describe("the glyph of every package the app can show today", () => {
    const captured = [...new Set(packagesIn(fixture))]
    const packages = new Map(shops.packages.map(row => [Number(row.packageID), row]))
    const listed = ([[27, "armourer"], [116, "blacksmith"]] as const).flatMap(([event, shop]) =>
        shopView({}, { entry: shops.sei.find(entry => entry.EID === event), packages, level: 70, legendLevel: 50 })
            .flatMap(tab => tab.items.map(item => ({ pid: item.pid, price: item.price, shop, currency: tab.currency }))))

    test("the captured fixture names at least one package", () => expect(captured.length).toBeGreaterThan(0))

    test("every package of the captured shop fixture has a glyph of its own", () => {
        for (const pid of captured) expect(itemArt(input({ pid })), `package ${pid}`).toMatchObject({ by: "package" })
    })

    test("every package the Armourer and the Master Blacksmith listed on 2026-12-19 has a glyph that is not the fallback", () => {
        expect(listed.length).toBeGreaterThan(0)
        for (const row of listed) expect(itemArt(input(row)).by, `package ${row.pid}`).not.toBe("fallback")
    })

    test("every glyph the table can pick is one the app draws", () => {
        const names = ["sundial", "bell", "offering", "silver", "ducat", "token", "gold", "chest", "barrel", "ladder", "flask", "gun", "vip", "ticket", "wyrm", "samurai", "diamond", "ruby", "tool", "armour", "soldier", "tower", "fountain", "ballista", "banner"]
        for (const name of names) expect(ICON_IDS, name).toContain(itemArt(input({ pid: 999_999, name: `A ${name}` })).icon)
        for (const shop of ["armourer", "blacksmith", "nomadKhan", "samurai"] as const) expect(ICON_IDS).toContain(itemArt(input({ pid: 999_999, shop })).icon)
    })
})

describe("siege tools and banners get their own glyph, not the shop's", () => {
    test("Ballista and a banner on the gold tab", () => {
        expect(itemArt(input({ pid: 999_998, name: "Ballista" }))).toMatchObject({ icon: "ballista", by: "name" })
        expect(itemArt(input({ pid: 999_997, name: "Banner of the demon slayers" }))).toMatchObject({ icon: "flying-flag", by: "name" })
    })
})

describe("the rules run in order", () => {
    test("an exact package beats the words in its name", () => {
        expect(itemArt(input({ pid: 3021, name: "Barrel of Ladders" })).by).toBe("package")
    })
    test("a word in the name beats the shop's kind", () => {
        expect(itemArt(input({ pid: 5, name: "Golden Sundial" }))).toMatchObject({ icon: "sundial", by: "name" })
    })
    test("a word counts as a whole word, so Isabella is no bell", () => {
        expect(itemArt(input({ pid: 5, name: "Isabella" })).icon).toBe("locked-chest")
    })
    test("a package with no name takes its shop's kind, and a shop of no kind takes the fallback", () => {
        expect(itemArt(input({ pid: 5, shop: "armourer", currency: "coins" }))).toMatchObject({ icon: "hammer-nails", by: "kind" })
        expect(itemArt(input({ pid: 5, shop: "kingsMarket", currency: "rubies" }))).toMatchObject({ icon: "shopping-cart", by: "fallback" })
    })
})

describe("the frame follows the price and the kind", () => {
    test("a dearer package earns a higher frame, in every currency", () => {
        const order = [500, 5_000, 50_000, 500_000].map(price => FRAMES.indexOf(frameOf(price, "coins", undefined)))
        expect(order).toEqual([0, 1, 2, 3])
        expect(frameOf(10, "rubies", undefined)).toBe("common")
        expect(frameOf(1_000, "rubies", undefined)).toBe("epic")
    })
    test("a package that holds a surprise is one frame higher, up to legendary", () => {
        expect(frameOf(500, "coins", "lootBox")).toBe("rare")
        expect(frameOf(500_000, "coins", "lootBox")).toBe("legendary")
        expect(frameOf(500, "coins", "tool")).toBe("common")
    })
})

describe("the Store's art comes from the app itself", () => {
    const folder = join(import.meta.dirname, "../src/store")
    const sources = readdirSync(folder).filter(file => /\.(tsx?|css)$/.test(file)).map(file => [file, readFileSync(join(folder, file), "utf8")] as const)

    test("no file of the Store names an address or a Goodgame host", () => {
        expect(sources.length).toBeGreaterThan(5)
        for (const [file, text] of sources) {
            expect(text, file).not.toMatch(/https?:\/\//)
            expect(text, file).not.toMatch(/goodgame|goodgamestudios|empire-html5|empirefourkingdoms|ggs-static/i)
            expect(text, file).not.toMatch(/url\(/)
        }
    })
})
