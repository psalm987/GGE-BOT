import { expect, test } from "vitest"
import { NO_FILTERS } from "@gge/ui/log-filter"
import { logsLinkFor, readLogParams, writeLogParams } from "../src/log-params.ts"

test("an empty URL is no filter, and no filter is an empty URL", () => {
    expect(readLogParams(new URLSearchParams())).toEqual(NO_FILTERS)
    expect(writeLogParams(NO_FILTERS).toString()).toBe("")
})

const A1 = "0b2e31bf-be05-4055-a3fb-1fef01e1ff72"
const A2 = "2895f76b-ab1f-4633-8f30-921497e62d37"

test("repeated accounts and tags, a level and text survive a round trip", () => {
    const filters = { q: "Nomad camp", levels: [2 as const], plugins: ["feast", "ggeBot"], accountIds: [A1, A2], range: null }
    const url = writeLogParams(filters).toString()
    expect(url).toBe(`account=${A1}&account=${A2}&level=2&tag=feast&tag=ggeBot&q=Nomad+camp`)
    expect(readLogParams(new URLSearchParams(url))).toEqual(filters)
})

test("the bell's deep link reads as one account's errors", () => {
    expect(readLogParams(new URLSearchParams(`account=${A1}&level=2`))).toEqual({ ...NO_FILTERS, accountIds: [A1], levels: [2] })
})

test("level 3, the game said not now, is read and written like the others", () => {
    expect(readLogParams(new URLSearchParams(`account=${A1}&level=3`))).toEqual({ ...NO_FILTERS, accountIds: [A1], levels: [3] })
    expect(writeLogParams({ ...NO_FILTERS, levels: [3] }).toString()).toBe("level=3")
})

test("the bell links a stopped bot to its errors, and an Auto Station notice to that plugin's lines, in the account's logs", () => {
    const at = (link: string) => readLogParams(new URLSearchParams(link.split("?")[1]))
    expect(logsLinkFor({ kind: "crash_loop", accountId: A1 })).toBe(`/a/${A1}/logs?level=2`)
    expect(logsLinkFor({ kind: "incoming_attack", accountId: A1 })).toMatch(`/a/${A1}/logs?`)
    expect(at(logsLinkFor({ kind: "incoming_attack", accountId: A1 }))).toEqual({ ...NO_FILTERS, plugins: ["autoStation"] })
    expect(at(logsLinkFor({ kind: "station_result", accountId: A1 }))).toEqual({ ...NO_FILTERS, plugins: ["autoStation"] })
    expect(at(logsLinkFor({ kind: "troops_short", accountId: A1 }))).toEqual({ ...NO_FILTERS, levels: [1] })
})

test("a notification about no account links to the logs of the last account", () => {
    expect(logsLinkFor({ kind: "crash_loop", accountId: null })).toBe("/logs?level=2")
})

test("a level that isn't 0, 1, 2 or 3 is ignored, and level 0 is not assumed when absent", () => {
    for (const level of ["4", "-1", "warn", "", " ", "1.5"])
        expect(readLogParams(new URLSearchParams({ level })).levels).toEqual([])
    expect(readLogParams(new URLSearchParams("level=0")).levels).toEqual([0])
})

test("duplicate and empty values are dropped, and lists are cut to what the feed accepts", () => {
    const params = new URLSearchParams(`tag=feast&tag=&tag=feast&account=${A1}&account=${A1}`)
    expect(readLogParams(params)).toMatchObject({ plugins: ["feast"], accountIds: [A1] })
    const many = new URLSearchParams(Array.from({ length: 60 }, (_, i) => ["account", `${String(i).padStart(8, "0")}-be05-4055-a3fb-1fef01e1ff72`]))
    expect(readLogParams(many).accountIds).toHaveLength(50)
})

test("an account that isn't an id is ignored, so a mistyped link still shows the log", () => {
    expect(readLogParams(new URLSearchParams(`account=foo&account=${A1}`)).accountIds).toEqual([A1])
})

test("blank text is left out of the URL", () => {
    expect(writeLogParams({ ...NO_FILTERS, q: "   " }).toString()).toBe("")
})

test("a preset range and a custom range each survive a round trip", () => {
    const preset = { ...NO_FILTERS, levels: [1 as const], range: { preset: "6h" as const } }
    expect(writeLogParams(preset).toString()).toBe("level=1&range=6h")
    expect(readLogParams(new URLSearchParams("level=1&range=6h"))).toEqual(preset)

    const custom = { ...NO_FILTERS, range: { from: new Date("2026-11-17T08:00:00.000Z"), to: new Date("2026-11-17T09:30:00.000Z") } }
    expect(writeLogParams(custom).toString()).toBe("from=2026-11-17T08%3A00%3A00.000Z&to=2026-11-17T09%3A30%3A00.000Z")
    expect(readLogParams(new URLSearchParams(writeLogParams(custom)))).toEqual(custom)
})

test("a range that is not a known preset, or a pair of times that is not valid and in order, is ignored; a preset wins over a pair", () => {
    for (const bad of ["range=2h", "range=", "from=2026-11-17T08:00:00Z", "to=2026-11-17T08:00:00Z", "from=yesterday&to=today",
        "from=2026-11-17T09:00:00Z&to=2026-11-17T08:00:00Z"])
        expect(readLogParams(new URLSearchParams(bad)).range).toBeNull()
    expect(readLogParams(new URLSearchParams("range=1h&from=2026-11-17T08:00:00Z&to=2026-11-17T09:00:00Z")).range).toEqual({ preset: "1h" })
})
