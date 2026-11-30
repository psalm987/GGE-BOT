import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { DiscordHub } from "../src/discord-hub.ts"
import { groupedMessage, StatusPoster, statusLine, type StatusEvent } from "../src/discord-status.ts"
import { FakeDiscord, verifiedEverywhere } from "./fixtures/fake-discord.ts"

const who = { account: "Ada", server: "India 1" }
const CHANNEL = "123456789012345678"
const OWNER = "owner-1"
const quiet = { log() {}, warn() {}, error() {} }

describe("each event's line", () => {
    const lines: [StatusEvent, string][] = [
        [{ ...who, kind: "connectionLost", reason: "SOCKET_ERROR:1006" }, "\u{1F50C} **Connection lost** · `Ada` @ `India 1` · *The connection to the game dropped*"],
        [{ ...who, kind: "reconnecting", attempt: 2, delayS: 56 }, "\u{1F504} **Reconnecting in 56s** · `Ada` @ `India 1` · *attempt 2*"],
        [{ ...who, kind: "reconnecting", attempt: 3, delayS: 1959 }, "\u{1F504} **Reconnecting in 33 min** · `Ada` @ `India 1` · *attempt 3*"],
        [{ ...who, kind: "loginCooldown", waitS: 45 }, "⏳ **Login cooldown** · `Ada` @ `India 1` · *logging in again in 45s*"],
        [{ ...who, kind: "loginCooldown", waitS: 90 }, "⏳ **Login cooldown** · `Ada` @ `India 1` · *logging in again in 2 min*"],
        [{ ...who, kind: "maintenance", until: "14:30 UTC" }, "\u{1F6E0}\u{FE0F} **Game maintenance** · `Ada` @ `India 1` · *until 14:30 UTC, logging in a few minutes after it*"],
        [{ ...who, kind: "stopped", reason: "SOCKET_ERROR:1006", after: "6 failures within an hour" }, "⏹\u{FE0F} **Bot stopped** · `Ada` @ `India 1` · *After 6 failures within an hour. The connection to the game dropped*"],
    ]
    test.each(lines)("%j", (event, line) => expect(statusLine(event)).toBe(line))
})

