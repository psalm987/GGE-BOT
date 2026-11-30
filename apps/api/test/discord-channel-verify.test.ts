import { readFileSync } from "node:fs"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { discordChannelCodes, discordVerifiedChannels, pluginCatalog, pluginSettings, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

const MIGRATION = new URL("../../../packages/db/drizzle/0035_discord_verified_channels.sql", import.meta.url)
const CHANNEL = "111111111111111111"
const OTHER = "222222222222222222"

const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)

let api: Api
let runner: NodeJS.Timeout | undefined
let botPost: "posts" | "unknown_channel" | "not_configured" = "posts"

const startRunner = () => setInterval(() => {
    void (async () => {
        await api.db.update(discordChannelCodes)
            .set(botPost === "posts" ? { postedAt: new Date() } : { postError: botPost })
            .where(and(isNull(discordChannelCodes.postedAt), isNull(discordChannelCodes.postError)))
    })()
}, 20)

beforeAll(async () => {
    api = await startApi()
    await api.db.insert(pluginCatalog).values({ key: "chat", force: false, hidden: false, options: [{ type: "Channel", key: "channelID" }, { type: "Channel", key: "stormChannelID" }] })
    runner = startRunner()
})
afterAll(() => {
    clearInterval(runner)
    return api.close()
})
afterEach(async () => {
    botPost = "posts"
    await api.db.delete(discordChannelCodes)
})

async function player() {
    const p = await api.player()
    return { ...p, id: (await p.api.auth.me())!.id }
}

const latestCode = async (userId: string, channelId = CHANNEL) =>
    (await api.db.select().from(discordChannelCodes).where(and(eq(discordChannelCodes.userId, userId), eq(discordChannelCodes.channelId, channelId))).orderBy(desc(discordChannelCodes.createdAt)))[0]!

async function verify(p: Awaited<ReturnType<typeof player>>, channelId = CHANNEL) {
    await p.api.account.requestDiscordChannelCode({ channelId })
    await p.api.account.confirmDiscordChannelCode({ channelId, code: (await latestCode(p.id, channelId)).code })
}

const newAccount = (plugins: Record<string, unknown> = {}) =>
    ({ name: `acc-${Math.random().toString(36).slice(2, 8)}`, serverId: 26, password: "pw", externalEvent: false, plugins }) as never
const chat = (options: Record<string, string>) => ({ chat: { enabled: true, options } })

