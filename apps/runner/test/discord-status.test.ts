import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { DiscordHub } from "../src/discord-hub.ts"
import { groupedMessage, StatusPoster, statusLine, type StatusEvent } from "../src/discord-status.ts"
import { FakeDiscord } from "./fixtures/fake-discord.ts"

const who = { account: "Ada", server: "India 1" }
const CHANNEL = "123456789012345678"
const quiet = { log() {}, warn() {}, error() {} }

describe("each event's line", () => {
    const lines: [StatusEvent, string][] = [
        [{ ...who, kind: "connectionLost", reason: "Connection closed by the server" }, "\u{1F50C} **Connection lost** · `Ada` @ `India 1` · *Connection closed by the server*"],
        [{ ...who, kind: "reconnecting", attempt: 2, delayS: 180 }, "\u{1F504} **Reconnecting in 180s** · `Ada` @ `India 1` · *attempt 2*"],
        [{ ...who, kind: "loginCooldown", waitS: 45 }, "⏳ **Login cooldown** · `Ada` @ `India 1` · *logging in again in 45s*"],
        [{ ...who, kind: "maintenance", until: "14:30 UTC" }, "\u{1F6E0}\u{FE0F} **Game maintenance** · `Ada` @ `India 1` · *until 14:30 UTC, logging in a few minutes after it*"],
        [{ ...who, kind: "stopped", reason: "Stopped after 6 failures within an hour: SOCKET_ERROR:1006" }, "⏹\u{FE0F} **Bot stopped** · `Ada` @ `India 1` · *Stopped after 6 failures within an hour: SOCKET_ERROR:1006*"],
    ]
    test.each(lines)("%j", (event, line) => expect(statusLine(event)).toBe(line))
})

describe("grouping", () => {
    let sent: [string, string][]
    let poster: StatusPoster
    const warn = vi.fn()
    const lost = (account: string): StatusEvent => ({ kind: "connectionLost", account, server: "India 1", reason: "x" })
    const reconnecting = (account: string, attempt = 1): StatusEvent => ({ kind: "reconnecting", account, server: "India 1", attempt, delayS: 180 })

    beforeEach(() => {
        vi.useFakeTimers()
        vi.setSystemTime(0)
        sent = []
        warn.mockReset()
        poster = new StatusPoster({ send: async (channelId, content) => { sent.push([channelId, content]) }, logger: { warn } })
    })
    afterEach(() => {
        poster.stop()
        vi.useRealTimers()
    })

    test("a loss and its reconnect go out together once they have settled", async () => {
        poster.post(CHANNEL, lost("Ada"))
        poster.post(CHANNEL, reconnecting("Ada"))
        expect(sent).toEqual([])
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1].split("\n").map(l => l.match(/\*\*(.*?)\*\*/)![1])).toEqual(["Connection lost", "Reconnecting in 180s"])
    })

    test("six reconnects inside a minute are one message", async () => {
        for (let attempt = 1; attempt <= 6; attempt++) {
            poster.post(CHANNEL, reconnecting("Ada", attempt))
            await vi.advanceTimersByTimeAsync(100)
        }
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1].split("\n")).toHaveLength(6)
    })

    test("lines that arrive while a message is cooling down share the next one, a minute after the last", async () => {
        poster.post(CHANNEL, lost("Ada"))
        await vi.advanceTimersByTimeAsync(1000)
        for (let attempt = 1; attempt <= 6; attempt++) {
            poster.post(CHANNEL, reconnecting("Ada", attempt))
            await vi.advanceTimersByTimeAsync(8000)
        }
        expect(sent).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(sent).toHaveLength(2)
        expect(sent[1]![1].split("\n")).toHaveLength(6)
    })

    test("a channel gets at most one message a minute, however long the storm lasts", async () => {
        for (let minute = 0; minute < 20; minute++) {
            poster.post(CHANNEL, lost("Ada"))
            poster.post(CHANNEL, reconnecting("Ada", minute + 1))
            await vi.advanceTimersByTimeAsync(30_000)
            poster.post(CHANNEL, lost("Ada"))
            await vi.advanceTimersByTimeAsync(30_000)
        }
        await vi.advanceTimersByTimeAsync(60_000)
        expect(sent.length).toBeLessThanOrEqual(21)
        expect(sent.flatMap(([, content]) => content.split("\n"))).toHaveLength(60)
    })

    test("accounts sharing a channel share its messages and each line names its own account", async () => {
        poster.post(CHANNEL, lost("Ada"))
        poster.post(CHANNEL, lost("Bea"))
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1]).toContain("`Ada`")
        expect(sent[0]![1]).toContain("`Bea`")
    })

    test("two channels never share a message", async () => {
        poster.post(CHANNEL, lost("Ada"))
        poster.post("223456789012345678", lost("Bea"))
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent.map(([channel]) => channel).sort()).toEqual([CHANNEL, "223456789012345678"])
    })

    test.each([null, undefined, ""])("no channel (%j) posts nothing", async channel => {
        poster.post(channel, lost("Ada"))
        await vi.advanceTimersByTimeAsync(120_000)
        await poster.flush()
        expect(sent).toEqual([])
    })

    test("a flush at shutdown sends what is waiting", async () => {
        poster.post(CHANNEL, lost("Ada"))
        await poster.flush()
        expect(sent).toHaveLength(1)
    })

    test("a failed post is logged and does not throw", async () => {
        const failing = new StatusPoster({ send: async () => { throw new Error("Missing Access") }, logger: { warn } })
        failing.post(CHANNEL, lost("Ada"))
        await failing.flush()
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]![0]).toContain("Missing Access")
        failing.stop()
    })

    test("a missing Discord token is logged once, however many lines follow", async () => {
        const hub = new DiscordHub({ createClient: () => new FakeDiscord(), logger: quiet })
        hub.start()
        const unconfigured = new StatusPoster({ send: (channel, content) => hub.send(channel, content), windowMs: 0, settleMs: 0, logger: { warn } })
        for (let i = 0; i < 3; i++) {
            unconfigured.post(CHANNEL, lost("Ada"))
            await unconfigured.flush()
        }
        expect(warn).toHaveBeenCalledOnce()
        unconfigured.stop()
        await hub.stop()
    })
})

