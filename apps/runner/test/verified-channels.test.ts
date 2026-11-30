import { describe, expect, test, vi } from "vitest"
import { VerifiedChannels } from "../src/verified-channels.ts"

function setup(rows: Record<string, string[]>) {
    let now = 0
    const load = vi.fn(async (owner: string): Promise<ReadonlySet<string>> => new Set(rows[owner] ?? []))
    const channels = new VerifiedChannels(load, { ttlMs: 60_000, now: () => now })
    return { load, channels, advance: (ms: number) => { now += ms } }
}

describe("VerifiedChannels", () => {
    test("a thousand checks for one player read the database once", async () => {
        const { load, channels } = setup({ alice: ["1"] })
        const answers = await Promise.all(Array.from({ length: 1000 }, () => channels.has("alice", "1")))

        expect(answers.every(Boolean)).toBe(true)
        expect(load).toHaveBeenCalledTimes(1)
    })

    test("sends for a verified channel read the database at most once a minute", async () => {
        const { load, channels, advance } = setup({ alice: ["1"] })
        for (let second = 0; second < 59; second++) {
            expect(await channels.has("alice", "1")).toBe(true)
            advance(1000)
        }
        expect(load).toHaveBeenCalledTimes(1)

        advance(1000)
        await channels.has("alice", "1")
        expect(load).toHaveBeenCalledTimes(2)
    })

    test("each player has their own list", async () => {
        const { channels } = setup({ alice: ["1"], bob: ["2"] })

        expect(await channels.has("alice", "1")).toBe(true)
        expect(await channels.has("alice", "2")).toBe(false)
        expect(await channels.has("bob", "2")).toBe(true)
        expect(await channels.has("nobody", "1")).toBe(false)
    })

    test("a channel verified after the list was read is found as soon as its owner is refreshed", async () => {
        const rows: Record<string, string[]> = { alice: ["1"], bob: ["3"] }
        const { load, channels, advance } = setup(rows)
        await channels.has("alice", "1")
        await channels.has("bob", "3")
        rows.alice!.push("2")
        advance(1000)
        expect(await channels.has("alice", "2")).toBe(false)

        channels.refresh("alice")

        expect(await channels.has("alice", "2")).toBe(true)
        expect(await channels.has("bob", "3")).toBe(true)
        expect(load).toHaveBeenCalledTimes(3)
    })

    test("an unverified channel asked for in a loop reads the database at most once a minute", async () => {
        const { load, channels, advance } = setup({ alice: ["1"] })
        for (let second = 0; second < 120; second++) {
            expect(await channels.has("alice", "9")).toBe(false)
            advance(1000)
        }

        expect(load).toHaveBeenCalledTimes(2)
    })

    test("a failed read is not remembered", async () => {
        const load = vi.fn<(owner: string) => Promise<ReadonlySet<string>>>()
            .mockRejectedValueOnce(new Error("db down"))
            .mockResolvedValue(new Set(["1"]))
        const channels = new VerifiedChannels(load)

        await expect(channels.has("alice", "1")).rejects.toThrow("db down")
        expect(await channels.has("alice", "1")).toBe(true)
    })
})