describe("proving a channel", () => {
    test("a player whose email isn't confirmed can't make the bot post a code", async () => {
        const newcomer = await api.signup()
        expect(await refusal(newcomer.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("FORBIDDEN EMAIL_VERIFY_REQUIRED")
        expect(await refusal(newcomer.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: "123456" }))).toBe("FORBIDDEN EMAIL_VERIFY_REQUIRED")
        expect(await api.db.select().from(discordChannelCodes)).toEqual([])
    })

    test("the code the bot posted, typed back, verifies the channel for that player and survives a reload", async () => {
        const p = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const row = await latestCode(p.id)
        expect(row.code).toMatch(/^\d{6}$/)
        expect(row.postedAt).not.toBeNull()
        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([])

        await p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: row.code })

        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([CHANNEL])
        const another = await player()
        expect((await another.api.account.verifiedDiscordChannels()).channelIds).toEqual([])
    })

    test("a wrong code is refused and the right one still works after it", async () => {
        const p = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const { code } = await latestCode(p.id)
        const wrong = code === "000000" ? "000001" : "000000"

        expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: wrong }))).toBe("BAD_REQUEST DISCORD_CODE_WRONG")
        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([])
        await p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code })
        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([CHANNEL])
    })

    test("the sixth try is refused even with the right code", async () => {
        const p = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const { code } = await latestCode(p.id)
        const wrong = code === "000000" ? "000001" : "000000"
        for (let i = 0; i < 5; i++)
            expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: wrong }))).toBe("BAD_REQUEST DISCORD_CODE_WRONG")

        expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code }))).toBe("TOO_MANY_REQUESTS DISCORD_CODE_TRIES")
        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([])
    })

    test("a code that has expired is refused", async () => {
        const p = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const row = await latestCode(p.id)
        await api.db.update(discordChannelCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(discordChannelCodes.id, row.id))

        expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: row.code }))).toBe("BAD_REQUEST DISCORD_CODE_EXPIRED")
    })

    test("a code is not valid in another channel, for another player, or twice", async () => {
        const p = await player()
        const q = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const { code } = await latestCode(p.id)

        expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: OTHER, code }))).toBe("BAD_REQUEST DISCORD_CODE_NONE")
        expect(await refusal(q.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code }))).toBe("BAD_REQUEST DISCORD_CODE_NONE")
        await p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code })
        await api.db.delete(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, p.id))
        expect(await refusal(p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code }))).toBe("BAD_REQUEST DISCORD_CODE_NONE")
    })

    test("the fourth code in an hour is refused and nothing is queued for it", async () => {
        const p = await player()
        for (const channelId of [CHANNEL, OTHER, "333333333333333333"])
            await p.api.account.requestDiscordChannelCode({ channelId })

        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("TOO_MANY_REQUESTS DISCORD_CODE_LIMIT")
        expect(await api.db.$count(discordChannelCodes, eq(discordChannelCodes.userId, p.id))).toBe(3)

        await api.db.update(discordChannelCodes).set({ createdAt: sql`now() - interval '61 minutes'` }).where(eq(discordChannelCodes.userId, p.id))
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
    })

    test("asking for a channel that is already verified posts nothing", async () => {
        const p = await player()
        await verify(p)
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })

        expect(await api.db.$count(discordChannelCodes, eq(discordChannelCodes.userId, p.id))).toBe(1)
    })

    test("codes the bot couldn't post don't count toward the hour", async () => {
        const p = await player()
        botPost = "unknown_channel"
        for (let i = 0; i < 4; i++)
            expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("BAD_REQUEST DISCORD_POST_FAILED")

        botPost = "posts"
        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("ok")
    })

    test("a Discord the site hasn't set up is told apart from a channel the bot can't post in", async () => {
        const p = await player()
        botPost = "not_configured"

        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("SERVICE_UNAVAILABLE DISCORD_NOT_CONFIGURED")
    })

    test("a failed request for a new code leaves the code already posted working", async () => {
        const p = await player()
        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        const { code } = await latestCode(p.id)
        botPost = "unknown_channel"
        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("BAD_REQUEST DISCORD_POST_FAILED")

        await p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code })
        expect((await p.api.account.verifiedDiscordChannels()).channelIds).toEqual([CHANNEL])
    })

    test("a posted code that is still good is listed as waiting until it is used, so a reload keeps the code box", async () => {
        const p = await player()
        expect(await p.api.account.verifiedDiscordChannels()).toEqual({ channelIds: [], pendingChannelIds: [] })

        await p.api.account.requestDiscordChannelCode({ channelId: CHANNEL })
        expect(await p.api.account.verifiedDiscordChannels()).toEqual({ channelIds: [], pendingChannelIds: [CHANNEL] })

        await p.api.account.confirmDiscordChannelCode({ channelId: CHANNEL, code: (await latestCode(p.id)).code })
        expect(await p.api.account.verifiedDiscordChannels()).toEqual({ channelIds: [CHANNEL], pendingChannelIds: [] })
    })

    test("a channel that got 5 codes this hour refuses a player another one there, but still gives a player their first", async () => {
        const channelId = "555555555555555555"
        const a = await player()
        const b = await player()
        const victim = await player()
        for (let i = 0; i < 3; i++)
            await a.api.account.requestDiscordChannelCode({ channelId })
        for (let i = 0; i < 2; i++)
            await b.api.account.requestDiscordChannelCode({ channelId })

        expect(await refusal(b.api.account.requestDiscordChannelCode({ channelId }))).toBe("TOO_MANY_REQUESTS DISCORD_CHANNEL_CODE_LIMIT")
        expect(await api.db.$count(discordChannelCodes, eq(discordChannelCodes.userId, b.id))).toBe(2)

        await victim.api.account.requestDiscordChannelCode({ channelId })
        await victim.api.account.confirmDiscordChannelCode({ channelId, code: (await latestCode(victim.id, channelId)).code })
        expect((await victim.api.account.verifiedDiscordChannels()).channelIds).toEqual([channelId])
    })

    test("a player whose codes the bot can't post is stopped after 10 in an hour, and a site without Discord never counts", async () => {
        const p = await player()
        botPost = "not_configured"
        for (let i = 0; i < 11; i++)
            expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("SERVICE_UNAVAILABLE DISCORD_NOT_CONFIGURED")

        botPost = "unknown_channel"
        for (let i = 0; i < 10; i++)
            expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: String(100000000000000000n + BigInt(i)) }))).toBe("BAD_REQUEST DISCORD_POST_FAILED")
        botPost = "posts"
        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: OTHER }))).toBe("TOO_MANY_REQUESTS DISCORD_POST_FAIL_LIMIT")
        expect(await api.db.$count(discordChannelCodes, and(eq(discordChannelCodes.userId, p.id), eq(discordChannelCodes.channelId, OTHER)))).toBe(0)

        await api.db.update(discordChannelCodes).set({ createdAt: sql`now() - interval '61 minutes'` }).where(eq(discordChannelCodes.userId, p.id))
        expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: OTHER }))).toBe("ok")
    }, 60_000)

    test("a runner that doesn't answer in time is reported as such, and the code it posts later can still be typed", async () => {
        const p = await player()
        clearInterval(runner)
        try {
            expect(await refusal(p.api.account.requestDiscordChannelCode({ channelId: CHANNEL }))).toBe("SERVICE_UNAVAILABLE DISCORD_BOT_SLOW")
        } finally {
            runner = startRunner()
        }
        await expect.poll(async () => (await p.api.account.verifiedDiscordChannels()).pendingChannelIds).toEqual([CHANNEL])
    }, 30_000)
})

