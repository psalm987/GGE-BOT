import { afterAll, afterEach, beforeAll, expect, test } from "vitest"
import { gameAccounts, problemHours } from "@gge/db"
import { problemsOverview } from "../src/services/problems.ts"
import { startApi, type Api } from "./harness.ts"

const HOUR = 3600_000
/** Half past an hour, so the part-hour is known. */
const now = new Date("2026-12-25T12:30:00Z")
let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
let player: Awaited<ReturnType<Api["player"]>>
let one: string, two: string, elsewhere: string

const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string }) => e.code)

beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
    player = await api.player("refused")
    const user = (await admin.api.users.list({ search: "refused" })).items[0]!
    const rows = await api.db.insert(gameAccounts).values([["one", 26], ["two", 26], ["elsewhere", 27]].map(([name, serverId]) =>
        ({ ownerId: user.id, name: name as string, serverId: serverId as number, passwordSealed: Buffer.from("x") }))).returning()
    ;[one, two, elsewhere] = rows.map(row => row.id) as [string, string, string]
})
afterEach(() => api.db.delete(problemHours))
afterAll(() => api.close())

/** `count` refusals `hoursAgo` whole hours before the hour `base` is in. */
const refusals = (accountId: string, hoursAgo: number, count: number, more: Partial<{ plugin: string; command: string; error: string }> = {}, base = now) =>
    ({ accountId, hour: new Date(Math.floor(base.getTime() / HOUR) * HOUR - hoursAgo * HOUR), plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", count, ...more })
const old = () => refusals(one, 14 * 24, 1, { plugin: "old" })

test("a range is the current part-hour and the whole hours before it, beside the same number of hours before that", async () => {
    await api.db.insert(problemHours).values([old(), refusals(one, 0, 3), refusals(one, 1, 4), refusals(two, 1, 5), refusals(one, 2, 7), refusals(one, 3, 100)])

    const result = await problemsOverview(api.db, { range: "1h" }, now)

    expect(result).toMatchObject({ hours: 1.5, previousHours: 1, total: 1, plugins: ["attackKhan"] })
    expect(result.groups).toEqual([{ plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", accounts: 2, count: 12, previous: 7, lastHour: new Date("2026-12-25T12:00:00Z") }])
})

test("groups are sorted by accounts, then refusals, and one seen only before the range is left out", async () => {
    await api.db.insert(problemHours).values([
        refusals(one, 1, 500, { error: "COOLING_DOWN" }), refusals(one, 1, 1), refusals(two, 1, 1), refusals(one, 1, 9, { command: "abi" }), refusals(one, 30, 50, { error: "GONE" }),
    ])

    const { groups } = await problemsOverview(api.db, { range: "24h" }, now)

    expect(groups.map(g => [g.command, g.error, g.accounts, g.count])).toEqual([["cra", "LORD_IS_USED", 2, 2], ["cra", "COOLING_DOWN", 1, 500], ["abi", "LORD_IS_USED", 1, 9]])
})

test("when counting began inside the range, its hours are counted from then and there is nothing to compare with", async () => {
    await api.db.insert(problemHours).values([refusals(one, 2, 5)])
    expect(await problemsOverview(api.db, { range: "7d" }, now)).toMatchObject({ since: new Date("2026-12-25T10:00:00Z"), hours: 2.5, previousHours: null })
    await api.db.delete(problemHours)
    expect(await problemsOverview(api.db, { range: "1h" }, now)).toEqual({ since: null, hours: 1.5, previousHours: null, groups: [], total: 0, plugins: [] })
})

test("the server and plugin filters narrow the groups, and the plugin list ignores the plugin filter", async () => {
    const at = new Date()
    await api.db.insert(problemHours).values([refusals(one, 0, 1, {}, at), refusals(elsewhere, 0, 2, { plugin: "feast" }, at), refusals(two, 0, 3, { plugin: "feast" }, at)])

    const on26 = await admin.api.problems.list({ range: "1h", serverId: 26, plugin: "feast" })
    expect(on26.groups.map(g => [g.plugin, g.count])).toEqual([["feast", 3]])
    expect(on26.plugins).toEqual(["attackKhan", "feast"])
    expect((await admin.api.problems.list({ range: "1h", serverId: 27 })).plugins).toEqual(["feast"])
})

test("a group's accounts come with their owner and server, most refusals first", async () => {
    const at = new Date()
    await api.db.insert(problemHours).values([refusals(one, 0, 1, {}, at), refusals(one, 1, 1, {}, at), refusals(elsewhere, 0, 9, {}, at), refusals(two, 0, 5, { error: "OTHER" }, at)])

    const kind = { range: "24h", plugin: "attackKhan", command: "cra", error: "LORD_IS_USED" } as const
    const accounts = await admin.api.problems.accounts(kind)

    expect(accounts.map(a => [a.name, a.owner, a.serverLabel, a.count])).toEqual([["elsewhere", "refused", "Germany 1", 9], ["one", "refused", "India 1", 2]])
    expect((await admin.api.problems.accounts({ ...kind, serverId: 26 })).map(a => a.name)).toEqual(["one"])
})

test("the servers come by name, and a player can't read any of it", async () => {
    expect(await admin.api.servers.list()).toEqual([{ id: 27, label: "Germany 1" }, { id: 26, label: "India 1" }])
    const asAdminApp = api.admin()
    for (const [k, v] of player.jar) asAdminApp.jar.set(k, v)
    expect(await codeOf(asAdminApp.api.problems.list({ range: "1h" }))).toBe("UNAUTHORIZED")
    expect(await codeOf(asAdminApp.api.problems.accounts({ range: "1h", plugin: "a", command: "b", error: "c" }))).toBe("UNAUTHORIZED")
    expect(await codeOf(asAdminApp.api.servers.list())).toBe("UNAUTHORIZED")
})
