import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { describe, expect, test } from "vitest"
import { groundArt, marchArt, placeArt, placeKind } from "../src/map-art.ts"

const { AreaType } = createRequire(import.meta.url)("../../../packages/bot-core/areaTypes.js") as { AreaType: Record<string, number> }
const served = (path: string) => existsSync(new URL(`../public${path}`, import.meta.url))
const KINGDOMS = [0, 1, 2, 3, 4, 10]
/** Towers and fortresses stand only in these kingdoms. */
const ONLY_IN: Record<number, number[]> = { 2: [0, 1, 2, 3], 11: [1, 2, 3] }

describe("the map's pictures", () => {
    test.each(Object.entries(AreaType))("%s has a name, and its picture is a file the app serves", (_, type) => {
        for (const kingdom of ONLY_IN[type] ?? KINGDOMS) {
            expect(client).toHaveProperty([`liveMap.place.${placeKind(type, kingdom)?.name}`])
            const art = placeArt(type, kingdom)
            if (art) expect(served(art), art).toBe(true)
        }
    })

    test("the ground and every marching figure are files the app serves", () => {
        const figures = [marchArt("spy", "spy"), marchArt("transfer", "market"), marchArt("incoming", "attack"), marchArt("attack", "attack")]
        for (const art of [...KINGDOMS.map(groundArt), ...figures]) expect(served(art), art).toBe(true)
    })
})