describe("saving a channel", () => {
    test("the status channel is refused until it is verified, then saved; clearing it needs no code", async () => {
        const p = await player()
        expect(await refusal(p.api.account.setDiscordStatusChannel({ channelId: CHANNEL }))).toBe("BAD_REQUEST DISCORD_CHANNEL_UNVERIFIED")
        expect(await p.api.account.discordStatusChannel()).toEqual({ channelId: null })

        await verify(p)
        await p.api.account.setDiscordStatusChannel({ channelId: CHANNEL })
        expect(await p.api.account.discordStatusChannel()).toEqual({ channelId: CHANNEL })

        await p.api.account.setDiscordStatusChannel({ channelId: null })
        expect(await p.api.account.discordStatusChannel()).toEqual({ channelId: null })
    })

    test("a channel another player verified does not count", async () => {
        const owner = await player()
        const stranger = await player()
        await verify(owner)

        expect(await refusal(stranger.api.account.setDiscordStatusChannel({ channelId: CHANNEL }))).toBe("BAD_REQUEST DISCORD_CHANNEL_UNVERIFIED")
        expect(await refusal(stranger.api.accounts.create(newAccount(chat({ channelID: CHANNEL }))))).toBe("BAD_REQUEST PLUGIN_OPTION_CHANNEL")
    })

    test("every Channel option is checked when an account is created, and every new or changed one when it is updated", async () => {
        const p = await player()
        await verify(p)
        expect(await refusal(p.api.accounts.create(newAccount(chat({ channelID: CHANNEL, stormChannelID: OTHER }))))).toBe("BAD_REQUEST PLUGIN_OPTION_CHANNEL")

        const { id } = await p.api.accounts.create(newAccount(chat({ channelID: CHANNEL, stormChannelID: "" })))
        expect(await refusal(p.api.accounts.update({ id, plugins: chat({ channelID: OTHER }) } as never))).toBe("BAD_REQUEST PLUGIN_OPTION_CHANNEL")
        await verify(p, OTHER)
        expect(await refusal(p.api.accounts.update({ id, plugins: chat({ channelID: OTHER }) } as never))).toBe("ok")
    })

    test("a value saved before verification began never blocks a save, and a refusal names the plugin and option", async () => {
        const p = await player()
        const { id } = await p.api.accounts.create(newAccount())
        await api.db.insert(pluginSettings).values({ accountId: id, pluginKey: "chat", enabled: true, options: { channelID: "general", stormChannelID: "#alerts" } })

        expect(await refusal(p.api.accounts.update({ id, name: `renamed-${Math.random().toString(36).slice(2, 8)}`, plugins: chat({ channelID: "general", stormChannelID: "#alerts" }) } as never))).toBe("ok")
        const error = await p.api.accounts.update({ id, plugins: chat({ channelID: "general", stormChannelID: OTHER }) } as never).catch((e: { message: string; data: unknown }) => e)

        expect(error).toMatchObject({ data: { code: "PLUGIN_OPTION_CHANNEL", params: { where: "chat.stormChannelID", channel: OTHER } } })
        expect((error as { message: string }).message).toContain("chat.stormChannelID")
    })

    test("an empty channel option needs no verification", async () => {
        const p = await player()
        expect(await refusal(p.api.accounts.create(newAccount(chat({ channelID: "" }))))).toBe("ok")
    })
})

describe("migration 0035 trusts the channels already saved, once, for their owners", () => {
    test("backfills each saved channel for its owner only and ignores values that are not channel IDs", async () => {
        const alice = await player()
        const bob = await player()
        const first = (await alice.api.accounts.create(newAccount())).id
        const second = (await bob.api.accounts.create(newAccount())).id
        await api.db.update(users).set({ discordStatusChannel: "444444444444444444" }).where(eq(users.id, alice.id))
        await api.db.update(users).set({ discordStatusChannel: "not a channel" }).where(eq(users.id, bob.id))
        await api.db.insert(pluginSettings).values([
            { accountId: first, pluginKey: "chat", enabled: true, options: { channelID: CHANNEL, stormChannelID: OTHER } },
            { accountId: second, pluginKey: "chat", enabled: true, options: { channelID: CHANNEL, stormChannelID: "12345" } },
        ])
        await api.db.delete(discordVerifiedChannels)

        for (const statement of readFileSync(MIGRATION, "utf8").split("--> statement-breakpoint"))
            if (/^\s*INSERT/m.test(statement))
                await api.db.execute(sql.raw(statement))

        const verified = async (userId: string) => (await api.db.select().from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, userId))).map(r => `${r.channelId}:${r.source}`).sort()
        expect(await verified(alice.id)).toEqual([`${CHANNEL}:migration`, `${OTHER}:migration`, "444444444444444444:migration"])
        expect(await verified(bob.id)).toEqual([`${CHANNEL}:migration`])
    })
})
