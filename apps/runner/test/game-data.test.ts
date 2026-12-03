import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, expect, test } from "vitest"
import { refreshGameData } from "../src/game-data.ts"

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true }))) })

function cdn(version: string) {
    const asked: string[] = []
    const fetch = async (url: string | URL | Request) => {
        const at = String(url).replace("https://empire-html5.goodgamestudios.com", "")
        asked.push(at)
        const files: Record<string, string> = {
            "/default/items/ItemsVersion.properties": `CastleItemXMLVersion=${version}`,
            [`/default/items/items_v${version}.json`]: JSON.stringify({ units: [{ wodID: 1 }], packages: [] }),
            "/config/languages/version.json": JSON.stringify({ languages: { en: "4437", it: "4437", no: "4437", uk: 152 } }),
            "/config/languages/4437/en.json": JSON.stringify({ Ram_name: "Battering ram" }),
            "/config/languages/4437/it.json": JSON.stringify({ Ram_name: "Ariete" }),
            "/config/languages/4437/no.json": JSON.stringify({ Ram_name: "Rambukk" }),
            "/config/network/1.xml": "<network/>",
        }
        return at in files ? new Response(files[at]) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 403 })
    }
    return { fetch: fetch as typeof globalThis.fetch, asked }
}

const quiet = { warn() {} }

test("downloads the items and the language file of every app locale the game has, and says the data changed", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    expect(await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })).toEqual({ itemsChanged: true })
    expect((await readdir(path.join(dataDir, "lang"))).sort()).toEqual(["en.json", "it.json", "no.json", "version.json"])
    expect(JSON.parse(await readFile(path.join(dataDir, "lang", "it.json"), "utf8"))).toEqual({ Ram_name: "Ariete" })
    expect(JSON.parse(await readFile(path.join(dataDir, "items", "units.json"), "utf8"))).toEqual([{ wodID: 1 }])
})

test("a second look at the same versions downloads nothing more and says nothing changed; a new version does", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const same = cdn("790.09")
    expect(await refreshGameData(dataDir, { ...same, log: quiet })).toEqual({ itemsChanged: false })
    expect(same.asked).toEqual(["/default/items/ItemsVersion.properties", "/config/languages/version.json"])
    expect(await refreshGameData(dataDir, { ...cdn("791.01"), log: quiet })).toEqual({ itemsChanged: true })
})

test("a data folder that has only the English file, as before this change, gets the other languages without a game update", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    await Promise.all(["it.json", "no.json", "version.json"].map(file => rm(path.join(dataDir, "lang", file))))
    expect(await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })).toEqual({ itemsChanged: false })
    expect((await readdir(path.join(dataDir, "lang"))).sort()).toEqual(["en.json", "it.json", "no.json", "version.json"])
})

test("an update that fails partway is fetched again, and reported, on the next check", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const broken = cdn("791.01")
    const failingLanguages = (async (url: string | URL | Request) => String(url).endsWith("/config/languages/version.json")
        ? new Response("<html>busy</html>", { status: 503 }) : broken.fetch(url)) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: failingLanguages, log: quiet })).toEqual({ itemsChanged: false })
    expect(await refreshGameData(dataDir, { ...cdn("791.01"), log: quiet })).toEqual({ itemsChanged: true })
})

test("an unreachable CDN keeps the cached data and says nothing changed", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const down = (async () => { throw new Error("offline") }) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: down, log: quiet })).toEqual({ itemsChanged: false })
})
