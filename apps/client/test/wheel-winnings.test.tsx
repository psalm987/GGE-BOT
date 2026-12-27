import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { expect, test } from "vitest"
import type { WheelWin, WheelWinnings } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { WinningsView } from "../src/components/WinningsView.tsx"
import { artIndex } from "../src/store/store-art.ts"
import { prizeGroups } from "../src/wheel-winnings-model.ts"

const folder = join(import.meta.dirname, "..", "public", "store-art")
const map = JSON.parse(readFileSync(join(folder, "_map.json"), "utf8")) as { prizes: Record<string, string> }
const art = artIndex(map, "/")
const i18n = createServerI18n({ en: { client } })
const text = (winnings: WheelWinnings) => renderToStaticMarkup(<I18nextProvider i18n={i18n}><WinningsView winnings={winnings} art={art} base="/" /></I18nextProvider>)
    .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ")

const win = (prize: string, kind: WheelWin["kind"], name: string, wins: number, amount: number): WheelWin => ({ prize, kind, name, wins, amount })

test("every prize picture the map names is a file in the app's own folder", () => {
    expect(Object.keys(map.prizes).length).toBeGreaterThan(200)
    for (const [prize, file] of Object.entries(map.prizes))
        expect(existsSync(join(folder, `${file}.webp`)), prize).toBe(true)
})

test("a prize is drawn with the game's picture: rubies, a relic by type and tier, a box on its rarity, a troop by its item icon", () => {
    const pictures = prizeGroups([
        win("amount:C2", "currency", "Rubies", 1, 1), win("relic:102-7", "relic", "Relic", 1, 1), win("box:24", "box", "Box", 1, 1), win("unit:216", "unit", "Horror", 1, 1), win("other:ZZ", "other", "ZZ", 1, 1),
    ], art.prizeArt, "/").map(group => [group.kind, group.tiles[0]!.picture])
    expect(pictures).toEqual([
        ["relic", "/store-art/Relic_Equipment_1_2_7.webp"],
        ["box", "/store-art/Collectable_BG_rarity_4__Collectable_SalesBox2022.webp"],
        ["currency", "/store-art/Icon_C2_Big.webp"],
        ["unit", "/item-icons/216.webp"],
        ["other", undefined],
    ])
})

test("the wheels' own tickets have a picture, though no reward set lists them", () => {
    expect(art.prizeArt("currency:SLWT")).toBe("/store-art/Collectable_Currency_SaleDaysLuckyWheelTicket.webp")
    expect(art.prizeArt("currency:LWT")).toBe("/store-art/Collectable_Currency_LuckyWheelTicket.webp")
})

test("ids that share a name and picture are one tile, and others stay apart, the most won first", () => {
    const [group] = prizeGroups([
        win("building:3143", "building", "Wrath of the nomads", 1, 1), win("building:3144", "building", "Wrath of the nomads", 2, 2), win("building:1", "building", "Fountain", 5, 5),
    ], art.prizeArt, "/")
    expect(group!.tiles.map(({ name, wins, amount }) => [name, wins, amount])).toEqual([["Fountain", 5, 5], ["Wrath of the nomads", 3, 3]])
})

test("the view gives the figures, the first day in UTC and each prize with its total", () => {
    const view = text({ since: "2026-12-27", wheels: ["affluence"], prizes: [win("amount:C2", "currency", "Rubies", 3, 1_250_000)], wins: 3, tickets: 4 })
    expect(view).toContain("Prizes won 3")
    expect(view).toContain("Tickets used 4")
    expect(view).toContain("Dec 27, 2026")
    expect(view).toContain("×1,250,000 Rubies Wins: 3")
})

test("an account that never won says so, and so does a period without a win", () => {
    const nothing = { wheels: [], prizes: [], wins: 0, tickets: 0 }
    expect(text({ ...nothing, since: null })).toContain(client["wheelWins.none"])
    expect(text({ ...nothing, since: "2026-12-27" })).toContain(client["wheelWins.noneInPeriod"])
})
