import { afterAll, beforeAll, expect, test } from "vitest"
import { wheelPrizes } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())

const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string }) => e.code)
const DAY = 24 * 60 * 60_000

test("winnings add up per prize over the period and wheel asked for, only for the account's owner", async () => {
    const owner = await api.player()
    const other = await api.player()
    const { id } = await owner.api.accounts.create({ name: "wheel-bot", serverId: 26, password: "pw", externalEvent: false, plugins: {} })
    expect(await owner.api.accounts.wheelWinnings({ id, period: "all" })).toEqual({ since: null, wheels: [], prizes: [], wins: 0, tickets: 0 })

    const now = Date.now()
    const won = (daysAgo: number, prize: string, wins: number, amount: number, extra: { wheel?: "classic" | "affluence"; name?: string; tickets?: number } = {}) => {
        const lastAt = new Date(now - daysAgo * DAY)
        return { accountId: id, wheel: "affluence" as const, day: lastAt.toISOString().slice(0, 10), prize, kind: "currency" as const, name: prize, wins, amount, tickets: wins, lastAt, ...extra }
    }
    await api.db.insert(wheelPrizes).values([
        won(0, "a", 1, 5, { name: "New name" }), won(6, "a", 2, 10, { name: "Old name" }), won(7, "b", 4, 3_000_000_000),
        won(29, "c", 1, 1), won(40, "a", 1, 1), won(0, "a", 1, 100, { wheel: "classic", name: "New name", tickets: 30 }),
    ])
    const of = async (input: { period: "today" | "week" | "month" | "all"; wheel?: "classic" | "affluence" }) => {
        const { prizes, wins, tickets } = await owner.api.accounts.wheelWinnings({ id, ...input })
        return { prizes: prizes.map(p => [p.prize, p.wins, p.amount]), wins, tickets }
    }
    expect(await of({ period: "today", wheel: "affluence" })).toEqual({ prizes: [["a", 1, 5]], wins: 1, tickets: 1 })
    expect(await of({ period: "week", wheel: "affluence" })).toEqual({ prizes: [["a", 3, 15]], wins: 3, tickets: 3 })
    expect(await of({ period: "month" })).toEqual({ prizes: [["a", 4, 115], ["b", 4, 3_000_000_000], ["c", 1, 1]], wins: 9, tickets: 38 })
    const all = await owner.api.accounts.wheelWinnings({ id, period: "all" })
    expect(all).toMatchObject({ since: new Date(now - 40 * DAY).toISOString().slice(0, 10), wheels: ["affluence", "classic"], wins: 10 })
    expect(all.prizes[0]).toEqual({ prize: "a", kind: "currency", name: "New name", wins: 5, amount: 116 })
    expect(await codeOf(other.api.accounts.wheelWinnings({ id, period: "all" }))).toBe("NOT_FOUND")
})
