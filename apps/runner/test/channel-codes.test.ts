import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from "vitest"
import { createDb, discordChannelCodes, users, type Db } from "@gge/db"
import { ChannelCodePoster, codeMessage } from "../src/channel-codes.ts"
import { DiscordHubError } from "../src/discord-hub.ts"

let db: Db
let userId: string

beforeAll(() => { db = createDb(inject("databaseUrl")) })
afterAll(() => db.$pool.end())
beforeEach(async () => {
    const [user] = await db.insert(users).values({ username: `codes-${randomUUID()}`, passwordHash: "x" }).returning()
    userId = user!.id
})
afterEach(() => db.delete(users).where(eq(users.id, userId)))

const queue = async (channelId: string, code: string, expiresInMs = 600_000) =>
    (await db.insert(discordChannelCodes).values({ userId, channelId, code, expiresAt: new Date(Date.now() + expiresInMs) }).returning())[0]!
const row = async (id: string) => (await db.select().from(discordChannelCodes).where(eq(discordChannelCodes.id, id)))[0]!

test("a queued code is posted once in its channel and marked posted", async () => {
    const sent: [string, string][] = []
    const poster = new ChannelCodePoster({ db, send: async (channel, content) => { sent.push([channel, content]) } })
    const { id } = await queue("111111111111111111", "424242")

    await poster.tick()
    await poster.tick()

    expect(sent).toEqual([["111111111111111111", codeMessage("424242")]])
    expect((await row(id)).postedAt).not.toBeNull()
    expect((await row(id)).postError).toBeNull()
})

test("the message says a code was asked for and contains nothing that pings", async () => {
    const message = codeMessage("424242")

    expect(message).toContain("424242")
    expect(message).toContain("asked for")
    expect(message).not.toMatch(/@|<[@#&]/)
})

test("a channel the bot can't post in is recorded with the reason and not tried again", async () => {
    let tries = 0
    const poster = new ChannelCodePoster({
        db, logger: { warn() {} },
        send: async () => { tries++; throw new DiscordHubError("50001", "Missing Access") },
    })
    const { id } = await queue("111111111111111111", "424242")

    await poster.tick()
    await poster.tick()

    expect(tries).toBe(1)
    expect(await row(id)).toMatchObject({ postedAt: null, postError: "50001" })
})

test("a code that expired before the runner got to it is not posted", async () => {
    const sent: string[] = []
    const poster = new ChannelCodePoster({ db, send: async (channel) => { sent.push(channel) } })
    await queue("111111111111111111", "424242", -1000)

    await poster.tick()

    expect(sent).toEqual([])
})

test("a code that runs out while the runner posts earlier ones is not posted", async () => {
    const sent: string[] = []
    const poster = new ChannelCodePoster({ db, send: async channel => { sent.push(channel); await sleep(400) } })
    await queue("111111111111111111", "424242")
    const late = await queue("222222222222222222", "434343", 200)

    await poster.tick()

    expect(sent).toEqual(["111111111111111111"])
    expect(await row(late.id)).toMatchObject({ postedAt: null, postError: null })
})

test("Discord the site hasn't set up is recorded as such, so the player is told so", async () => {
    const poster = new ChannelCodePoster({ db, logger: { warn() {} }, send: async () => { throw new DiscordHubError("not_configured", "Discord isn't configured") } })
    const { id } = await queue("111111111111111111", "424242")

    await poster.tick()

    expect(await row(id)).toMatchObject({ postedAt: null, postError: "not_configured" })
})

test("a code typed back refreshes its owner's channels once", async () => {
    const refreshed: string[] = []
    const poster = new ChannelCodePoster({ db, send: async () => {}, onConfirmed: owner => refreshed.push(owner) })
    const { id } = await queue("111111111111111111", "424242")
    await poster.tick()
    expect(refreshed).toEqual([])

    await db.update(discordChannelCodes).set({ usedAt: new Date() }).where(eq(discordChannelCodes.id, id))
    await poster.tick()
    await poster.tick()

    expect(refreshed).toEqual([userId])
})

test("a code typed back is announced even when it is stamped earlier than one already announced", async () => {
    const refreshed: string[] = []
    const poster = new ChannelCodePoster({ db, send: async () => {}, onConfirmed: owner => refreshed.push(owner) })
    const first = await queue("111111111111111111", "424242")
    const second = await queue("222222222222222222", "434343")
    await poster.tick()

    await db.update(discordChannelCodes).set({ usedAt: new Date() }).where(eq(discordChannelCodes.id, second.id))
    await poster.tick()
    await db.update(discordChannelCodes).set({ usedAt: new Date(Date.now() - 5000) }).where(eq(discordChannelCodes.id, first.id))
    await poster.tick()
    await poster.tick()

    expect(refreshed).toEqual([userId, userId])
})
