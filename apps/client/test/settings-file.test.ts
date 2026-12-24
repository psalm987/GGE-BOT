import { describe, expect, it } from "vitest"
import type { AccountCastle, PluginCatalogEntry, PluginSettings } from "@gge/contracts"
import { readSettingsFile, writeSettingsFile } from "../src/settings-file.ts"

const castle = (id: number, type: number, kingdom = 0): AccountCastle => ({ kingdom, id, name: `C${id}`, x: 1, y: 1, type })
const entry = (key: string, options: unknown[], rest = {}) => ({ key, force: false, hidden: false, category: null, checks: [], options, ...rest }) as unknown as PluginCatalogEntry
const catalog = [
    entry("supply", [{ type: "Rows", key: "sources", columns: [{ key: "castle", type: "castle" }], default: [] }, { type: "Number", key: "cap", min: 0, max: 9 }]),
    entry("alerts", [{ type: "Channel", key: "channel" }, { type: "Checkbox", key: "loud" }]),
    entry("secret", [], { hidden: true }),
]
const mine: PluginSettings = {
    supply: { enabled: true, options: { sources: [{ castle: { kingdom: 0, id: 11 } }, { castle: { kingdom: 0, id: 12 } }], cap: 3 } },
    alerts: { enabled: false, options: { channel: "111", loud: true } },
}
const myCastles = [castle(11, 1), castle(12, 4)]
const text = writeSettingsFile(mine, catalog, myCastles)

describe("a settings file", () => {
    it("loads back into the same account unchanged in effect", () => {
        const read = readSettingsFile(text, catalog, mine, myCastles)!
        expect(read.plugins.supply!.options).toEqual({ sources: [{ castle: { kingdom: 0, id: -1 } }, { castle: { kingdom: 0, id: 12 } }], cap: 3 })
        expect(read.plugins.alerts).toEqual(mine.alerts)
        expect(read).toMatchObject({ on: ["supply"], skippedRows: 0 })
    })

    it("fits another account: its main castle takes the main castle's rows, and rows of castles it lacks are left out", () => {
        const read = readSettingsFile(text, catalog, {}, [castle(77, 1)])!
        expect(read.plugins.supply!.options.sources).toEqual([{ castle: { kingdom: 0, id: -1 } }])
        expect(read.skippedRows).toBe(1)
    })

    it("never carries a Discord channel, and leaves the account's own in place", () => {
        expect(text).not.toContain("111")
        const theirs: PluginSettings = { alerts: { enabled: true, options: { channel: "222" } }, other: { enabled: true, options: {} } }
        const read = readSettingsFile(text, catalog, theirs, [])!
        expect(read.plugins.alerts).toEqual({ enabled: false, options: { loud: true, channel: "222" } })
        expect(read.plugins.other).toEqual(theirs.other)
    })

    it("neither carries nor takes the consent to gge-tracker.com", () => {
        const withConsent = [...catalog, entry("ggeTracker", [{ type: "Checkbox", key: "use" }])]
        const consent: PluginSettings = { ggeTracker: { enabled: true, options: { use: true } } }
        expect(writeSettingsFile(consent, withConsent, [])).not.toContain("ggeTracker")
        const file = JSON.stringify({ format: "gge-command-settings", version: 1, plugins: consent })
        expect(readSettingsFile(file, withConsent, {}, [])).toMatchObject({ plugins: {}, modules: [] })
    })

    it("leaves out modules and options this version doesn't know", () => {
        const file = JSON.stringify({ format: "gge-command-settings", version: 1, plugins: { gone: { enabled: true, options: {} }, secret: { enabled: true, options: {} }, supply: { enabled: true, options: { old: 1, cap: 2 } } } })
        const read = readSettingsFile(file, catalog, {}, [])!
        expect(read.modules).toEqual(["supply"])
        expect(read.plugins).toEqual({ supply: { enabled: true, options: { cap: 2 } } })
    })

    it.each(["", "{}", "[1]", "{\"format\":\"other\",\"version\":1,\"plugins\":{}}"])("%j is not one", bad => {
        expect(readSettingsFile(bad, catalog, {}, [])).toBeNull()
    })
})