describe("one message that fits Discord", () => {
    test("lines over the limit are cut with a count of what was left out", () => {
        const lines = Array.from({ length: 60 }, (_, i) => statusLine({ kind: "connectionLost", account: `account-${i}`, server: "India 1", reason: "Connection closed by the server" }))
        const message = groupedMessage(lines)
        expect(message.length).toBeLessThanOrEqual(2000)
        const shown = message.split("\n").filter(l => l.startsWith("\u{1F50C}")).length
        expect(message.endsWith(`… and ${60 - shown} more`)).toBe(true)
        expect(shown).toBeLessThan(60)
    })

    test("one line longer than the limit is cut, and the lines after it are counted", () => {
        const message = groupedMessage(["x".repeat(5000), "b", "c"])
        expect(message.length).toBeLessThanOrEqual(2000)
        expect(message.endsWith("… and 2 more")).toBe(true)
    })

    test("an account name can't break out of its code span or format the line", () => {
        const line = statusLine({ kind: "connectionLost", account: "a`b*@everyone", server: "India 1", reason: "x\n*y*" })
        expect(line).toBe("\u{1F50C} **Connection lost** · `a'b'@everyone` @ `India 1` · *x''y'*")
    })
})

describe("through the Discord hub", () => {
    test("the line lands in the player's channel", async () => {
        const client = new FakeDiscord()
        client.channel(CHANNEL)
        const hub = new DiscordHub({ token: "t", createClient: () => client, logger: quiet })
        hub.start()
        const poster = new StatusPoster({ send: (channel, content) => hub.send(channel, content), settleMs: 0 })
        const event: StatusEvent = { kind: "stopped", account: "Ada", server: "India 1", reason: "Account stopped" }
        poster.post(CHANNEL, event)
        await poster.flush()
        expect(client.channel(CHANNEL).log.map(m => m.content)).toEqual([statusLine(event)])
        poster.stop()
        await hub.stop()
    })
})
