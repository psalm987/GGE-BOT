import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, expect, test } from "vitest"
import { readShopData } from "../src/shop-data.ts"

const dirs: string[] = []
afterAll(() => Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))))

async function dataDir(items: Record<string, unknown>) {
    const dir = await mkdtemp(path.join(tmpdir(), "gge-shop-data-"))
    dirs.push(dir)
    await mkdir(path.join(dir, "items"))
    for (const [name, rows] of Object.entries(items))
        await writeFile(path.join(dir, "items", `${name}.json`), JSON.stringify(rows))
    return dir
}

test("the game's packages and events are found by id, and each currency's cap by its key", async () => {
    const data = await readShopData(await dataDir({
        packages: [{ packageID: "3021", costGoldToken: "1" }],
        events: [{ eventID: "116", packageIDs: "3021" }],
        currencies: [{ currencyID: "7", Name: "ImperialDucat" }],
        currencyCaps: [{ currencyID: "7", softCap: "2000" }],
    }))
    expect(data.packages.get(3021)).toEqual({ packageID: "3021", costGoldToken: "1" })
    expect(data.eventRows.get(116)).toEqual({ eventID: "116", packageIDs: "3021" })
    expect(data.caps).toEqual(new Map([["imperialDucat", 2000]]))
})

test("a missing file reads as no rows", async () => {
    const data = await readShopData(await dataDir({}))
    expect([data.packages.size, data.eventRows.size, data.caps.size]).toEqual([0, 0, 0])
})
