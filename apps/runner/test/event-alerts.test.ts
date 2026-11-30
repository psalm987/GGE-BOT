import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, test, vi } from "vitest"
import { discordEventAlerts, type DiscordEventAlerts } from "@gge/contracts"
import { createDb, discordEventAlertsSent, servers, users, type Db } from "@gge/db"
import { DiscordHub } from "../src/discord-hub.ts"
import { StatusPoster } from "../src/discord-status.ts"
import { claimEventStart, endsIn, EventAlerts, eventStartLine, loadEventAlertPrefs } from "../src/event-alerts.ts"
import { FakeDiscord } from "./fixtures/fake-discord.ts"

const DAY = 86_400_000
const HOUR = 3_600_000
const CHANNEL = "123456789012345678"
const NOW = Date.parse("2031-02-03T04:00:00Z")
const quiet = { log() {}, warn() {}, error() {} }

describe("how long is left, in words", () => {
    test.each([
        [2.8 * DAY, "2.8 days"],
        [DAY, "1 day"],
        [1.04 * DAY, "1 day"],
        [10 * DAY, "10 days"],
        [30 * HOUR, "1.3 days"],
        [5 * HOUR, "5 hours"],
        [HOUR, "1 hour"],
        [40 * 60_000, "40 minutes"],
        [30_000, "1 minute"],
        [0, "a moment"],
        [-5000, "a moment"],
    ])("%d ms is %s", (ms, words) => expect(endsIn(ms)).toBe(words))
})

describe("the line for one event", () => {
    const start = { serverLabel: "IN1", endsAt: NOW + 2.8 * DAY, now: NOW }

    test.each([
        [72, "Nomad invasion"],
        [80, "Samurai invasion"],
        [85, "Berimond invasion"],
        [3, "Berimond Kingdom"],
        [102, "Storm Islands"],
        [103, "Bloodcrow invasion"],
        [71, "Foreign invasion"],
        [4, "Blade Coast"],
    ])("event %d started while the bot watched", (eventId, name) => {
        expect(eventStartLine({ ...start, eventId, atLogin: false })).toBe(`\u{1F4E3} **${name}** started on \`IN1\`, ends in 2.8 days`)
    })

    test("an event the bot found already running says it is on, not that it started", () => {
        expect(eventStartLine({ ...start, eventId: 72, atLogin: true })).toBe("\u{1F4E3} **Nomad invasion** is on at `IN1`, ends in 2.8 days")
    })

    test("a server name cannot break the formatting", () => {
        expect(eventStartLine({ ...start, serverLabel: "I`N*1\n", eventId: 72, atLogin: false })).toContain("`I'N'1'`")
    })
})

describe("who gets an alert", () => {
    type Call = { ownerId: string; channelId: string; line: string }
    let calls: Call[]
    let claims: string[]
    let prefs: DiscordEventAlerts
    let verified: boolean
    let alerts: EventAlerts

    const start = (overrides: Partial<Parameters<EventAlerts["start"]>[0]> = {}) =>
        alerts.start({ ownerId: "alice", channelId: CHANNEL, serverId: 26, serverLabel: "IN1", eventId: 72, endsAt: NOW + 2.8 * DAY, atLogin: false, ...overrides })

    beforeEach(() => {
        calls = []
        claims = []
        prefs = discordEventAlerts({})
        verified = true
        alerts = new EventAlerts({
            prefs: async () => prefs,
            ownership: { has: async () => verified },
            claim: async (ownerId, serverId, eventId, endsAt) => {
                const key = `${ownerId}/${serverId}/${eventId}/${endsAt}`
                const seen = claims.includes(key)
                claims.push(key)
                return !seen
            },
            post: (ownerId, channelId, line) => calls.push({ ownerId, channelId, line }),
            now: () => NOW,
            logger: quiet,
        })
    })

    test("a ticked event posts its line to the player's channel", async () => {
        await start()
        expect(calls).toEqual([{ ownerId: "alice", channelId: CHANNEL, line: "\u{1F4E3} **Nomad invasion** started on `IN1`, ends in 2.8 days" }])
    })

    test("an unticked event posts nothing and takes no claim", async () => {
        prefs = discordEventAlerts({ nomad: false })
        await start()
        expect(calls).toEqual([])
        expect(claims).toEqual([])
    })

    test("an event the game has that the list does not know posts nothing", async () => {
        await start({ eventId: 106 })
        expect(calls).toEqual([])
    })

    test("no channel posts nothing and does not fail", async () => {
        await start({ channelId: null })
        expect(calls).toEqual([])
        expect(claims).toEqual([])
    })

    test("a channel the player has not verified posts nothing and keeps the claim, so the alert comes once it is verified", async () => {
        verified = false
        await start()
        expect(calls).toEqual([])
        expect(claims).toEqual([])
        verified = true
        await start()
        expect(calls).toHaveLength(1)
    })

    test("the same run seen again posts nothing", async () => {
        await start()
        await start()
        await start({ atLogin: true })
        expect(calls).toHaveLength(1)
    })

    test("a database that fails is logged and posts nothing", async () => {
        const warn = vi.fn()
        alerts = new EventAlerts({
            prefs: async () => { throw new Error("db down") },
            ownership: { has: async () => true },
            claim: async () => true,
            post: () => calls.push({ ownerId: "", channelId: "", line: "" }),
            logger: { warn },
        })
        await start()
        expect(calls).toEqual([])
        expect(warn).toHaveBeenCalledOnce()
    })
})

