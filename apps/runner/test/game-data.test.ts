import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, expect, test } from "vitest"
import { refreshGameData } from "../src/game-data.ts"

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true }))) })

function cdn(version: string, { italian = "Ariete", languages = "4437" } = {}) {
    const asked: string[] = []
    const fetch = async (url: string | URL | Request) => {
        const at = String(url).replace("https://empire-html5.goodgamestudios.com", "")
        asked.push(at)
        const files: Record<string, string> = {
            "/default/items/ItemsVersion.properties": `CastleItemXMLVersion=${version}`,
            [`/default/items/items_v${version}.json`]: JSON.stringify({ units: [{ wodID: 1 }], packages: [] }),
            "/config/languages/version.json": JSON.stringify({ languages: { en: languages, it: languages, no: languages, uk: 152 } }),
            [`/config/languages/${languages}/en.json`]: JSON.stringify({ Ram_name: "Battering ram" }),
            [`/config/languages/${languages}/it.json`]: JSON.stringify({ Ram_name: italian }),
            [`/config/languages/${languages}/no.json`]: JSON.stringify({ Ram_name: "Rambukk" }),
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

test("a data folder that has only the English file, as before this change, gets the other languages without a game update, and says the names changed", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    await Promise.all(["it.json", "no.json", "version.json"].map(file => rm(path.join(dataDir, "lang", file))))
    expect(await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })).toEqual({ itemsChanged: true })
    expect((await readdir(path.join(dataDir, "lang"))).sort()).toEqual(["en.json", "it.json", "no.json", "version.json"])
})

test("new language files alone say the items changed, so their names reach the pickers without a restart", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const renamed = cdn("790.09", { italian: "Ariete da sfondamento", languages: "4438" })
    expect(await refreshGameData(dataDir, { ...renamed, log: quiet })).toEqual({ itemsChanged: true })
    expect(renamed.asked.some(at => at.includes("items_v"))).toBe(false)
    expect(JSON.parse(await readFile(path.join(dataDir, "lang", "it.json"), "utf8"))).toEqual({ Ram_name: "Ariete da sfondamento" })
})

test("a language list that fails holds back neither a game update nor the next check's look at the items", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const update = cdn("791.01")
    const failingLanguages = (async (url: string | URL | Request) => String(url).endsWith("/config/languages/version.json")
        ? new Response("<html>busy</html>", { status: 503 }) : update.fetch(url)) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: failingLanguages, log: quiet })).toEqual({ itemsChanged: true })
    const next = cdn("791.01")
    expect(await refreshGameData(dataDir, { ...next, log: quiet })).toEqual({ itemsChanged: false })
    expect(next.asked.some(at => at.includes("items_v"))).toBe(false)
})

test("a failing English file keeps the cached languages and still reports a game update", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const update = cdn("791.01", { languages: "4438" })
    const failingEnglish = (async (url: string | URL | Request) => String(url).endsWith("/en.json")
        ? new Response("<html>busy</html>", { status: 503 }) : update.fetch(url)) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: failingEnglish, log: quiet })).toEqual({ itemsChanged: true })
    expect(JSON.parse(await readFile(path.join(dataDir, "lang", "en.json"), "utf8"))).toEqual({ Ram_name: "Battering ram" })
})

test("an update that fails partway is fetched again, and reported, on the next check", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const broken = cdn("791.01")
    const failingServers = (async (url: string | URL | Request) => String(url).endsWith("/config/network/1.xml")
        ? Promise.reject(new Error("socket hang up")) : broken.fetch(url)) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: failingServers, log: quiet })).toEqual({ itemsChanged: false })
    expect(await refreshGameData(dataDir, { ...cdn("791.01"), log: quiet })).toEqual({ itemsChanged: true })
})

test("an unreachable CDN keeps the cached data and says nothing changed", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "gge-data-"))
    dirs.push(dataDir)
    await refreshGameData(dataDir, { ...cdn("790.09"), log: quiet })
    const down = (async () => { throw new Error("offline") }) as typeof globalThis.fetch
    expect(await refreshGameData(dataDir, { fetch: down, log: quiet })).toEqual({ itemsChanged: false })
})
