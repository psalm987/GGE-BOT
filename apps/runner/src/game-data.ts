import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { XMLParser } from "fast-xml-parser"
import { LocaleCode } from "@gge/contracts"
import type { ServerNames } from "./gge-tracker.ts"

const BASE = "https://empire-html5.goodgamestudios.com"
const exists = (p: string) => access(p).then(() => true, () => false)

/** The game calls Norwegian "no", and has no Irish or Maltese file. */
export const gameLanguageOf = (locale: LocaleCode) => locale === "nb" ? "no" : locale

const isJson = (text: string) => {
    try {
        JSON.parse(text)
        return true
    } catch {
        return false
    }
}

/** A bot that starts while the runner refreshes reads the old file or the new one, never half of one. */
async function writeWhole(file: string, text: string) {
    await writeFile(`${file}.tmp`, text)
    await rename(`${file}.tmp`, file)
}

/**
 * Whether the language files changed. The CDN's version list names some language files it no longer serves. A list
 * or an English file that fails keeps the cached files, for the next check to fetch again.
 */
async function refreshLanguages(langDir: string, fetch: typeof globalThis.fetch, log: Pick<Console, "warn">) {
    const english = path.join(langDir, "en.json")
    try {
        const listed = await (await fetch(`${BASE}/config/languages/version.json`)).text()
        const listFile = path.join(langDir, "version.json")
        if (listed === await readFile(listFile, "utf8").catch(() => undefined) && await exists(english))
            return false
        const { languages } = JSON.parse(listed) as { languages: Record<string, unknown> }
        for (const language of new Set(LocaleCode.options.map(gameLanguageOf))) {
            if (languages[language] === undefined)
                continue
            const response = await fetch(`${BASE}/config/languages/${languages[language]}/${language}.json`)
            const text = await response.text()
            if (response.ok && isJson(text))
                await writeWhole(path.join(langDir, `${language}.json`), text)
            else if (language === "en")
                throw new Error(`the game's English language file answered ${response.status}`)
            else
                log.warn("Game language file not served", language, response.status)
        }
        await writeWhole(listFile, listed)
        return true
    } catch (error) {
        if (!await exists(english))
            throw error
        log.warn("Game language files unreachable; using cached ones", error)
        return false
    }
}

/**
 * Brings the game's files up to date. `itemsChanged` says the published items are out of date: the game's items, or
 * their names in some language, changed. The items and the languages are fetched apart, so one failing holds back
 * neither the other nor the next check.
 */
export async function refreshGameData(dataDir: string, { fetch = globalThis.fetch, log = console as Pick<Console, "warn"> } = {}): Promise<{ itemsChanged: boolean }> {
    const langDir = path.join(dataDir, "lang")
    await mkdir(langDir, { recursive: true })
    const itemsChanged = await refreshItems(dataDir, fetch, log)
    const namesChanged = await refreshLanguages(langDir, fetch, log)
    return { itemsChanged: itemsChanged || namesChanged }
}

async function refreshItems(dataDir: string, fetch: typeof globalThis.fetch, log: Pick<Console, "warn">) {
    const itemsDir = path.join(dataDir, "items")
    const serversFile = path.join(dataDir, "1.xml")
    try {
        await mkdir(itemsDir, { recursive: true })
        const version = await (await fetch(`${BASE}/default/items/ItemsVersion.properties`)).text()
        const versionFile = path.join(dataDir, "ItemsVersion.properties")
        const cached = await readFile(versionFile, "utf8").catch(() => undefined)
        const changed = version !== cached || !await exists(path.join(itemsDir, "units.json"))
        if (changed) {
            const number = version.match(/(?!.*=).*/)?.[0]
            const items = await (await fetch(`${BASE}/default/items/items_v${number}.json`)).json() as Record<string, unknown>
            for (const [key, value] of Object.entries(items))
                if (/^[A-Za-z_]+$/.test(key))
                    await writeWhole(path.join(itemsDir, `${key}.json`), JSON.stringify(value))
        }
        if (changed || !await exists(serversFile))
            await writeWhole(serversFile, await (await fetch(`${BASE}/config/network/1.xml`)).text())
        // Written last, so a refresh that fails partway runs again on the next check.
        if (changed)
            await writeFile(versionFile, version)
        return changed
    } catch (error) {
        if (!await exists(serversFile) || !await exists(path.join(itemsDir, "units.json")))
            throw error
        log.warn("Game CDN unreachable; using cached game data", error)
        return false
    }
}

const CLIENT_BUILD_TIMEOUT_MS = 15_000

/**
 * The build number the live HTML5 client sends in `login` and `vck`, read from
 * its CacheBreaker bundle. The server drops the socket after `vck` when the
 * build is out of date, so this has to follow the game's releases. The client
 * pads minor and patch to three digits: "1.173.9" is 1173009. Undefined when
 * the page or the bundle can't be read.
 */
export async function fetchClientBuild({ fetch = globalThis.fetch } = {}) {
    const signal = AbortSignal.timeout(CLIENT_BUILD_TIMEOUT_MS)
    try {
        const page = await (await fetch(`${BASE}/default/index.html`, { signal })).text()
        const bundle = page.match(/CacheBreaker\.bundle\.\w+\.js/)?.[0]
        if (!bundle)
            return undefined
        const source = await (await fetch(`${BASE}/default/${bundle}`, { signal })).text()
        const [, major, minor, patch] = source.match(/name:"TranspilationEmpire",version:"(\d+)\.(\d+)\.(\d+)/) ?? []
        if (!major || !minor || !patch)
            return undefined
        return Number(major + minor.padStart(3, "0") + patch.padStart(3, "0"))
    } catch {
        return undefined
    }
}

/**
 * `zoneId` names the server in the game's maintenance file (./gameMaintenance.ts). `names` are 1.xml's own names for it,
 * from which gge-tracker.com's name is found (./gge-tracker.ts).
 */
export type ServerRow = { id: number; label: string; wsHost: string; zone: string; zoneId?: string; names?: ServerNames }

/** Servers players can pick, labelled the way the game names them ("Germany 1"). */
export async function readServers(dataDir: string, locale = "en"): Promise<ServerRow[]> {
    const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" })
        .parse(await readFile(path.join(dataDir, "1.xml"), "utf8"))
    const lang = JSON.parse(await readFile(path.join(dataDir, "lang", `${locale}.json`), "utf8").catch(() => "{}")) as Record<string, string>
    const instances = [xml?.network?.instances?.instance ?? []].flat() as Record<string, string | number>[]
    const servers: ServerRow[] = instances
        .filter(i => i.instanceLocaId)
        .map(i => ({
            id: Number(i.value),
            label: `${lang[String(i.instanceLocaId)] ?? i.instanceLocaId} ${i.instanceName}`,
            wsHost: String(i.server),
            zone: String(i.zone),
            ...(i.zoneId !== undefined && { zoneId: String(i.zoneId) }),
            names: { locaId: String(i.instanceLocaId), instanceName: String(i.instanceName ?? "") },
        }))
    // Not in 1.xml; the legacy panel always offered it.
    servers.push({ id: 103, label: "SP 3", wsHost: "ep-live-mz-nw2-game.goodgamestudios.com", zone: "EmpireExSP_3" })
    return servers
}