describe("one message per start, whatever the accounts", () => {
    let hub: DiscordHub
    let client: FakeDiscord
    let poster: StatusPoster
    let alerts: EventAlerts
    let db: Db
    let ownerId: string

    beforeAll(async () => {
        db = createDb(inject("databaseUrl"))
        await db.insert(servers).values([
            { id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" },
            { id: 27, label: "India 2", wsHost: "in2.test", zone: "EmpireEx_27" },
        ]).onConflictDoNothing()
    })
    afterAll(() => db.$pool.end())

    beforeEach(async () => {
        const [owner] = await db.insert(users).values({ username: `ev-${randomUUID()}`, passwordHash: "x" }).returning()
        ownerId = owner!.id
        client = new FakeDiscord()
        client.channel(CHANNEL)
        hub = new DiscordHub({ ownership: { has: async () => true }, token: "t", createClient: () => client, logger: quiet })
        hub.start()
        poster = new StatusPoster({ send: (owner, channel, content) => hub.send(owner, channel, content), settleMs: 20, windowMs: 0 })
        alerts = new EventAlerts({
            prefs: loadEventAlertPrefs(db),
            ownership: { has: async () => true },
            claim: claimEventStart(db),
            post: (owner, channel, line) => poster.postLine(owner, channel, line),
            now: () => NOW,
            logger: quiet,
        })
    })
    afterEach(async () => {
        poster.stop()
        await hub.stop()
        await db.delete(users).where(eq(users.id, ownerId))
    })

    const messages = () => client.channel(CHANNEL).log.map(message => message.content)
    const settle = async () => { await poster.flush() }
    const run = (serverId: number, serverLabel: string, eventId: number, endsAt: number, atLogin = false) =>
        alerts.start({ ownerId, channelId: CHANNEL, serverId, serverLabel, eventId, endsAt, atLogin })

    test("five accounts on one server seeing a Nomad start post one message", async () => {
        const endsAt = NOW + 2.8 * DAY
        await Promise.all(Array.from({ length: 5 }, () => run(26, "India 1", 72, endsAt + Math.floor(Math.random() * 3000))))
        await settle()
        expect(messages()).toHaveLength(1)
        expect(messages()[0]).toContain("**Nomad invasion**")
    })

    test("accounts on two servers post one line each, in one message", async () => {
        const endsAt = NOW + 2.8 * DAY
        await Promise.all([run(26, "India 1", 72, endsAt), run(27, "India 2", 72, endsAt), run(26, "India 1", 72, endsAt)])
        await settle()
        expect(messages()).toHaveLength(1)
        expect(messages()[0]!.split("\n").sort()).toEqual([
            "\u{1F4E3} **Nomad invasion** started on `India 1`, ends in 2.8 days",
            "\u{1F4E3} **Nomad invasion** started on `India 2`, ends in 2.8 days",
        ])
    })

    test("several events starting together share one message", async () => {
        await Promise.all([run(26, "India 1", 72, NOW + 2.8 * DAY), run(26, "India 1", 80, NOW + 3 * DAY), run(26, "India 1", 102, NOW + 5 * DAY)])
        await settle()
        expect(messages()).toHaveLength(1)
        expect(messages()[0]!.split("\n")).toHaveLength(3)
    })

    test("a reconnect and a runner restart in the middle of the run post nothing more", async () => {
        const endsAt = NOW + 2.8 * DAY
        await run(26, "India 1", 72, endsAt)
        await settle()
        const restarted = new EventAlerts({
            prefs: loadEventAlertPrefs(db),
            ownership: { has: async () => true },
            claim: claimEventStart(db),
            post: (owner, channel, line) => poster.postLine(owner, channel, line),
            now: () => NOW,
            logger: quiet,
        })
        await restarted.start({ ownerId, channelId: CHANNEL, serverId: 26, serverLabel: "India 1", eventId: 72, endsAt: endsAt + 2000, atLogin: true })
        await settle()
        expect(messages()).toHaveLength(1)
    })

    test("the event ending and coming round again posts a second time", async () => {
        await run(26, "India 1", 72, NOW + 2.8 * DAY)
        await settle()
        await run(26, "India 1", 72, NOW + 9.8 * DAY)
        await settle()
        expect(messages()).toHaveLength(2)
    })

    test("a player who ticked an event off hears nothing of it, and the choice is read each time", async () => {
        await db.update(users).set({ discordEventAlerts: { nomad: false } }).where(eq(users.id, ownerId))
        await run(26, "India 1", 72, NOW + 2.8 * DAY)
        await run(26, "India 1", 80, NOW + 2.8 * DAY)
        await settle()
        expect(messages()).toHaveLength(1)
        expect(messages()[0]).toContain("Samurai invasion")
        await db.update(users).set({ discordEventAlerts: { nomad: true } }).where(eq(users.id, ownerId))
        await run(26, "India 1", 72, NOW + 2.8 * DAY)
        await settle()
        expect(messages()).toHaveLength(2)
    })

    test("deleting the player deletes what was remembered of them", async () => {
        await run(26, "India 1", 72, NOW + 2.8 * DAY)
        await db.delete(users).where(eq(users.id, ownerId))
        expect(await db.select().from(discordEventAlertsSent).where(eq(discordEventAlertsSent.userId, ownerId))).toEqual([])
    })
})