describe("why, in plain words", () => {
    const sentence = (reason: string) => statusLine({ ...who, kind: "stopped", reason }).match(/\*([^*]+)\*$/)![1]

    test.each([
        ["KICKED", "The account was signed in somewhere else"],
        ["IS_BANNED", "The game has banned this account"],
        ["INVALID_PASSWORD", "The game rejected the password"],
        ["INVALID_LOGIN_TOKEN", "The game kept rejecting the login"],
        ["LOGIN_TIMEOUT", "The game didn't finish the login in time"],
        ["CONNECTION_STALE", "The game stopped sending anything"],
        ["TOO_MANY_TIMEOUTS", "The game stopped answering requests"],
        ["CLIENT_VERSION_REJECTED", "The game refused the bot's version, which usually follows a game update"],
        ["tooManyImportantErrors", "The game refused too many attacks"],
        ["MOVEMENT_HAS_NO_UNITS", "The game refused an army with no troops"],
        ["CANT_START_NEW_ARMIES", "The game won't let this account send more armies right now"],
        ["SOCKET_ERROR:1006", "The connection to the game dropped"],
        ["SOCKET_ERROR:1000", "The connection to the game dropped"],
        ["SOCKET_ERROR:ECONNREFUSED", "The connection to the game dropped"],
        ["SOCKET_ERROR:Unexpected server response: 503", "The connection to the game dropped"],
        ["PROXY_AUTH", "The proxy rejected its username or password"],
        ["PROXY_TIMEOUT", "The proxy didn't answer"],
        ["PROXY_ECONNREFUSED", "Couldn't connect through the proxy"],
        ["PROXY_FAILED", "Couldn't connect through the proxy"],
        ["No proxy is free", "No proxy is free for this account"],
        ["TOO_MANY_ATTACK_PLUGINS", "Too many attack plugins are on. Turn some off, then start the bot"],
        ["SHUTOFF", "The shutoff timer stopped the bot"],
        ["The bot stopped unexpectedly", "The bot stopped unexpectedly"],
        ["The bot stopped responding", "The bot stopped responding"],
        ["The bot ran out of memory", "The bot ran out of memory"],
        ["Couldn't find the event server", "Couldn't find the event server"],
    ])("%s", (code, words) => expect(sentence(code)).toBe(words))

    test.each(["SOMETHING_NEW", "10005", "toString", "__proto__"])("an unknown code (%s) is said plainly, with the code in brackets", code =>
        expect(sentence(code)).toBe(`Something went wrong (${code})`))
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
        poster = new StatusPoster({ send: async (_owner, channelId, content) => { sent.push([channelId, content]) }, logger: { warn } })
    })
    afterEach(() => {
        poster.stop()
        vi.useRealTimers()
    })

    test("a loss and its reconnect go out together once they have settled", async () => {
        poster.post(OWNER, CHANNEL, lost("Ada"))
        poster.post(OWNER, CHANNEL, reconnecting("Ada"))
        expect(sent).toEqual([])
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1].split("\n").map(l => l.match(/\*\*(.*?)\*\*/)![1])).toEqual(["Connection lost", "Reconnecting in 3 min"])
    })

    test("six reconnects inside a minute are one message", async () => {
        for (let attempt = 1; attempt <= 6; attempt++) {
            poster.post(OWNER, CHANNEL, reconnecting("Ada", attempt))
            await vi.advanceTimersByTimeAsync(100)
        }
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1].split("\n")).toHaveLength(6)
    })

    test("lines that arrive while a message is cooling down share the next one, a minute after the last", async () => {
        poster.post(OWNER, CHANNEL, lost("Ada"))
        await vi.advanceTimersByTimeAsync(1000)
        for (let attempt = 1; attempt <= 6; attempt++) {
            poster.post(OWNER, CHANNEL, reconnecting("Ada", attempt))
            await vi.advanceTimersByTimeAsync(8000)
        }
        expect(sent).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(sent).toHaveLength(2)
        expect(sent[1]![1].split("\n")).toHaveLength(6)
    })

    test("a channel gets at most one message a minute, however long the storm lasts", async () => {
        for (let minute = 0; minute < 20; minute++) {
            poster.post(OWNER, CHANNEL, lost("Ada"))
            poster.post(OWNER, CHANNEL, reconnecting("Ada", minute + 1))
            await vi.advanceTimersByTimeAsync(30_000)
            poster.post(OWNER, CHANNEL, lost("Ada"))
            await vi.advanceTimersByTimeAsync(30_000)
        }
        await vi.advanceTimersByTimeAsync(60_000)
        expect(sent.length).toBeLessThanOrEqual(21)
        expect(sent.flatMap(([, content]) => content.split("\n"))).toHaveLength(60)
    })

    test("accounts sharing a channel share its messages and each line names its own account", async () => {
        poster.post(OWNER, CHANNEL, lost("Ada"))
        poster.post(OWNER, CHANNEL, lost("Bea"))
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent).toHaveLength(1)
        expect(sent[0]![1]).toContain("`Ada`")
        expect(sent[0]![1]).toContain("`Bea`")
    })

    test("two channels never share a message", async () => {
        poster.post(OWNER, CHANNEL, lost("Ada"))
        poster.post(OWNER, "223456789012345678", lost("Bea"))
        await vi.advanceTimersByTimeAsync(1000)
        expect(sent.map(([channel]) => channel).sort()).toEqual([CHANNEL, "223456789012345678"])
    })

    test.each([null, undefined, ""])("no channel (%j) posts nothing", async channel => {
        poster.post(OWNER, channel, lost("Ada"))
        await vi.advanceTimersByTimeAsync(120_000)
        await poster.flush()
        expect(sent).toEqual([])
    })

    test("a flush at shutdown sends what is waiting", async () => {
        poster.post(OWNER, CHANNEL, lost("Ada"))
        await poster.flush()
        expect(sent).toHaveLength(1)
    })

    test("a flush gives up after a few seconds when Discord doesn't answer, so shutdown goes on", async () => {
        const hanging = new StatusPoster({ send: () => new Promise(() => {}), logger: { warn } })
        hanging.post(OWNER, CHANNEL, lost("Ada"))
        let flushed = false
        void hanging.flush().then(() => { flushed = true })
        await vi.advanceTimersByTimeAsync(5000)
        expect(flushed).toBe(true)
        hanging.stop()
    })

    test("a failed post is logged and does not throw", async () => {
        const failing = new StatusPoster({ send: async () => { throw new Error("Missing Access") }, logger: { warn } })
        failing.post(OWNER, CHANNEL, lost("Ada"))
        await failing.flush()
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]![0]).toContain("Missing Access")
        failing.stop()
    })

    test("a missing Discord token is logged once, however many lines follow", async () => {
        const hub = new DiscordHub({ ownership: verifiedEverywhere, createClient: () => new FakeDiscord(), logger: quiet })
        hub.start()
        const unconfigured = new StatusPoster({ send: (owner, channel, content) => hub.send(owner, channel, content), windowMs: 0, settleMs: 0, logger: { warn } })
        for (let i = 0; i < 3; i++) {
            unconfigured.post(OWNER, CHANNEL, lost("Ada"))
            await unconfigured.flush()
        }
        expect(warn).toHaveBeenCalledOnce()
        unconfigured.stop()
        await hub.stop()
    })
})

describe("whether each line went out", () => {
    const line = (i: number) => `line ${i}`

    test("every line of a message that was sent is reported sent, and they share the message", async () => {
        const sent: string[] = []
        const poster = new StatusPoster({ send: async (_owner, _channel, content) => { sent.push(content) }, settleMs: 0 })
        const results = Promise.all([poster.postLine(OWNER, CHANNEL, line(1)), poster.postLine(OWNER, CHANNEL, line(2))])
        await poster.flush()
        expect(await results).toEqual([true, true])
        expect(sent).toEqual(["line 1\nline 2"])
        poster.stop()
    })

    test("every line of a message Discord refused is reported not sent", async () => {
        const poster = new StatusPoster({ send: async () => { throw new Error("Missing Access") }, settleMs: 0, logger: quiet })
        const results = Promise.all([poster.postLine(OWNER, CHANNEL, line(1)), poster.postLine(OWNER, CHANNEL, line(2))])
        await poster.flush()
        expect(await results).toEqual([false, false])
        poster.stop()
    })

    test("a missing Discord token reports the line not sent", async () => {
        const hub = new DiscordHub({ ownership: verifiedEverywhere, createClient: () => new FakeDiscord(), logger: quiet })
        hub.start()
        const poster = new StatusPoster({ send: (owner, channel, content) => hub.send(owner, channel, content), settleMs: 0, logger: quiet })
        const result = poster.postLine(OWNER, CHANNEL, line(1))
        await poster.flush()
        expect(await result).toBe(false)
        poster.stop()
        await hub.stop()
    })

    test("lines the message had no room for are reported not sent, the lines it shows sent", async () => {
        const sent: string[] = []
        const poster = new StatusPoster({ send: async (_owner, _channel, content) => { sent.push(content) }, settleMs: 0 })
        const long = (i: number) => `${i}`.padEnd(300, "x")
        const results = Promise.all(Array.from({ length: 10 }, (_, i) => poster.postLine(OWNER, CHANNEL, long(i))))
        await poster.flush()
        const shown = sent[0]!.split("\n").filter(l => l.endsWith("x"))
        expect(await results).toEqual(Array.from({ length: 10 }, (_, i) => shown.includes(long(i))))
        expect(shown.length).toBeLessThan(10)
        poster.stop()
    })

    test("a line still waiting when the poster stops is reported not sent", async () => {
        const poster = new StatusPoster({ send: async () => {}, settleMs: 60_000 })
        const result = poster.postLine(OWNER, CHANNEL, line(1))
        poster.stop()
        expect(await result).toBe(false)
    })
})

describe("one message that fits Discord", () => {
    test("lines over the limit are cut with a count of what was left out", () => {
        const lines = Array.from({ length: 60 }, (_, i) => statusLine({ kind: "connectionLost", account: `account-${i}`, server: "India 1", reason: "SOCKET_ERROR:1006" }))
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
        expect(line).toBe("\u{1F50C} **Connection lost** · `a'b'@everyone` @ `India 1` · *Something went wrong (x''y')*")
    })
})

describe("through the Discord hub", () => {
    test("the line lands in the player's channel", async () => {
        const client = new FakeDiscord()
        client.channel(CHANNEL)
        const hub = new DiscordHub({ ownership: verifiedEverywhere, token: "t", createClient: () => client, logger: quiet })
        hub.start()
        const poster = new StatusPoster({ send: (owner, channel, content) => hub.send(owner, channel, content), settleMs: 0 })
        const event: StatusEvent = { kind: "stopped", account: "Ada", server: "India 1", reason: "SHUTOFF" }
        poster.post(OWNER, CHANNEL, event)
        await poster.flush()
        expect(client.channel(CHANNEL).log.map(m => m.content)).toEqual([statusLine(event)])
        poster.stop()
        await hub.stop()
    })
})
