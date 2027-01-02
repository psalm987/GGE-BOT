import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import { and, asc, eq, sql } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, test, vi } from "vitest"
import { UserEvent, userChannel, type FeedAction, type PluginCatalogEntry, type Schedule, type StoreRequest } from "@gge/contracts"
import { generateSealKeyPair, openSealed, sealFor } from "@gge/crypto"
import { appSettings, banReports, botLogs, botProblems, botRuns, botStatus, centrifugoOutbox, createDb, gameAccounts, gameLoginHash, gameSignIns, licences, loginHolds, notifications, openStoreRequest, pluginSettings, readSharedShopList, readStoreRequest, servers, users, wheelPrizes, type Db, type GameLogin } from "@gge/db"
import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { createActionFeed } from "../src/action-feed.ts"
import { DiscordHub } from "../src/discord-hub.ts"
import { GgeTracker } from "../src/gge-tracker.ts"
import { humanizeFor, parseEnv, workerConfig } from "../src/env.ts"
import { edgeDelayMs, loadSpecs } from "../src/specs.ts"
import { StoreDesk } from "../src/store-desk.ts"
import { createStore, type LoginHold } from "../src/store.ts"
import { LOGIN_NOT_SAVED, type StatusEvent } from "../src/discord-status.ts"
import { Supervisor, type WorkerLike } from "../src/supervisor.ts"
import { FakeDiscord, verifiedEverywhere } from "./fixtures/fake-discord.ts"

const fakeBot = fileURLToPath(new URL("./fixtures/fake-bot.mjs", import.meta.url))
const keys = generateSealKeyPair()
const catalog: PluginCatalogEntry[] = [
    { key: "attack", force: true, hidden: false, options: [{ type: "Text", key: "attackDelaySeconds", default: "4" }] },
    { key: "feast", force: false, hidden: false, options: [{ type: "Checkbox", key: "useCoins", default: false }] },
    { key: "blade", force: false, hidden: false, options: [], eventOnly: 4 },
]
const registry: PluginRegistry = { catalog, filenames: new Map([["attack", "plugins/attack/attack"], ["feast", "plugins/feast"], ["blade", "plugins/blade"]]) }

let db: Db
let ownerId: string
let supervisor: Supervisor
let spawned: Record<string, unknown>[]
/** When each worker in `spawned` was created. */
let spawnedAt: number[]
let store: ReturnType<typeof createStore>
let metricBatches: unknown[]

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values([
        { id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" },
        { id: 27, label: "India 2", wsHost: "in2.test", zone: "EmpireEx_27" },
    ]).onConflictDoNothing()
})
afterAll(() => db.$pool.end())

beforeEach(async () => {
    // Each test has its own owner and account names, so nothing needs a table-wide truncate.
    const [owner] = await db.insert(users).values({ username: `owner-${Math.random().toString(36).slice(2)}`, passwordHash: "x", maxBots: 50 }).returning()
    ownerId = owner!.id
    store = createStore(db, { flushMs: 20 })
    metricBatches = []
    supervisor = makeSupervisor()
})

function makeSupervisor(overrides: Partial<ConstructorParameters<typeof Supervisor>[0]> = {}) {
    const mine: Record<string, unknown>[] = []
    const times: number[] = []
    spawned = mine
    spawnedAt = times
    return new Supervisor({
        spawn: workerData => {
            mine.push(workerData)
            times.push(Date.now())
            return new Worker(fakeBot, { workerData })
        },
        store,
        openSealed: sealed => openSealed(keys.privateKey, sealed),
        renderLog: parts => Array.isArray(parts) ? parts.join("") : String(parts),
        ggeConfig: { exitOnFatal: true },
        startGapMs: 50,
        maxAccounts: 10,
        backoff: { baseMs: 100, maxMs: 1000 },
        eventTimeoutMs: 2000,
        logger: { warn() {}, error() {} },
        onMetrics: batch => metricBatches.push(batch),
        ...overrides,
        // Most tests restart a bot within milliseconds, and some freeze the clock, so the gap between logins is off unless a test sets it.
        waits: { loginGapMs: 0, ...overrides.waits },
    })
}

afterEach(async () => {
    await supervisor.stopAll("deploy")
    await store.flush()
    await db.delete(users).where(eq(users.id, ownerId))
})

async function addAccount(name: string, { running = true, externalEvent = false, serverId = 26, schedule = null as Schedule | null } = {}) {
    const [account] = await db.insert(gameAccounts).values({
        ownerId, name, serverId, externalEvent, schedule,
        passwordSealed: sealFor(keys.publicKey, `pw-${name}`),
        desiredState: running ? "running" : "stopped",
    }).returning()
    return account!.id
}

const reconcile = async () => supervisor.reconcile(await loadSpecs(db, registry))

async function until<T>(check: () => Promise<T> | T, ms = 5000): Promise<T> {
    const deadline = Date.now() + ms
    for (;;) {
        const value = await check()
        if (value)
            return value
        if (Date.now() > deadline)
            throw new Error("condition not met in time")
        await new Promise(r => setTimeout(r, 20))
    }
}

const status = async (id: string) => (await db.select().from(botStatus).where(eq(botStatus.accountId, id)))[0]
const runs = (id: string) => db.select().from(botRuns).where(eq(botRuns.accountId, id)).orderBy(asc(botRuns.id))
const logs = async (id: string) => (await db.select().from(botLogs).where(eq(botLogs.accountId, id)).orderBy(asc(botLogs.id))).map(l => l.message)
const desired = async (id: string) => (await db.select().from(gameAccounts).where(eq(gameAccounts.id, id)))[0]?.desiredState

const notified = (id: string) => db.select().from(notifications).where(eq(notifications.accountId, id)).orderBy(asc(notifications.id))
/** The notification events Centrifugo would deliver to this test's owner. */
async function notificationEvents() {
    const rows = await db.select().from(centrifugoOutbox)
        .where(sql`${centrifugoOutbox.payload}->>'channel' = ${userChannel(ownerId)}`).orderBy(asc(centrifugoOutbox.id))
    return rows.map(r => UserEvent.parse((r.payload as { data: unknown }).data)).flatMap(e => e.kind === "notification" ? [e.notification] : [])
}

describe("plugin states", () => {
    test("a valid plugin report reaches the store, an invalid one is dropped with one warning", async () => {
        const warnings: unknown[][] = []
        const reports: unknown[][] = []
        const record = store.setPluginState.bind(store)
        supervisor = makeSupervisor({
            logger: { warn: (...args) => void warnings.push(args), error() {} },
            store: Object.assign(Object.create(store), { setPluginState: (...args: Parameters<typeof record>) => (reports.push(args), record(...args)) }),
        })
        const id = await addAccount("pstatus-a")
        await reconcile()

        const state = { state: "running", reasonKey: "statusAttacksToday", params: { used: 3, limit: 10 } }
        await until(() => reports.length)
        await until(async () => (await status(id))?.actualState === "running")
        // The report's write isn't awaited by the worker's message handler, so a loaded machine can read before it lands.
        await until(async () => Object.keys((await status(id))?.pluginStates ?? {}).length > 0)
        expect(reports).toEqual([[id, "attack", state]])
        expect((await status(id))!.pluginStates).toEqual({ attack: state })
        expect(warnings).toHaveLength(1)
    })
})

describe("notices from a running bot", () => {
    test("a valid notice notifies the owner once per key, and one the bot may not raise is dropped with a warning", async () => {
        const warnings: unknown[][] = []
        supervisor = makeSupervisor({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("notify-a")
        await reconcile()

        await until(async () => (await notified(id)).length === 1 && warnings.length === 1)
        await until(async () => (await status(id))?.actualState === "running")
        const [row] = await notified(id)
        expect(row).toMatchObject({ kind: "incoming_attack", emailState: "pending", data: { accountName: "notify-a", serverLabel: expect.any(String), attacker: "Raider", castle: "Keep" } })
        expect(await notified(id)).toHaveLength(1)
        expect(warnings[0]).toEqual(["dropped an invalid notice", id])
    })
})

describe("game refusals", () => {
    test("each one reaches the account's problems, repeats counted as one, and a malformed one is dropped with a warning", async () => {
        const warnings: unknown[][] = []
        supervisor = makeSupervisor({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("refusal-a")
        await reconcile()

        await until(async () => (await db.select().from(botProblems).where(eq(botProblems.accountId, id)))[0]?.count === 2)
        expect(await db.select({ plugin: botProblems.plugin, command: botProblems.command, error: botProblems.error }).from(botProblems).where(eq(botProblems.accountId, id)))
            .toEqual([{ plugin: "attackKhan", command: "cra", error: "LORD_IS_USED" }])
        expect(warnings).toEqual([["dropped an invalid game refusal", id]])
    })
})

describe("wheel spins", () => {
    test("each one's prizes are kept for the account, and a malformed one is dropped with a warning", async () => {
        const warnings: unknown[][] = []
        supervisor = makeSupervisor({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("wheel-a")
        await reconcile()

        const won = () => db.select().from(wheelPrizes).where(eq(wheelPrizes.accountId, id))
        await until(async () => (await won()).length === 1 && warnings.length === 1)
        expect(await won()).toMatchObject([{ wheel: "affluence", day: "2027-01-15", prize: "currency:SLWT", wins: 1, amount: 2, tickets: 1 }])
        expect(warnings).toEqual([["dropped an invalid wheel spin", id]])
    })
})

describe("the live map's feed", () => {
    test("links each action to the next line its script logs and a refusal to the line it came with, adds them to what earlier runs left, and drops a malformed one with a warning", async () => {
        const warnings: unknown[][] = []
        const actionFeed = createActionFeed({ write: (accountId, actions) => store.setActions(accountId, actions), beforeWrite: () => store.flush() })
        supervisor = makeSupervisor({ actionFeed, logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("actions-a")
        const earlier: FeedAction = { kind: "gatesBought", tag: "autoStation", at: 1_700_000_000_000, dryRun: false, castle: "Keep", rubies: 450, log: { id: 1, tag: "autoStation" } }
        await db.insert(botStatus).values({ accountId: id, actions: [earlier] })
        await reconcile()

        const saved = await until(async () => {
            const actions = (await status(id))?.actions as FeedAction[] | null
            return actions?.length === 3 && actions.every(action => action.log) ? actions : undefined
        })
        const lineId = async (message: string) => (await db.select().from(botLogs).where(and(eq(botLogs.accountId, id), eq(botLogs.message, message))))[0]!.id
        expect(saved!.map(action => [action.kind, action.log])).toEqual([
            ["refused", { id: await lineId("[12:00] [ggeBot] craLORD_IS_USED"), tag: "ggeBot" }],
            ["recalled", { id: await lineId("[12:00] [autoStation] stationRecalledKeep"), tag: "autoStation" }],
            ["gatesBought", earlier.log],
        ])
        expect(warnings).toEqual([["dropped an invalid action", id]])
    })
})

describe("session gains", () => {
    const sessionOf = async (id: string) => (await status(id))?.session as { startedAt: number; endedAt: number | null; coins: number; eventPoints: Record<string, number> } | null | undefined

    test("count rises across a reconnect in one session, end when the player stops the bot, and start again from nothing", async () => {
        const id = await addAccount("gainscrash-a")
        await reconcile()
        const first = (await until(async () => {
            const session = await sessionOf(id)
            return spawned.length >= 2 && session?.coins === 1_000 ? session : undefined
        }))!
        expect(first).toMatchObject({ endedAt: null, eventPoints: { "72": 300 } })

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcile()
        const ended = await until(async () => (await sessionOf(id))?.endedAt ? await sessionOf(id) : undefined)
        expect(ended).toMatchObject({ startedAt: first.startedAt, coins: 1_000 })

        await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
        await reconcile()
        const next = await until(async () => {
            const session = await sessionOf(id)
            return session && session.startedAt !== first.startedAt && session.coins === 500 ? session : undefined
        })
        expect(next).toMatchObject({ endedAt: null })
    })
})

describe("plugin memory", () => {
    test("a plugin's memory reaches the next run, and a write for a plugin the bot didn't load or without a key is dropped with a warning", async () => {
        const warnings: unknown[][] = []
        supervisor = makeSupervisor({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("memory-a")
        await reconcile()
        await until(async () => (await store.pluginMemory(id)).attack?.runs === 1 && warnings.length === 2)

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcile()
        await until(async () => (await status(id))?.actualState === "stopped")
        await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
        await reconcile()

        await until(async () => (await store.pluginMemory(id)).attack?.runs === 2)
        expect(spawned.map(d => d.pluginMemory)).toEqual([{}, { attack: { runs: 1 } }])
        expect(await store.pluginMemory(id)).toEqual({ attack: { runs: 2 } })
        expect(warnings.slice(0, 2)).toEqual([["dropped an invalid plugin memory write", id], ["dropped an invalid plugin memory write", id]])
    })
})

describe("event plugins that finish", () => {
    test("one that says it is done is switched off in the saved settings and its owner told once, and the bot runs on without a new login", async () => {
        const warnings: unknown[][] = []
        supervisor = makeSupervisor({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("finish-a")
        await db.insert(pluginSettings).values([
            { accountId: id, pluginKey: "blade", enabled: true, options: {} },
            { accountId: id, pluginKey: "feast", enabled: true, options: {} },
        ])
        await reconcile()
        const enabled = async (key: string) => (await db.select().from(pluginSettings).where(eq(pluginSettings.accountId, id))).find(s => s.pluginKey === key)?.enabled

        await until(async () => (await enabled("blade")) === false && warnings.length === 1)
        expect(spawned[0]!.plugins).toMatchObject({ blade: { state: true, filename: "plugins/blade", eventOnly: 4 } })
        await until(async () => (await notified(id)).length === 1)
        expect(await notified(id)).toMatchObject([{ kind: "plugin_finished", data: { accountName: "finish-a", plugin: "blade", reason: "eventOver" } }])
        expect(await enabled("feast"), "a plugin that isn't event-only can't switch itself off").toBe(true)
        expect(warnings[0]).toEqual(["dropped a PluginFinished from a plugin that isn't event-only", id])

        await reconcile()
        await new Promise(r => setTimeout(r, 200))
        expect(spawned).toHaveLength(1)
        expect((await status(id))?.actualState).toBe("running")

        await db.update(pluginSettings).set({ enabled: true }).where(eq(pluginSettings.accountId, id))
        await reconcile()
        await until(() => spawned.length === 2)
        expect(spawned[1]!.plugins).toHaveProperty("blade")
    })
})

describe("starting and stopping", () => {
    test("a bot starts with the wheel spins its last status report counted, so the day's spin limit carries on", async () => {
        const a = await addAccount("ok-wheel")
        const b = await addAccount("ok-nowheel")
        const wheelSpins = { day: 20_413, count: 7 }
        await db.insert(botStatus).values({ accountId: a, actualState: "stopped", resources: { level: 70, wheelSpins } })
        await reconcile()

        await until(async () => (await status(a))?.actualState === "running" && (await status(b))?.actualState === "running")
        const data = (name: string) => spawned.find(d => d.name === name)!
        expect(data("ok-wheel").wheelSpins).toEqual(wheelSpins)
        expect(data("ok-nowheel")).not.toHaveProperty("wheelSpins")
    })

    test("starts every wanted account with its decrypted password and plugins, one login at a time", async () => {
        const a = await addAccount("ok-a")
        const b = await addAccount("ok-b")
        await addAccount("ok-idle", { running: false })
        await reconcile()

        await until(async () => (await status(a))?.actualState === "running" && (await status(b))?.actualState === "running")
        expect(spawned.map(d => d.name)).toEqual(["ok-a", "ok-b"])
        expect(spawned[0]).toMatchObject({ gameURL: "in1.test", gameServer: "EmpireEx_26", plugins: { attack: { state: true, attackDelaySeconds: "4", filename: "plugins/attack/attack" } } })
        expect(await until(async () => (await logs(a)).includes("password ok") && logs(a))).not.toContain("password WRONG")
        expect((await runs(a))).toHaveLength(1)
        expect(metricBatches).toContainEqual({ counters: [["bot_messages_total", { direction: "out", command: "lli" }, 1]], observations: [] })
    })

    test("each worker gets the humanize flags of its own account", async () => {
        const chosen = await addAccount("ok-chosen")
        const other = await addAccount("ok-other")
        const env = parseEnv({ DATABASE_URL: "postgres://x", SEAL_PRIVATE_KEY: "k", BOT_HUMANIZE: "pin_jitter,map_grid", BOT_HUMANIZE_ACCOUNTS: chosen })
        supervisor = makeSupervisor({ humanizeFor: humanizeFor(env) })
        await reconcile()
        await until(async () => (await status(chosen))?.actualState === "running" && (await status(other))?.actualState === "running")

        const humanize = (name: string) => (spawned.find(d => d.name === name)!.ggeConfig as { humanize: unknown }).humanize
        expect(humanize("ok-chosen")).toEqual({ pin_jitter: true, measured_timing: false, lognormal_delays: false, map_grid: true, nch: false, login_sequence: false, attack_dialog: false })
        expect(humanize("ok-other")).toEqual({ pin_jitter: false, measured_timing: false, lognormal_delays: false, map_grid: false, nch: false, login_sequence: false, attack_dialog: false })
        expect(spawned[0]!.ggeConfig).toMatchObject({ exitOnFatal: true })
    })

    test("stopping in the database stops the worker and closes its run", async () => {
        const id = await addAccount("ok-stop")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcile()

        await until(async () => (await status(id))?.actualState === "stopped")
        expect((await runs(id)).map(r => r.endReason)).toEqual(["stopped"])
        expect(supervisor.running).toBe(0)
    })

    test("deleting a running account stops its worker without errors", async () => {
        const id = await addAccount("ok-delete")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.delete(gameAccounts).where(eq(gameAccounts.id, id))
        await reconcile()

        await until(() => supervisor.running === 0)
        expect(supervisor.bots.size).toBe(0)
    })

    test("a disabled owner's bots stop", async () => {
        const id = await addAccount("ok-owner")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.update(users).set({ status: "disabled" }).where(eq(users.id, ownerId))
        await reconcile()
        await until(async () => (await status(id))?.actualState === "stopped")
    })

    test("accounts past the capacity limit are not started and say why", async () => {
        supervisor = makeSupervisor({ maxAccounts: 1 })
        const first = await addAccount("ok-first")
        const second = await addAccount("ok-second")
        await reconcile()
        await until(async () => (await status(first))?.actualState === "running")
        expect(await status(second)).toMatchObject({ actualState: "error", lastError: "The runner is at capacity" })
    })

    test("the capacity status is written once, and the account starts when room frees up", async () => {
        const capacityWrites: string[] = []
        const setStatus = store.setStatus
        supervisor = makeSupervisor({
            maxAccounts: 1,
            store: { ...store, setStatus: (id, patch) => {
                if (patch.lastError === "The runner is at capacity")
                    capacityWrites.push(id)
                return setStatus(id, patch)
            } },
        })
        const first = await addAccount("ok-room")
        const second = await addAccount("ok-waiting")
        await reconcile()
        await until(async () => (await status(first))?.actualState === "running")
        await reconcile()
        await reconcile()
        expect(capacityWrites).toEqual([second])

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, first))
        await reconcile()
        await until(async () => (await status(second))?.actualState === "running")
    })

    test("after stopAll a late reconcile starts nothing", async () => {
        await addAccount("ok-late")
        await supervisor.stopAll("runner_lost")
        await reconcile()
        await new Promise(r => setTimeout(r, 200))
        expect(spawned).toHaveLength(0)
    })
})

describe("gge-tracker timetables", () => {
    const consentEntry: PluginCatalogEntry = { key: "ggeTracker", force: true, hidden: false, options: [
        { type: "Checkbox", key: "useTimetables", default: false },
        { type: "Checkbox", key: "includePlayerName", default: false, showWhen: { key: "useTimetables", in: [1] } },
    ] }
    const withConsent: PluginRegistry = { catalog: [...catalog, consentEntry], filenames: new Map([...registry.filenames, ["ggeTracker", "plugins/ggeTracker"]]) }
    const fixture = (name: string) => readFileSync(new URL(`./fixtures/gge-tracker/${name}`, import.meta.url), "utf8")

    /** A runner whose tracker reads the recorded site, with each URL it asked for in `urls`. */
    function trackerRunner() {
        const urls: string[] = []
        const fetch = (async (input: string | URL | Request) => {
            const url = String(input)
            urls.push(url)
            const file = url.includes("servers/catalog") ? "catalog.xml" : url.includes("dungeons") ? "dungeons-in1-k1.json" : "storm-forts-in1.json"
            return new Response(fixture(file))
        }) as typeof globalThis.fetch
        const ggeTracker = new GgeTracker({ fetch, serverNames: id => id === 26 ? { locaId: "generic_country_IN", instanceName: "1" } : undefined, logger: { warn() {} }, pageGapMs: 0 })
        supervisor = makeSupervisor({ ggeTracker })
        return urls
    }
    async function consent(id: string, options: Record<string, boolean> | null) {
        if (options)
            await db.insert(pluginSettings).values({ accountId: id, pluginKey: "ggeTracker", enabled: true, options })
    }
    const replies = async (id: string) => (await logs(id)).filter(line => line.startsWith("tracker reply")).sort()

    test("a worker's request is answered by the runner, from one fetch shared by the accounts on the server", async () => {
        const urls = trackerRunner()
        const a = await addAccount("tracker-a")
        const b = await addAccount("tracker-b")
        await consent(a, { useTimetables: true })
        await consent(b, { useTimetables: true })
        supervisor.reconcile(await loadSpecs(db, withConsent))
        for (const id of [a, b])
            expect(await until(async () => (await replies(id)).length === 2 && replies(id))).toEqual(["tracker reply 1 fortresses IN1", "tracker reply 2 stormForts IN1"])
        expect(urls.filter(url => url.includes("dungeons"))).toHaveLength(1)
        expect(urls.filter(url => url.includes("storms/forts"))).toHaveLength(1)
    })

    test("with the box off the worker is told so and no request leaves the runner", async () => {
        const urls = trackerRunner()
        const never = await addAccount("tracker-never")
        const unticked = await addAccount("tracker-unticked")
        await consent(unticked, { useTimetables: false, includePlayerName: true })
        supervisor.reconcile(await loadSpecs(db, withConsent))
        for (const id of [never, unticked])
            expect(await until(async () => (await replies(id)).length === 2 && replies(id))).toEqual(["tracker reply 1 off", "tracker reply 2 off"])
        expect(urls).toEqual([])
    })

    test("the player's name goes to the site only when the second box is ticked", async () => {
        const urls = trackerRunner()
        const quiet = await addAccount("tracker-quiet")
        await consent(quiet, { useTimetables: true })
        supervisor.reconcile(await loadSpecs(db, withConsent))
        await until(async () => (await replies(quiet)).length === 2)
        expect(urls.length).toBeGreaterThan(0)
        expect(urls.filter(url => url.includes("filterByPlayerName") || url.includes("tracker-quiet"))).toEqual([])

        const named = await addAccount("tracker-named")
        await consent(named, { useTimetables: true, includePlayerName: true })
        supervisor.reconcile(await loadSpecs(db, withConsent))
        await until(async () => (await replies(named)).length === 2)
        expect(urls.filter(url => url.includes("filterByPlayerName"))).toEqual([expect.stringContaining("filterByPlayerName=tracker-named")])
    })
})

describe("Discord", () => {
    const quiet = { log() {}, warn() {}, error() {} }

    test("a worker's Discord request is carried out by the runner's client, and the answer goes back to that worker", async () => {
        const client = new FakeDiscord()
        client.channel("1")
        const hub = new DiscordHub({ ownership: verifiedEverywhere, token: "secret-token", createClient: () => client, logger: quiet })
        hub.start()
        supervisor = makeSupervisor({ discord: hub, ggeConfig: workerConfig(parseEnv({ DATABASE_URL: "postgres://x", SEAL_PRIVATE_KEY: "k", DISCORD_TOKEN: "secret-token" })) })
        const a = await addAccount("discord-a")
        const b = await addAccount("discord-b")
        await reconcile()

        await until(async () => (await logs(a)).includes("discord reply true hello from discord-a"))
        await until(async () => (await logs(b)).includes("discord reply true hello from discord-b"))
        expect((await logs(a)).filter(l => l.startsWith("discord reply"))).toHaveLength(1)
        expect(client.channel("1").log.map(m => m.content).sort()).toEqual(["hello from discord-a", "hello from discord-b"])
        expect(client.logins).toEqual(["secret-token"])

        expect(spawned).toHaveLength(2)
        expect(spawned[0]!.ggeConfig).toMatchObject({ discordHub: true })
        expect(JSON.stringify(spawned)).not.toContain("secret-token")
        await hub.stop()
    })

    test("a stopped worker no longer hears the channels it subscribed to", async () => {
        const client = new FakeDiscord()
        const hub = new DiscordHub({ ownership: verifiedEverywhere, token: "t", createClient: () => client, logger: quiet })
        hub.start()
        const heard: unknown[] = []
        supervisor = makeSupervisor({
            discord: hub,
            spawn: workerData => {
                const worker = new Worker(fakeBot, { workerData })
                const post = worker.postMessage.bind(worker)
                worker.postMessage = (message: unknown) => {
                    if ((message as [number, { event?: string }])[1]?.event)
                        heard.push(message)
                    post(message)
                }
                // The fake bot never subscribes, so the test does it on the worker's behalf.
                hub.request(worker, ownerId, { id: 99, op: "subscribe", args: { channelIds: ["1"] } })
                return worker
            },
        })
        const id = await addAccount("discord-sub")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        client.channel("1").receive("while running")
        expect(heard).toHaveLength(1)

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcile()
        await until(async () => (await status(id))?.actualState === "stopped")
        client.channel("1").receive("after the stop")

        expect(heard).toHaveLength(1)
        await hub.stop()
    })
})

describe("settings changes", () => {
    test("changed options are pushed into the running worker without a new login", async () => {
        const id = await addAccount("ok-opts")
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.update(pluginSettings).set({ options: { useCoins: true } }).where(eq(pluginSettings.accountId, id))
        await reconcile()

        await until(async () => (await logs(id)).some(l => l.includes('"useCoins":true')))
        expect(spawned).toHaveLength(1)
    })

    test("disabling a plugin restarts the bot so it stops", async () => {
        const id = await addAccount("ok-disable")
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.update(pluginSettings).set({ enabled: false }).where(eq(pluginSettings.accountId, id))
        await reconcile()

        await until(() => spawned.length === 2)
        expect(spawned[1]!.plugins).not.toHaveProperty("feast")
    })

    test("enabling a plugin restarts the bot so it loads", async () => {
        const id = await addAccount("ok-enable")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()

        await until(() => spawned.length === 2)
        expect(spawned[1]!.plugins).toHaveProperty("feast")
        await until(async () => (await runs(id)).length === 2 && (await runs(id))[0]!.endReason === "restart")
    })

    test("a new password while the start reads the account's data starts the bot with the new password only", async () => {
        let reads = 0
        const slowStore = Object.assign(Object.create(store), {
            session: async (accountId: string) => {
                reads++
                await new Promise(r => setTimeout(r, 300))
                return store.session(accountId)
            },
        })
        supervisor = makeSupervisor({ store: slowStore })
        const id = await addAccount("ok-repassworded")
        await reconcile()
        await until(() => reads === 1)
        await db.update(gameAccounts).set({ passwordSealed: sealFor(keys.publicKey, "pw-changed") }).where(eq(gameAccounts.id, id))
        await reconcile()

        await until(async () => (await status(id))?.actualState === "running")
        expect(spawned.map(data => data.pass)).toEqual(["pw-changed"])
    })
})

describe("when a bot ends on its own", () => {
    test("an unexpected exit is retried with backoff and each attempt is a run", async () => {
        const id = await addAccount("crash-loop")
        await reconcile()
        await until(async () => (await runs(id)).filter(r => r.endReason === "crash").length >= 2)
        // The run closes before the status is written, so wait for the status too.
        await until(async () => /stopped unexpectedly; retrying in \d+s/.test((await status(id))?.lastError ?? ""))
    })

    test("a worker that runs out of memory is recorded as such and retried", async () => {
        supervisor = makeSupervisor({
            spawn: workerData => new Worker(fakeBot, { workerData, resourceLimits: { maxOldGenerationSizeMb: 16 } }),
        })
        const id = await addAccount("oom-x")
        await reconcile()
        await until(async () => (await runs(id)).some(r => r.endReason === "error" && r.error === "The bot ran out of memory"), 10_000)
        await until(async () => (await status(id))?.lastError?.startsWith("The bot ran out of memory; retrying in"))
    })

    test("a fatal error is recorded and retried", async () => {
        const id = await addAccount("fatal-x")
        await reconcile()
        await until(async () => (await runs(id)).some(r => r.endReason === "error" && r.error === "tooManyImportantErrors"))
    })

    test("a rejected password stops the account until its owner acts", async () => {
        const id = await addAccount("authfail-x")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "auth_failed")
        await until(async () => (await desired(id)) === "stopped")
        await new Promise(r => setTimeout(r, 400))
        expect(spawned.map(d => d.name)).toEqual(["authfail-x"])
        expect((await runs(id)).map(r => r.endReason)).toEqual(["auth_failed"])
    })

    test("a rejected password notifies the owner once, naming the account", async () => {
        const id = await addAccount("authfail-note")
        await reconcile()
        await until(async () => (await notified(id)).length)
        await until(async () => (await runs(id))[0]?.endedAt)

        const [run] = await runs(id)
        expect(await notified(id)).toMatchObject([{
            userId: ownerId, kind: "auth_failed", dedupKey: `auth_failed:${id}:${run!.id}`, readAt: null, emailState: "pending",
            data: { accountName: "authfail-note", serverLabel: "India 1", lastError: "INVALID_PASSWORD" },
        }])
        expect(await notificationEvents()).toMatchObject([{ kind: "auth_failed", accountId: id, data: { accountName: "authfail-note" } }])
        expect((await status(id))?.actualState).toBe("auth_failed")
        expect(await desired(id)).toBe("stopped")
    })

    test("a ban notifies the owner with when it ends", async () => {
        const id = await addAccount("banned-note")
        await reconcile()
        await until(async () => (await notified(id)).length)

        expect(await notified(id)).toMatchObject([{ kind: "banned", data: { accountName: "banned-note", serverLabel: "India 1", bannedUntil: "2030-01-01T00:00:00.000Z" } }])
        expect(await notificationEvents()).toMatchObject([{ kind: "banned", accountId: id }])
        expect((await status(id))?.actualState).toBe("banned")
        expect(await desired(id)).toBe("stopped")
    })

    test("a worker that reports its ban twice notifies the owner once", async () => {
        // A real worker's second message can be lost to terminate(), so this one is scripted to deliver both.
        const worker = new EventEmitter() as EventEmitter & WorkerLike
        worker.postMessage = () => {}
        worker.terminate = async () => { worker.emit("exit", 1); return 1 }
        const reports: string[] = []
        supervisor = makeSupervisor({
            spawn: () => worker,
            store: { ...store, endAccount: (accountId, ending) => { reports.push(accountId); return store.endAccount(accountId, ending) } },
        })
        const id = await addAccount("banned-twice")
        await reconcile()
        await until(() => supervisor.running === 1)
        const ban = [20, { state: "banned", reason: "IS_BANNED" }]
        worker.emit("message", ban)
        worker.emit("message", ban)
        await supervisor.stopAll("deploy")

        expect(reports).toEqual([id, id])
        expect(await notified(id)).toHaveLength(1)
        expect(await notificationEvents()).toHaveLength(1)
        expect((await runs(id)).map(r => r.endReason)).toEqual(["banned"])
    })

    test("a ban saves what the bot was running", async () => {
        supervisor = makeSupervisor({ runnerVersion: "9.9.9", humanizeFor: () => ({ login_sequence: true }) })
        const id = await addAccount("banned-report")
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: { useCoins: true } })
        await reconcile()
        const report = await until(async () => (await db.select().from(banReports).where(eq(banReports.accountId, id)))[0])

        expect(report).toMatchObject({ runId: (await runs(id))[0]!.id, bannedUntil: new Date("2030-01-01T00:00:00Z"), lastPlayedAt: null })
        expect(report!.snapshot).toMatchObject({ reason: "IS_BANNED", runnerVersion: "9.9.9", humanize: { login_sequence: true }, plugins: { feast: { useCoins: true } } })
    })

    test("a report that can't be saved is logged, and the account is still banned and its owner told", async () => {
        const errors: unknown[][] = []
        supervisor = makeSupervisor({
            logger: { warn() {}, error: (...args) => void errors.push(args) },
            store: { ...store, recordBan: async () => { throw new Error("disk full") } },
        })
        const id = await addAccount("banned-unsaved")
        await reconcile()
        await until(async () => (await notified(id)).length)
        await until(async () => (await runs(id))[0]?.endReason === "banned")

        expect((await status(id))?.actualState).toBe("banned")
        expect(await desired(id)).toBe("stopped")
        expect(errors.flat().map(String)).toContain("Error: disk full")
    })

    test("a Store request reaches the account's worker, its answer comes back, and a worker that exits loses what it held", async () => {
        const posted: unknown[] = []
        const worker = new EventEmitter() as EventEmitter & WorkerLike
        worker.postMessage = message => { posted.push(message) }
        worker.terminate = async () => { worker.emit("exit", 1); return 1 }
        const storeDesk: StoreDesk = new StoreDesk({ db, workerOf: accountId => supervisor.workerOf(accountId), shopData: () => undefined })
        supervisor = makeSupervisor({ spawn: () => worker, storeDesk })
        const id = await addAccount("store-relay")
        await reconcile()
        await until(() => supervisor.running === 1)
        const ask = async (request: StoreRequest) => {
            const requestId = randomUUID()
            await openStoreRequest(db, { id: requestId, userId: ownerId, accountId: id, request })
            await storeDesk.take(requestId)
            return requestId
        }
        const shop = { id: "armourer" as const, tabs: [], services: [] }

        const read = await ask({ kind: "read", shop: "armourer" })
        expect(posted).toContainEqual([33, { id: read, request: { kind: "read", shop: "armourer" } }])
        worker.emit("message", [33, { id: read, answer: { kind: "read", shop } }])
        await storeDesk.flush()
        expect((await readStoreRequest(db, read))?.outcome).toEqual({ end: "answered", answer: { kind: "read", shop } })

        const held = await ask({ kind: "buy", shop: "armourer", tab: "coins", pid: 28, quantity: 1, expectedPrice: 220 })
        await supervisor.stopAll("deploy")
        await storeDesk.flush()
        expect((await readStoreRequest(db, held))?.outcome).toEqual({ end: "lost" })

        const afterStop = await ask({ kind: "read", shop: "armourer" })
        await storeDesk.flush()
        expect((await readStoreRequest(db, afterStop))?.outcome).toEqual({ end: "stopped" })
    })

    test("a worker's shop list is kept under its account's server", async () => {
        const worker = new EventEmitter() as EventEmitter & WorkerLike
        worker.postMessage = () => {}
        worker.terminate = async () => { worker.emit("exit", 1); return 1 }
        const storeDesk: StoreDesk = new StoreDesk({ db, workerOf: accountId => supervisor.workerOf(accountId), shopData: () => undefined })
        supervisor = makeSupervisor({ spawn: () => worker, storeDesk })
        const id = await addAccount("shop-lister")
        await reconcile()
        await until(() => supervisor.running === 1)

        const endsAt = Date.now() + 3 * 24 * 60 * 60_000
        worker.emit("message", [34, { eventId: 116, endsAt, entry: { PIDS: [3021, 3572] } }])
        await storeDesk.flush()
        expect((await readSharedShopList(db, id, 116))?.listed).toMatchObject({ entry: { PIDS: [3021, 3572] }, endsAt: new Date(endsAt) })
        await supervisor.stopAll("deploy")
    })

    test("the shutoff timer notifies the owner and leaves the status as a plain stop", async () => {
        const id = await addAccount("shutoff-note")
        await reconcile()
        await until(async () => (await notified(id)).length)
        await until(async () => (await status(id))?.actualState === "stopped")

        expect(await notified(id)).toMatchObject([{ kind: "shutoff", data: { accountName: "shutoff-note", serverLabel: "India 1" } }])
        expect(await notificationEvents()).toMatchObject([{ kind: "shutoff", accountId: id }])
        expect((await status(id))?.lastError).toBeNull()
        expect(await desired(id)).toBe("stopped")
    })

    test("a ban is stored with when it ends and is not retried", async () => {
        const id = await addAccount("banned-x")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "banned")
        expect((await status(id))?.bannedUntil?.toISOString()).toBe("2030-01-01T00:00:00.000Z")
        await until(async () => (await desired(id)) === "stopped")
        await new Promise(r => setTimeout(r, 400))
        expect(spawned).toHaveLength(1)
    })

    test("the shutoff timer stops the account", async () => {
        const id = await addAccount("shutoff-x")
        await reconcile()
        await until(async () => (await runs(id))[0]?.endReason === "shutoff")
        await until(async () => (await desired(id)) === "stopped")
        await until(async () => (await status(id))?.actualState === "stopped")
    })
})

describe("a bot that stops responding", () => {
    const quick = { liveness: { staleMs: 300 } }

    test("a silent worker is ended, its run recorded as stale, and it is started again", async () => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount("silent-x")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        expect(supervisor.checkLiveness()).toEqual([])

        await until(() => supervisor.checkLiveness().includes(id))
        await until(async () => (await runs(id))[0]?.endReason === "stale")
        expect((await runs(id))[0]!.error).toBe("The bot stopped responding")
        await until(async () => (await status(id))?.lastError?.startsWith("The bot stopped responding; retrying in"))
        await until(() => spawned.length === 2)
    })

    test("a worker whose event loop is blocked is killed and recorded as stale", async () => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount("hang-x")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await until(() => supervisor.checkLiveness().includes(id))
        await until(async () => (await runs(id))[0]?.endReason === "stale")
    })

    test("a worker that keeps sending heartbeats is left alone", async () => {
        supervisor = makeSupervisor(quick)
        const running = await addAccount("ok-beating")
        const loggingIn = await addAccount("login-slow")
        await reconcile()
        await until(async () => (await status(running))?.actualState === "running")
        await new Promise(r => setTimeout(r, 600))

        expect(supervisor.checkLiveness()).toEqual([])
        expect(supervisor.running).toBe(2)
        expect((await status(loggingIn))?.heartbeatAt).toBeNull()
    })

    test("a check that runs late ends nothing, because a busy runner can't tell who is silent", async () => {
        supervisor = makeSupervisor({ liveness: { staleMs: 300, intervalMs: 1000, maxLagMs: 500 } })
        const id = await addAccount("silent-lag")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        const t0 = Date.now()
        expect(supervisor.checkLiveness(t0)).toEqual([])

        expect(supervisor.checkLiveness(t0 + 1501)).toEqual([])
        expect(supervisor.running).toBe(1)
        expect(supervisor.checkLiveness(t0 + 1501 + 1500)).toEqual([id])
    })

    test("heartbeats from a running bot keep its last-seen time fresh without publishing a status event", async () => {
        const id = await addAccount("ok-seen")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        const statusEvents = async () => (await db.select().from(centrifugoOutbox)
            .where(sql`${centrifugoOutbox.payload}->'data'->>'kind' = 'status' and ${centrifugoOutbox.payload}->'data'->>'accountId' = ${id}`)).length
        const published = await statusEvents()
        const before = (await status(id))!.heartbeatAt!

        await until(async () => (await status(id))!.heartbeatAt!.getTime() > before.getTime() + 150)
        expect(await statusEvents()).toBe(published)
    })
})

describe("giving up on an account that can't start", () => {
    // The fatal fixture reports an in-game problem, whose real pause is half an hour.
    const quick = { backoff: { baseMs: 20, maxMs: 40 }, giveUp: { failures: 3, minAgeMs: 0 }, waits: { inGameMs: 20 } }
    /** For tests about the run of failures in a row, which the hourly reconnect cap would otherwise cut short. */
    const uncapped = { ...quick.waits, reconnectsPerWindow: 100 }
    const settle = () => new Promise(r => setTimeout(r, 500))

    test("after enough failed starts in a row the account is stopped and says why", async () => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount("crash-forever")
        await reconcile()

        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect((await status(id))?.lastError).toBe("Stopped after 3 failed starts in a row: The bot stopped unexpectedly")
        await until(async () => (await desired(id)) === "stopped")
        expect(supervisor.bots.size).toBe(0)
        await settle()
        expect(spawned).toHaveLength(3)
        expect((await runs(id)).map(r => r.endReason)).toEqual(["crash", "crash", "crash"])
    })

    test("giving up notifies the owner once, with how often it failed and the last reason", async () => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount("fatal-note")
        await reconcile()
        await until(async () => (await notified(id)).length)
        await settle()

        expect(await notified(id)).toMatchObject([{ kind: "crash_loop", data: { accountName: "fatal-note", serverLabel: "India 1", failures: 3, lastError: "tooManyImportantErrors" } }])
        expect(await notificationEvents()).toMatchObject([{ kind: "crash_loop", accountId: id }])
        expect((await status(id))?.actualState).toBe("crash_loop")
        expect(await desired(id)).toBe("stopped")
    })

    test("the last failure's reason is the one reported", async () => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount("fatal-forever")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect((await status(id))?.lastError).toBe("Stopped after 3 failed starts in a row: tooManyImportantErrors")
    })

    test("failures keep being retried until they have gone on for long enough", async () => {
        supervisor = makeSupervisor({ ...quick, giveUp: { failures: 2, minAgeMs: 700 }, waits: uncapped })
        const id = await addAccount("crash-young")
        await reconcile()
        const started = Date.now()

        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect(Date.now() - started).toBeGreaterThanOrEqual(700)
        expect((await runs(id)).length).toBeGreaterThan(2)
    })

    test.each([
        ["a rejected client version", "sysfail-x", "CLIENT_VERSION_REJECTED"],
        ["a dropped game connection", "netfail-x", "SOCKET_ERROR:1006"],
    ])("%s is no fault of the account and is retried forever", async (_, name, reason) => {
        supervisor = makeSupervisor(quick)
        const id = await addAccount(name)
        await reconcile()

        await until(async () => (await runs(id)).filter(r => r.error === reason).length >= 6)
        expect(await desired(id)).toBe("running")
        expect((await status(id))?.actualState).not.toBe("crash_loop")
    })

    test("a refused client version asks for the current build, and the next login carries it", async () => {
        const ggeConfig: Record<string, unknown> = { exitOnFatal: true, gameClientBuild: 1 }
        const versionRefused = vi.fn(() => { ggeConfig.gameClientBuild = 2 })
        supervisor = makeSupervisor({ ...quick, ggeConfig, versionRefused })
        await addAccount("sysfail-build")
        await addAccount("netfail-build")
        await reconcile()

        await until(() => spawned.filter(d => d.name === "sysfail-build").length >= 2)
        const builds = spawned.filter(d => d.name === "sysfail-build").map(d => (d.ggeConfig as typeof ggeConfig).gameClientBuild)
        expect(builds.slice(0, 2)).toEqual([1, 2])
        expect(versionRefused.mock.calls.length).toBeLessThanOrEqual(builds.length)
    })

    test("a run that lasts long enough clears the failures before it", async () => {
        // The crash fixture runs for at least 40 ms, so every run counts as stable.
        supervisor = makeSupervisor({ ...quick, stableMs: 20, waits: uncapped })
        const id = await addAccount("crash-stable")
        await reconcile()

        await until(async () => (await runs(id)).filter(r => r.endReason === "crash").length >= 6)
        expect(await desired(id)).toBe("running")
        expect((await status(id))?.actualState).not.toBe("crash_loop")
    })

    test("changing the account's login starts the count again", async () => {
        supervisor = makeSupervisor({ ...quick, giveUp: { failures: 4, minAgeMs: 0 } })
        const id = await addAccount("crash-edited")
        await reconcile()
        await until(async () => (await runs(id)).length >= 2)
        await db.update(gameAccounts).set({ passwordSealed: sealFor(keys.publicKey, "pw-crash-edited") }).where(eq(gameAccounts.id, id))
        await reconcile()

        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect((await runs(id)).filter(r => r.endReason === "crash").length).toBeGreaterThanOrEqual(5)
    })

    test("when most of the fleet is failing together nobody is given up on", async () => {
        supervisor = makeSupervisor({ ...quick, startGapMs: 5, giveUp: { failures: 3, minAgeMs: 0, outageMinBots: 3 } })
        const ids = await Promise.all(["crash-a", "crash-b", "crash-c"].map(name => addAccount(name)))
        await reconcile()

        await until(async () => (await Promise.all(ids.map(runs))).every(r => r.length >= 6), 15_000)
        for (const id of ids) {
            expect(await desired(id)).toBe("running")
            expect((await status(id))?.actualState).not.toBe("crash_loop")
        }
    })

    test("one failing account among healthy ones is still given up on", async () => {
        supervisor = makeSupervisor({ ...quick, giveUp: { failures: 3, minAgeMs: 0, outageMinBots: 1 } })
        const healthy = await Promise.all(["ok-a", "ok-b"].map(name => addAccount(name)))
        const broken = await addAccount("crash-alone")
        await reconcile()

        await until(async () => (await status(broken))?.actualState === "crash_loop")
        for (const id of healthy)
            expect((await status(id))?.actualState).toBe("running")
    })
})

describe("account safety", () => {
    const settle = (ms = 400) => new Promise(r => setTimeout(r, ms))
    const gaps = () => spawnedAt.slice(1).map((at, i) => at - spawnedAt[i]!)

    test("a kick by another login waits about five minutes, says so, and never counts toward giving up", async () => {
        supervisor = makeSupervisor({ giveUp: { failures: 1, minAgeMs: 0 } })
        const id = await addAccount("kicked-x")
        await reconcile()

        await until(async () => /another device/.test((await status(id))?.lastError ?? ""))
        const after = await status(id)
        expect(after?.actualState).toBe("starting")
        expect(after?.lastError).toMatch(/^Paused: you're playing on another device\. Back in [4-6] min$/)
        await settle()
        expect(spawned).toHaveLength(1)
        expect((await runs(id)).map(r => r.error)).toEqual(["KICKED"])
        expect(await desired(id)).toBe("running")
    })

    test("each kick within the hour waits longer, and kicks never reach the reconnect cap", async () => {
        supervisor = makeSupervisor({ giveUp: { failures: 2, minAgeMs: 0 }, waits: { kickedMs: 100, reconnectsPerWindow: 2 } })
        const id = await addAccount("kicked-often")
        await reconcile()

        await until(() => spawned.length >= 4, 8000)
        const [first, , third] = gaps()
        // 100, 200 then 400 ms, each within 20%.
        expect(third! - first!).toBeGreaterThanOrEqual(150)
        expect((await status(id))?.actualState).not.toBe("crash_loop")
        expect(await desired(id)).toBe("running")
    })

    test("an in-game problem pauses for about half an hour before reconnecting", async () => {
        const id = await addAccount("fatal-pause")
        await reconcile()

        await until(async () => /paused in the game/.test((await status(id))?.lastError ?? ""))
        const after = await status(id)
        expect(after?.actualState).toBe("error")
        expect(after?.lastError).toMatch(/^tooManyImportantErrors; paused in the game, reconnecting in (2[4-9]|3[0-6]) min$/)
        await settle()
        expect(spawned).toHaveLength(1)
    })

    test("more reconnects in an hour than the cap stop the account and say why", async () => {
        supervisor = makeSupervisor({ backoff: { baseMs: 20, maxMs: 40 }, giveUp: { failures: 100 }, waits: { reconnectsPerWindow: 3 } })
        const id = await addAccount("crash-capped")
        await reconcile()

        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect((await status(id))?.lastError).toBe("Stopped after 4 failures within an hour: The bot stopped unexpectedly")
        await until(async () => (await notified(id)).length)
        expect(await notified(id)).toMatchObject([{ kind: "crash_loop", data: { failures: 4, lastError: "The bot stopped unexpectedly" } }])
        await settle()
        expect(spawned).toHaveLength(4)
    })

    test("a fault that recurs after runs long enough to count as stable still reaches the cap", async () => {
        // The crash fixture runs for at least 40 ms, so every run counts as stable.
        supervisor = makeSupervisor({ backoff: { baseMs: 20, maxMs: 40 }, stableMs: 20, waits: { reconnectsPerWindow: 3 } })
        const id = await addAccount("crash-recurring")
        await reconcile()

        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect(spawned).toHaveLength(4)
    })

    test("logins of one account are at least the login gap apart, however soon a retry is due", async () => {
        supervisor = makeSupervisor({ backoff: { baseMs: 20, maxMs: 40 }, waits: { loginGapMs: 600, reconnectsPerWindow: 100 } })
        await addAccount("crash-gapped")
        await reconcile()

        await until(() => spawned.length >= 3, 5000)
        for (const gap of gaps())
            expect(gap).toBeGreaterThanOrEqual(595)
    })

    test("a slow save of the next login doesn't bring the next login closer than the login gap", async () => {
        let saves = 0
        supervisor = makeSupervisor({
            backoff: { baseMs: 20, maxMs: 40 },
            waits: { loginGapMs: 600, reconnectsPerWindow: 100 },
            store: Object.assign(Object.create(store), {
                holdLogin: async (...args: Parameters<typeof store.holdLogin>) => {
                    if (saves++ === 0)
                        await new Promise(r => setTimeout(r, 300))
                    return store.holdLogin(...args)
                },
            }),
        })
        await addAccount("crash-slow-save")
        await reconcile()

        await until(() => spawned.length >= 2, 5000)
        expect(gaps()[0]).toBeGreaterThanOrEqual(595)
    })

    test("a plugin toggle that restarts the bot also keeps the login gap", async () => {
        supervisor = makeSupervisor({ waits: { loginGapMs: 800 } })
        const id = await addAccount("ok-toggled")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")

        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        await until(async () => /at least a minute apart/.test((await status(id))?.lastError ?? ""))
        await until(() => spawned.length === 2)
        expect(gaps()[0]).toBeGreaterThanOrEqual(795)
    })

    test.each([
        ["a stop and start", async (id: string) => {
            await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
            await reconcile()
            await until(async () => (await status(id))?.actualState === "stopped")
            await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
            await reconcile()
        }],
        ["the worker dying", async (id: string) => void supervisor.bots.get(id)!.worker!.terminate()],
    ])("%s while a running bot waits out the game's login cooldown still waits it out", async (_, change) => {
        let heardAt: number | undefined
        supervisor = makeSupervisor({ status: { post: (_owner, _channelId, event) => {
            if (event.kind === "loginCooldown")
                heardAt ??= Date.now()
        } } })
        const id = await addAccount("coolprobe-running")
        await reconcile()
        await until(() => heardAt)
        await change(id)

        await until(() => spawned.length === 2, 3000)
        expect(spawnedAt[1]! - heardAt!).toBeGreaterThanOrEqual(990)
    })

    describe("game maintenance", () => {
        const soon = { afterMaintenanceMs: [100, 200] as [number, number], maintenanceRecheckMs: 100 }

        test("an account doesn't log in during maintenance, says until when, and logs in a little after it", async () => {
            const end = Date.now() + 500
            supervisor = makeSupervisor({ waits: soon, maintenanceEndsAt: async () => Date.now() < end ? end : undefined })
            const id = await addAccount("ok-maint")
            await reconcile()

            await until(async () => /^Game maintenance until \d\d:\d\d UTC/.test((await status(id))?.lastError ?? ""))
            expect((await status(id))?.actualState).toBe("starting")
            await until(() => spawned.length === 1, 3000)
            expect(spawnedAt[0]).toBeGreaterThanOrEqual(end + 100)
            await until(async () => (await status(id))?.actualState === "running")
        })

        test("a reconcile while the start checks for maintenance still starts the bot", async () => {
            let checks = 0
            supervisor = makeSupervisor({
                maintenanceEndsAt: async () => {
                    checks++
                    await new Promise(r => setTimeout(r, 300))
                    return undefined
                },
            })
            const id = await addAccount("ok-maint-reconciled")
            await reconcile()
            await until(() => checks === 1)
            await reconcile()
            expect(spawned, "the reconcile landed during the check").toHaveLength(0)

            await until(async () => (await status(id))?.actualState === "running")
            expect(spawned).toHaveLength(1)
        })

        test("a drop during maintenance never counts against the account", async () => {
            let end: number | undefined
            supervisor = makeSupervisor({ giveUp: { failures: 1, minAgeMs: 0 }, waits: soon, maintenanceEndsAt: async () => end })
            const id = await addAccount("crash-in-maint")
            await reconcile()
            await until(() => spawned.length === 1)
            end = Date.now() + 3_600_000

            await until(async () => ((await status(id))?.lastError ?? "").startsWith("Game maintenance until"))
            await settle()
            expect((await status(id))?.actualState).toBe("starting")
            expect(await desired(id)).toBe("running")
            expect(spawned).toHaveLength(1)
        })

        test("a maintenance that ends before its announced end is noticed, and the account logs in a few minutes later", async () => {
            let end: number | undefined = Date.now() + 3_600_000
            supervisor = makeSupervisor({ waits: soon, maintenanceEndsAt: async () => end })
            const id = await addAccount("ok-maint-early")
            await reconcile()
            await until(async () => ((await status(id))?.lastError ?? "").startsWith("Game maintenance until"))
            const over = Date.now()
            end = undefined

            await until(() => spawned.length === 1, 3000)
            expect(spawnedAt[0]! - over).toBeGreaterThanOrEqual(100)
            await until(async () => (await status(id))?.actualState === "running")
        })
    })
})

describe("a runner restart", () => {
    const hold = async (name: string) => (await db.select().from(loginHolds).where(and(eq(loginHolds.serverId, 26), eq(loginHolds.accountName, name))))[0]
    const restart = async (overrides: Parameters<typeof makeSupervisor>[0] = {}) => {
        await supervisor.stopAll("deploy")
        supervisor = makeSupervisor(overrides)
        await reconcile()
    }

    test("right after a login waits out the login gap before that account logs in again", async () => {
        supervisor = makeSupervisor({ waits: { loginGapMs: 1500 } })
        const id = await addAccount("ok-restarted")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        const loggedInAt = spawnedAt[0]!

        await restart({ waits: { loginGapMs: 1500 } })
        await until(async () => /at least a minute apart/.test((await status(id))?.lastError ?? ""))
        await until(() => spawned.length === 1, 3000)
        expect(spawnedAt[0]! - loggedInAt).toBeGreaterThanOrEqual(1495)
    })

    test("during the game's login cooldown waits it out", async () => {
        let heardAt: number | undefined
        supervisor = makeSupervisor({ status: { post: (_owner, _channelId, event) => {
            if (event.kind === "loginCooldown")
                heardAt ??= Date.now()
        } } })
        const id = await addAccount("coolprobe-restarted")
        await reconcile()
        await until(() => heardAt)

        await restart()
        await until(async () => ((await status(id))?.lastError ?? "").startsWith("The game asked to wait"))
        await until(() => spawned.length === 1, 3000)
        expect(spawnedAt[0]! - heardAt!).toBeGreaterThanOrEqual(990)
    })

    test("a saved time in the past starts the account at once, and its login saves a new one", async () => {
        await addAccount("ok-stale")
        await db.insert(loginHolds).values({ serverId: 26, accountName: "ok-stale", nextLoginAt: new Date(Date.now() - 3600_000), setBy: "game" })
        supervisor = makeSupervisor({ waits: { loginGapMs: 60_000 } })
        const reconciledAt = Date.now()
        await reconcile()

        await until(() => spawned.length === 1)
        expect(spawnedAt[0]! - reconciledAt).toBeLessThan(1000)
        const saved = await until(async () => (await hold("ok-stale"))?.setBy === "gap" && hold("ok-stale"))
        expect(saved && saved.nextLoginAt.getTime() - spawnedAt[0]!).toBeGreaterThan(59_000)
    })

    test("accounts whose saved times end a moment apart still start at least the start gap apart", async () => {
        const names = [1, 2, 3].map(i => `ok-spaced-${i}-${Math.random().toString(36).slice(2, 8)}`)
        const first = Date.now() + 2000
        for (const [i, name] of names.entries()) {
            await addAccount(name)
            await db.insert(loginHolds).values({ serverId: 26, accountName: name, nextLoginAt: new Date(first + i * 150), setBy: "gap" })
        }
        supervisor = makeSupervisor({ startGapMs: 500 })
        await reconcile()

        await until(() => spawned.length === 3, 5000)
        for (const gap of spawnedAt.slice(1).map((at, i) => at - spawnedAt[i]!))
            expect(gap).toBeGreaterThanOrEqual(495)
    })

    test("a deleted account's saved time stays, so its game login added again still waits it out", async () => {
        supervisor = makeSupervisor({ waits: { loginGapMs: 1500 } })
        const id = await addAccount("ok-readded")
        await reconcile()
        await until(() => spawned.length === 1)
        const loggedInAt = spawnedAt[0]!

        await db.delete(gameAccounts).where(eq(gameAccounts.id, id))
        await addAccount("ok-Readded")
        await restart({ waits: { loginGapMs: 1500 } })
        await until(() => spawned.length === 1, 3000)
        expect(spawnedAt[0]! - loggedInAt).toBeGreaterThanOrEqual(1495)
    })

    test("while the saved times can't be read, no account logs in, and the read is tried again", async () => {
        const id = await addAccount("ok-unread")
        let reads = 0
        supervisor = makeSupervisor({
            store: Object.assign(Object.create(store), { loginHolds: () => (reads++, Promise.reject(new Error("the database is down"))) }),
        })
        await reconcile()

        await until(async () => /at least a minute apart/.test((await status(id))?.lastError ?? ""))
        await until(() => reads >= 3)
        expect(spawned).toHaveLength(0)
    })

    test.each([
        ["every read fails", (reads: number) => reads >= 0],
        ["only the first read fails", (reads: number) => reads === 0],
    ])("a queue of starts waits out each saved game cooldown when %s", async (_, fails) => {
        const names = [1, 2, 3, 4, 5].map(i => `ok-queued-${i}-${Math.random().toString(36).slice(2, 8)}`)
        for (const name of names) {
            await addAccount(name)
            await db.insert(loginHolds).values({ serverId: 26, accountName: name, nextLoginAt: new Date(Date.now() + 60_000), setBy: "game" })
        }
        let reads = 0
        supervisor = makeSupervisor({
            store: Object.assign(Object.create(store), {
                loginHolds: () => fails(reads++) ? Promise.reject(new Error("the database is down")) : store.loginHolds(),
            }),
        })
        await reconcile()

        await new Promise(r => setTimeout(r, 1500))
        expect(spawned).toHaveLength(0)
        expect(reads).toBeGreaterThanOrEqual(2)
    })

    test("a failed read of the saved times is tried again, and a game cooldown it then finds is waited out", async () => {
        await addAccount("ok-reread")
        const savedAt = Date.now()
        await db.insert(loginHolds).values({ serverId: 26, accountName: "ok-reread", nextLoginAt: new Date(savedAt + 2500), setBy: "game" })
        let reads = 0
        supervisor = makeSupervisor({
            store: Object.assign(Object.create(store), { loginHolds: () => reads++ ? store.loginHolds() : Promise.reject(new Error("the database is down")) }),
        })
        await reconcile()

        await until(() => spawned.length === 1, 5000)
        expect(reads).toBeGreaterThanOrEqual(2)
        expect(spawnedAt[0]! - savedAt).toBeGreaterThanOrEqual(2495)
    })

    test("a read of the saved times that hangs is given up on and tried again", async () => {
        const id = await addAccount("ok-hung")
        let reads = 0
        supervisor = makeSupervisor({
            store: Object.assign(Object.create(store), { loginHolds: () => reads++ ? store.loginHolds() : new Promise(() => {}) }),
            waits: { loginReadMs: 200 },
        })
        await reconcile()

        await until(async () => (await status(id))?.actualState === "running", 3000)
        expect(reads).toBeGreaterThanOrEqual(2)
    })

    test("each login saves the game login's next allowed login once", async () => {
        const writes: string[] = []
        supervisor = makeSupervisor({
            store: Object.assign(Object.create(store), {
                holdLogin: (login: GameLogin, next: LoginHold) => (writes.push(login.name), store.holdLogin(login, next)),
            }),
        })
        const plain = await addAccount("ok-counted")
        const event = await addAccount("event-counted", { externalEvent: true })
        await reconcile()
        await until(async () => (await status(plain))?.actualState === "running" && (await status(event))?.actualState === "running")

        expect(writes.filter(name => name === "ok-counted"), "one login").toHaveLength(1)
        expect(writes.filter(name => name === "event-counted"), "the probe's login and the event bot's").toHaveLength(2)
    })
})

describe("saving the next login", () => {
    /** The store, but the first save of a next login fails; `failedAt` says when. */
    const failingFirstSave = () => {
        const save = { failedAt: undefined as number | undefined }
        return {
            save,
            store: Object.assign(Object.create(store), {
                holdLogin: (...args: Parameters<typeof store.holdLogin>) => {
                    if (save.failedAt !== undefined)
                        return store.holdLogin(...args)
                    save.failedAt = Date.now()
                    return Promise.reject(new Error("the database is down"))
                },
            }),
        }
    }

    test("a failed save retries the start a login gap later instead of leaving the account starting", async () => {
        const { save, store: failing } = failingFirstSave()
        supervisor = makeSupervisor({ store: failing, waits: { loginGapMs: 1000 } })
        const id = await addAccount("ok-unsaved")
        await reconcile()

        await until(async () => ((await status(id))?.lastError ?? "").startsWith(LOGIN_NOT_SAVED))
        await until(async () => (await status(id))?.actualState === "running")
        expect(spawned).toHaveLength(1)
        expect(spawnedAt[0]! - save.failedAt!).toBeGreaterThanOrEqual(995)
    })

    test("a failed save before the event server probe says so, then the event bot starts", async () => {
        const { store: failing } = failingFirstSave()
        supervisor = makeSupervisor({ store: failing, waits: { loginGapMs: 1000 } })
        const id = await addAccount("event-unsaved", { externalEvent: true })
        await reconcile()

        await until(async () => ((await status(id))?.lastError ?? "").startsWith(LOGIN_NOT_SAVED))
        await until(async () => (await status(id))?.actualState === "running")
    })

    test("a game server deleted while one of its accounts starts doesn't keep that start failing", async () => {
        await db.insert(servers).values({ id: 99, label: "Gone 1", wsHost: "gone.test", zone: "EmpireEx_99" }).onConflictDoNothing()
        const id = await addAccount("ok-server-gone", { serverId: 99 })
        const specs = await loadSpecs(db, registry)
        await db.delete(gameAccounts).where(eq(gameAccounts.id, id))
        await db.delete(servers).where(eq(servers.id, 99))
        await supervisor.reconcile(specs)

        await until(() => spawned.length === 1)
    })
})

describe("external events", () => {
    test("the probe's login holds back the account's other row, which logs in to the same game account", async () => {
        supervisor = makeSupervisor({ waits: { loginGapMs: 1500 } })
        const event = await addAccount("event-shared", { externalEvent: true })
        const plain = await addAccount("event-shared", { running: false })
        await reconcile()
        await until(async () => (await status(event))?.actualState === "running")
        const probeAt = spawnedAt[0]!

        await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, plain))
        await reconcile()
        await until(async () => (await status(plain))?.actualState === "running", 4000)
        expect(spawned).toHaveLength(3)
        expect(spawned[2]).toMatchObject({ externalEvent: false })
        expect(spawnedAt[2]! - probeAt).toBeGreaterThanOrEqual(1495)
    })

    test("a ban found by the probe ends the account, tells its owner and saves a report that names no run", async () => {
        const id = await addAccount("banned-probe", { externalEvent: true })
        const [older] = await db.insert(botRuns).values({ accountId: id, startedAt: new Date(Date.now() - 60_000), endedAt: new Date(), endReason: "error" }).returning()
        await reconcile()
        const report = await until(async () => (await db.select().from(banReports).where(eq(banReports.accountId, id)))[0])
        await until(async () => (await notified(id)).length)

        expect(await status(id)).toMatchObject({ actualState: "banned", lastError: "IS_BANNED", bannedUntil: new Date("2030-01-01T00:00:00Z") })
        expect(await desired(id)).toBe("stopped")
        expect(await notified(id)).toMatchObject([{ kind: "banned", data: { bannedUntil: "2030-01-01T00:00:00.000Z" } }])
        expect(report).toMatchObject({ runId: null, bannedUntil: new Date("2030-01-01T00:00:00Z") })
        expect(report!.snapshot.runs.map(run => run.id)).toEqual([older!.id])
        expect(spawned, "the login is not tried again").toHaveLength(1)
    })

    test("a password the probe finds is wrong ends the account without a ban report", async () => {
        const id = await addAccount("authfail-probe", { externalEvent: true })
        await reconcile()
        await until(async () => (await notified(id)).length)

        expect((await status(id))?.actualState).toBe("auth_failed")
        expect(await desired(id)).toBe("stopped")
        expect(await notified(id)).toMatchObject([{ kind: "auth_failed" }])
        expect(await db.select().from(banReports).where(eq(banReports.accountId, id))).toEqual([])
        expect(spawned).toHaveLength(1)
    })

    test("a probe worker finds the event server, then the event bot plays there", async () => {
        const id = await addAccount("event-hero", { externalEvent: true })
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        expect(spawned[0]).toMatchObject({ externalEvent: false, plugins: {} })
        expect(spawned[1]).toMatchObject({ gameURL: "event-host.test", gameServer: "EmpireEx_99", externalEvent: true })
        expect(spawned[1]!.tempServerData).toMatchObject({ glt: { TSZ: "EmpireEx_99" } })
    })

    test("an event bot that drops right after it logs in reconnects no sooner than the login gap after its own login", async () => {
        supervisor = makeSupervisor({ waits: { loginGapMs: 800 } })
        await addAccount("crash-event-gapped", { externalEvent: true })
        await reconcile()

        await until(() => spawned.length === 3, 5000)
        expect(spawned[1], "the event bot").toMatchObject({ externalEvent: true })
        expect(spawnedAt[2]! - spawnedAt[1]!).toBeGreaterThanOrEqual(795)
    })

    test("with its twin running, the twin answers and no probe is spawned", async () => {
        await addAccount("event-twin")
        await reconcile()
        await until(() => supervisor.running === 1)
        await until(async () => (await db.select().from(botStatus)).some(s => s.actualState === "running"))

        await addAccount("event-twin", { externalEvent: true })
        await reconcile()
        await until(() => spawned.length === 2)
        expect(spawned[1]).toMatchObject({ gameURL: "event-host.test", externalEvent: true })
    })

    test("a same-name account on another server is not taken for the twin", async () => {
        await addAccount("event-elsewhere", { serverId: 27 })
        await reconcile()
        await until(() => supervisor.running === 1)

        await addAccount("event-elsewhere", { externalEvent: true })
        await reconcile()
        await until(() => spawned.length === 3)
        expect(spawned[1]).toMatchObject({ gameURL: "in1.test", externalEvent: false, plugins: {} })
        expect(spawned[2]).toMatchObject({ gameURL: "event-host.test", externalEvent: true })
    })

    test("a reconcile while the probe looks up the event server still starts the event bot after it", async () => {
        const id = await addAccount("slowevent-reconciled", { externalEvent: true })
        await reconcile()
        await until(() => spawned.length === 1)
        await reconcile()
        expect(spawned, "the reconcile landed during the probe").toHaveLength(1)

        await until(async () => (await status(id))?.actualState === "running")
        expect(spawned).toHaveLength(2)
        expect(spawned[1]).toMatchObject({ gameURL: "event-host.test", externalEvent: true })
    })

    test("a plugin turned on during the probe is in the event bot, with no second probe login", async () => {
        const id = await addAccount("slowevent-toggled", { externalEvent: true })
        await reconcile()
        await until(() => spawned.length === 1)
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        expect(spawned, "the reconcile landed during the probe").toHaveLength(1)

        await until(async () => (await status(id))?.actualState === "running")
        await new Promise(r => setTimeout(r, 400))
        expect(spawned).toHaveLength(2)
        expect(Object.keys(spawned[1]!.plugins as object)).toContain("feast")
    })

    test("a plugin turned on during a probe that fails leaves one retry, not two", async () => {
        supervisor = makeSupervisor({ backoff: { baseMs: 4000, maxMs: 4000 } })
        const id = await addAccount("slowfail-toggled", { externalEvent: true })
        await reconcile()
        await until(() => spawned.length === 1)
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        expect(spawned, "the reconcile landed during the probe").toHaveLength(1)

        await until(async () => /^Couldn't find the event server; retrying in \d+s$/.test((await status(id))?.lastError ?? ""))
        await new Promise(r => setTimeout(r, 1000))
        expect(spawned).toHaveLength(1)
    })

    describe("the game's login cooldown on the probe", () => {
        const want = async (id: string, desiredState: "running" | "stopped") => {
            await db.update(gameAccounts).set({ desiredState }).where(eq(gameAccounts.id, id))
            await reconcile()
        }
        const newPassword = async (id: string) => {
            await db.update(gameAccounts).set({ passwordSealed: sealFor(keys.publicKey, "pw-changed") }).where(eq(gameAccounts.id, id))
            await reconcile()
        }
        const waiting = (id: string) => until(async () => ((await status(id))?.lastError ?? "").startsWith("The game asked to wait"))

        test.each([
            ["a settings change while the probe waits for the game's answer", (id: string) => newPassword(id)],
            ["a settings change while the account waits", async (id: string) => {
                await waiting(id)
                await newPassword(id)
            }],
            ["a stop and start while the account waits", async (id: string) => {
                await waiting(id)
                await want(id, "stopped")
                await until(async () => (await status(id))?.actualState === "stopped")
                await want(id, "running")
            }],
        ])("%s still waits out the game's cooldown", async (_, change) => {
            const id = await addAccount("coolprobe-changed", { externalEvent: true })
            await reconcile()
            await until(() => spawned.length === 1)
            await change(id)

            await until(() => spawned.length === 2, 3000)
            const probeHearsAfterMs = 300
            const cooldownMs = 1000
            expect(spawnedAt[1]! - spawnedAt[0]!).toBeGreaterThanOrEqual(probeHearsAfterMs + cooldownMs - 10)
        })
    })
})

describe("attack plugin cap", () => {
    const attackKeys = ["raidA", "raidB", "raidC", "raidD", "raidE", "raidF", "raidG", "raidH", "raidI"]
    const capped: PluginRegistry = {
        catalog: [...catalog, ...attackKeys.map(key => ({ key, force: false, hidden: false, options: [], category: "attack" as const }))],
        filenames: new Map([...registry.filenames, ...attackKeys.map(key => [key, `plugins/attack/${key}`] as const)]),
    }
    const reconcileCapped = async () => supervisor.reconcile(await loadSpecs(db, capped))
    const enableAttacks = (accountId: string, n: number) =>
        db.insert(pluginSettings).values(attackKeys.slice(0, n).map(pluginKey => ({ accountId, pluginKey, enabled: true, options: {} })))

    test("an account over its cap never starts and says why", async () => {
        const id = await addAccount("ok-cap-over")
        await enableAttacks(id, 9)
        await reconcileCapped()
        await until(async () => (await status(id))?.actualState === "error")
        expect(await status(id)).toMatchObject({ lastError: "TOO_MANY_ATTACK_PLUGINS" })
        expect(spawned).toHaveLength(0)
    })

    test("a per-user override of none lets it run", async () => {
        await db.update(users).set({ attackPluginCap: "none" }).where(eq(users.id, ownerId))
        const id = await addAccount("ok-cap-none")
        await enableAttacks(id, 9)
        await reconcileCapped()
        await until(async () => (await status(id))?.actualState === "running")
    })

    test("lowering the cap stops a running bot that is now over it", async () => {
        await db.update(users).set({ attackPluginCap: "8" }).where(eq(users.id, ownerId))
        const id = await addAccount("ok-cap-lowered")
        await enableAttacks(id, 5)
        await reconcileCapped()
        await until(async () => (await status(id))?.actualState === "running")

        await db.update(users).set({ attackPluginCap: "4" }).where(eq(users.id, ownerId))
        await reconcileCapped()
        await until(async () => (await status(id))?.lastError === "TOO_MANY_ATTACK_PLUGINS")
        expect(supervisor.running).toBe(0)
        expect((await status(id))?.actualState).toBe("error")
    })
})

describe("plan limits", () => {
    test("an account beyond the owner's plan is not started, while its twin rides free", async () => {
        await db.update(users).set({ maxBots: 1 }).where(eq(users.id, ownerId))
        const first = await addAccount("ok-plan-first")
        const twin = await addAccount("ok-plan-first", { externalEvent: true })
        const extra = await addAccount("ok-plan-extra")
        const { specs } = await loadSpecs(db, registry)
        expect([...specs.keys()].sort()).toEqual([first, twin].sort())
        expect(specs.has(extra)).toBe(false)
    })

    test("lowering max_bots stops the newest running worker and leaves the oldest running", async () => {
        const oldest = await addAccount("ok-plan-oldest")
        const newest = await addAccount("ok-plan-newest")
        // Two accounts added within one millisecond have no older one.
        await db.update(gameAccounts).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(gameAccounts.id, oldest))
        await reconcile()
        await until(async () => (await status(oldest))?.actualState === "running" && (await status(newest))?.actualState === "running")

        await db.update(users).set({ maxBots: 1 }).where(eq(users.id, ownerId))
        await reconcile()

        await until(async () => (await status(newest))?.actualState === "stopped")
        expect(supervisor.running).toBe(1)
        expect((await status(oldest))?.actualState).toBe("running")
        expect(await desired(newest)).toBe("running")
    })
})

describe("licences", () => {
    const setBilling = (billingLive: boolean) => db.update(appSettings).set({ billingLive })
    afterEach(() => setBilling(false))

    const starts = new Date("2026-06-01T00:00:00Z")
    const ends = new Date("2026-06-29T00:00:00Z")
    const before = new Date("2026-06-28T23:00:00Z")
    const after = new Date("2026-06-29T00:00:01Z")
    /** A licence used on the game login `name`; one with no `startsAt` waits for the first sign-in. */
    const license = async (name: string, startsAt: Date | null = starts, endsAt: Date | null = ends) =>
        (await db.insert(licences).values({
            holderId: ownerId, usedBy: ownerId, usedAt: starts, source: "admin", days: 28, accountHash: gameLoginHash({ serverId: 26, name }), startsAt, endsAt,
        }).returning())[0]!.id
    const licence = async (id: string) => (await db.select().from(licences).where(eq(licences.id, id)))[0]!
    const signedIn = async () => (await db.select().from(gameSignIns).where(eq(gameSignIns.userId, ownerId))).map(row => row.accountHash)

    test("with billing off, licences change nothing: max_bots decides and no edge is set", async () => {
        const ids = [await addAccount("ok-licence-off-1"), await addAccount("ok-licence-off-2")]
        await license("ok-licence-off-1")
        const { specs, nextChange } = await loadSpecs(db, registry, after)
        expect([...specs.keys()].sort()).toEqual(ids.sort())
        expect(nextChange).toBeNull()
    })

    test("with billing live, each account runs until its own time ends, and the soonest end is the next change", async () => {
        await addAccount("ok-licence-none")
        const short = await addAccount("ok-licence-short")
        const long = await addAccount("ok-licence-long")
        const waiting = await addAccount("ok-licence-waiting")
        await license("ok-licence-short")
        await license("ok-licence-long")
        await license("ok-licence-long", ends, new Date("2026-07-27T00:00:00Z"))
        await license("ok-licence-waiting", null, null)
        await setBilling(true)

        const covered = await loadSpecs(db, registry, before)
        expect([...covered.specs.keys()].sort()).toEqual([short, long, waiting].sort())
        expect(covered.nextChange).toEqual(ends)
        expect(edgeDelayMs(covered.nextChange, before.getTime(), 2 * 60 * 60_000)).toBe(60 * 60_000 + 1000)

        const later = await loadSpecs(db, registry, after)
        expect([...later.specs.keys()].sort()).toEqual([long, waiting].sort())
        expect(later.nextChange).toEqual(new Date("2026-07-27T00:00:00Z"))
    })

    test("with billing live, an admin runs everything", async () => {
        await addAccount("ok-licence-admin")
        await setBilling(true)
        await db.update(users).set({ role: "admin" }).where(eq(users.id, ownerId))
        expect((await loadSpecs(db, registry, after)).specs.size).toBe(1)
    })

    test("the bot whose time ended stops, and the other keeps running", async () => {
        const ended = await addAccount("ok-licence-stop")
        const running = await addAccount("ok-licence-go")
        await license("ok-licence-stop")
        await license("ok-licence-go", starts, new Date("2026-07-27T00:00:00Z"))
        await setBilling(true)
        supervisor.reconcile(await loadSpecs(db, registry, before))
        await until(async () => (await status(ended))?.actualState === "running" && (await status(running))?.actualState === "running")
        supervisor.reconcile(await loadSpecs(db, registry, after))
        await until(async () => (await status(ended))?.actualState === "stopped")
        expect(await desired(ended)).toBe("running")
        expect((await status(running))?.actualState).toBe("running")
        expect(supervisor.running).toBe(1)
    })

    test("the first sign-in starts the time once; a bot that never gets in starts none", async () => {
        const id = await addAccount("ok-licence-in")
        await addAccount("login-licence-out")
        const [inside, outside] = [await license("OK-licence-in", null, null), await license("login-licence-out", null, null)]
        await setBilling(true)
        await reconcile()
        await until(async () => (await licence(inside)).startsAt)
        const { startsAt, endsAt } = await licence(inside)
        expect(endsAt!.getTime() - startsAt!.getTime()).toBe(28 * 24 * 60 * 60_000)

        // Sealed again, the same password logs the bot in afresh.
        await db.update(gameAccounts).set({ passwordSealed: sealFor(keys.publicKey, "pw-ok-licence-in") }).where(eq(gameAccounts.id, id))
        await reconcile()
        await until(async () => (await runs(id)).filter(run => run.loggedInAt).length === 2)
        expect(await licence(inside)).toMatchObject({ startsAt, endsAt })
        expect((await licence(outside)).startsAt).toBeNull()
        expect(await signedIn()).toEqual([gameLoginHash({ serverId: 26, name: "ok-licence-in" })])
    })

    test("a sign-in that couldn't be saved is tried again at the next heartbeat, and only until it is", async () => {
        let calls = 0
        supervisor = makeSupervisor({ store: { ...store, runLoggedIn: async (...args) => {
            if (++calls === 1)
                throw new Error("database away")
            return store.runLoggedIn(...args)
        } } })
        const id = await addAccount("ok-licence-retry")
        await reconcile()
        await until(async () => (await runs(id))[0]?.loggedInAt)
        await new Promise(resolve => setTimeout(resolve, 200))
        expect(calls).toBe(2)
    })

    test("a sign-in still unsaved when the run ends is saved then, for the login the bot used, not its new name", async () => {
        let away = true
        supervisor = makeSupervisor({ store: { ...store, runLoggedIn: async (...args) => {
            if (away)
                throw new Error("database away")
            return store.runLoggedIn(...args)
        } } })
        const id = await addAccount("ok-licence-old")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        await db.update(gameAccounts).set({ name: "login-licence-new", passwordSealed: sealFor(keys.publicKey, "pw-login-licence-new") }).where(eq(gameAccounts.id, id))
        const renamed = await loadSpecs(db, registry)
        away = false
        supervisor.reconcile(renamed)
        await until(async () => (await runs(id)).length === 2)
        expect(await signedIn()).toEqual([gameLoginHash({ serverId: 26, name: "ok-licence-old" })])
    })

    test("a sign-in for a player who is gone is dropped", async () => {
        const run = await store.openRun(await addAccount("ok-licence-gone", { running: false }))
        await expect(store.runLoggedIn(run, "00000000-0000-4000-8000-000000000000", { serverId: 26, name: "x" })).resolves.toBeUndefined()
    })
})

describe("run windows", () => {
    // 2026-06-15 is a Monday.
    const office: Schedule = { tz: "UTC", jitterMinutes: 0, windows: [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }] }
    const before = new Date("2026-06-15T08:00:00Z")
    const inside = new Date("2026-06-15T12:00:00Z")
    const after = new Date("2026-06-15T17:00:30Z")
    const reconcileAt = async (now: Date) => supervisor.reconcile(await loadSpecs(db, registry, now))
    const settle = () => new Promise(r => setTimeout(r, 300))

    test("a running account is stopped when its window closes, and its run says the window closed", async () => {
        const id = await addAccount("ok-window-ends", { schedule: office })
        await reconcileAt(inside)
        await until(async () => (await status(id))?.actualState === "running")

        await reconcileAt(after)
        await until(async () => (await status(id))?.actualState === "stopped")
        expect((await runs(id)).map(r => r.endReason)).toEqual(["schedule"])
        expect((await status(id))?.lastError).toBeNull()
        expect(supervisor.bots.size).toBe(0)
        expect(await desired(id)).toBe("running")
    })

    test("an account outside its window starts when the window opens", async () => {
        const id = await addAccount("ok-window-opens", { schedule: office })
        await reconcileAt(before)
        await settle()
        expect(spawned).toHaveLength(0)
        expect(await status(id)).toBeUndefined()

        await reconcileAt(inside)
        await until(async () => (await status(id))?.actualState === "running")
        expect(await runs(id)).toHaveLength(1)
    })

    test("going to sleep cancels a pending retry, and the failures before it still count after it", async () => {
        supervisor = makeSupervisor({ backoff: { baseMs: 300, maxMs: 300 }, giveUp: { failures: 3, minAgeMs: 0 } })
        const id = await addAccount("crash-then-sleep", { schedule: office })
        await reconcileAt(inside)
        await until(async () => (await runs(id)).filter(r => r.endedAt).length === 2)

        await reconcileAt(after)
        await until(async () => (await status(id))?.actualState === "stopped")
        expect((await status(id))?.lastError).toBeNull()
        await new Promise(r => setTimeout(r, 600))
        expect(spawned).toHaveLength(2)
        expect(await desired(id)).toBe("running")

        await reconcileAt(inside)
        await until(async () => (await status(id))?.actualState === "crash_loop")
        expect((await status(id))?.lastError).toBe("Stopped after 3 failed starts in a row: The bot stopped unexpectedly")
        expect(spawned).toHaveLength(3)
    })

    describe("an account that fails in every short window", () => {
        // Four windows on the Monday, each shorter than the 30 minutes a streak must last before the runner gives up.
        const short: Schedule = { tz: "UTC", jitterMinutes: 0, windows: ["09:00", "09:10", "09:20", "09:31"].map(start => ({ days: [1], start, end: start.replace(/\d$/, "5") })) }
        const at = (time: string) => Date.parse(`2026-06-15T${time}:00Z`)
        let clock: number
        /** Set while the next worker to start should count as a stable run: the clock passes stableMs before its exit is handled. */
        let stableNext: boolean
        const crashes = async (id: string) => (await runs(id)).filter(r => r.endReason === "crash").length
        const reconcileNow = async () => supervisor.reconcile(await loadSpecs(db, registry, new Date(clock)))

        beforeEach(() => {
            stableNext = false
            // The real GIVE_UP: 8 failures over at least 30 minutes. The first retry waits at least 100 ms, so a sleep lands between crashes.
            supervisor = makeSupervisor({
                backoff: { baseMs: 200, maxMs: 400 },
                now: () => clock,
                spawn: workerData => {
                    const worker = new Worker(fakeBot, { workerData })
                    if (stableNext) {
                        stableNext = false
                        // Registered before the supervisor's own exit listener, so it runs first.
                        worker.once("exit", () => { clock += 11 * 60_000 })
                    }
                    return worker
                },
            })
        })

        /** Opens the window that starts at `time`, lets the account crash twice in it, then closes it. */
        async function crashTwiceIn(id: string, time: string) {
            clock = at(time) + 30_000
            const before = await crashes(id)
            await reconcileNow()
            await until(async () => await crashes(id) >= before + 2)
            clock += 5 * 60_000
            await reconcileNow()
            await until(async () => (await status(id))?.actualState === "stopped")
        }

        test("is given up on once it has failed 8 times in a row over 30 minutes", async () => {
            const id = await addAccount("crash-windowed", { schedule: short })
            for (const time of ["09:00", "09:10", "09:20"])
                await crashTwiceIn(id, time)
            expect(await crashes(id)).toBeGreaterThanOrEqual(6)
            expect(await desired(id)).toBe("running")
            expect(await notified(id)).toEqual([])

            clock = at("09:31") + 30_000
            await reconcileNow()
            await until(async () => (await status(id))?.actualState === "crash_loop")
            const failures = await crashes(id)
            expect(failures).toBeGreaterThanOrEqual(8)
            expect((await status(id))?.lastError).toBe(`Stopped after ${failures} failed starts in a row: The bot stopped unexpectedly`)
            await until(async () => (await desired(id)) === "stopped")
        })

        test("is kept when it ran stably in between", async () => {
            const id = await addAccount("crash-windowed-stable", { schedule: short })
            for (const time of ["09:00", "09:10", "09:20"])
                await crashTwiceIn(id, time)
            const before = await crashes(id)

            clock = at("09:31") + 30_000
            stableNext = true
            await reconcileNow()
            // Without the stable run the second of these would be the eighth in a row, 31 minutes in.
            await until(async () => await crashes(id) >= before + 4)
            expect((await status(id))?.actualState).not.toBe("crash_loop")
            expect(await desired(id)).toBe("running")
            expect(await notified(id)).toEqual([])
        })
    })

    test("the owner stopping a sleeping account ends its run of failures", async () => {
        supervisor = makeSupervisor({ backoff: { baseMs: 300, maxMs: 300 }, giveUp: { failures: 3, minAgeMs: 0 } })
        const id = await addAccount("crash-stopped-asleep", { schedule: office })
        await reconcileAt(inside)
        await until(async () => (await runs(id)).filter(r => r.endedAt).length === 2)
        await reconcileAt(after)
        await until(async () => (await status(id))?.actualState === "stopped")

        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcileAt(after)
        await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
        await reconcileAt(inside)

        // A third failure in a row would end the account; after the owner's stop it is the first.
        await until(async () => (await runs(id)).filter(r => r.endedAt).length === 3)
        await until(async () => (await status(id))?.lastError?.includes("retrying"))
        expect(await desired(id)).toBe("running")
    })

    describe("an error left on an account that goes to sleep", () => {
        let stoppedWrites: string[]
        const counting = () => {
            stoppedWrites = []
            const setStatus = store.setStatus
            return { ...store, setStatus: (id: string, patch: Parameters<typeof setStatus>[1]) => {
                if (patch.actualState === "stopped")
                    stoppedWrites.push(id)
                return setStatus(id, patch)
            } }
        }
        const reconcileWith = async (plugins: PluginRegistry, now: Date) => supervisor.reconcile(await loadSpecs(db, plugins, now))

        test("a refused account that goes to sleep is marked stopped once, with the error gone", async () => {
            const raids = ["raidA", "raidB", "raidC", "raidD", "raidE", "raidF", "raidG", "raidH", "raidI"]
            const capped: PluginRegistry = {
                catalog: [...catalog, ...raids.map(key => ({ key, force: false, hidden: false, options: [], category: "attack" as const }))],
                filenames: new Map([...registry.filenames, ...raids.map(key => [key, `plugins/attack/${key}`] as const)]),
            }
            supervisor = makeSupervisor({ store: counting() })
            const id = await addAccount("ok-refused-sleeper", { schedule: office })
            await db.insert(pluginSettings).values(raids.map(pluginKey => ({ accountId: id, pluginKey, enabled: true, options: {} })))
            await reconcileWith(capped, inside)
            await until(async () => (await status(id))?.actualState === "error")
            expect(spawned).toHaveLength(0)

            await reconcileWith(capped, after)
            await until(async () => (await status(id))?.actualState === "stopped")
            expect((await status(id))?.lastError).toBeNull()
            await reconcileWith(capped, after)
            await reconcileWith(capped, after)
            await settle()
            expect(stoppedWrites).toEqual([id])

            // The refusal comes back with the next window.
            await reconcileWith(capped, inside)
            await until(async () => (await status(id))?.actualState === "error")
        })

        test("an account waiting for room that goes to sleep is marked stopped once", async () => {
            supervisor = makeSupervisor({ maxAccounts: 1, store: counting() })
            const first = await addAccount("ok-room-taken")
            const waiting = await addAccount("ok-room-sleeper", { schedule: office })
            await reconcileAt(inside)
            await until(async () => (await status(waiting))?.lastError === "The runner is at capacity")
            await until(async () => (await status(first))?.actualState === "running")

            await reconcileAt(after)
            await until(async () => (await status(waiting))?.actualState === "stopped")
            expect((await status(waiting))?.lastError).toBeNull()
            await reconcileAt(after)
            await settle()
            expect(stoppedWrites).toEqual([waiting])
        })

        test("an error found on an account that is already asleep is cleared", async () => {
            const id = await addAccount("ok-found-asleep", { schedule: office })
            await store.setStatus(id, { actualState: "error", lastError: "The bot stopped unexpectedly; retrying in 5s" })
            const asleep = await loadSpecs(db, registry, before)
            expect([...asleep.staleErrors]).toEqual([id])
            supervisor.reconcile(asleep)
            await until(async () => (await status(id))?.actualState === "stopped")
            expect((await status(id))?.lastError).toBeNull()
            expect((await loadSpecs(db, registry, before)).staleErrors.size).toBe(0)
        })
    })

    test("the next schedule edge is the earliest among wanted accounts, awake or asleep", async () => {
        const evening: Schedule = { tz: "UTC", jitterMinutes: 0, windows: [{ days: [1], start: "20:00", end: "21:00" }] }
        await addAccount("ok-edge-none")
        expect((await loadSpecs(db, registry, inside)).nextChange).toBeNull()

        await addAccount("ok-edge-evening", { schedule: evening })
        expect((await loadSpecs(db, registry, inside)).nextChange).toEqual(new Date("2026-06-15T20:00:00Z"))

        await addAccount("ok-edge-office", { schedule: office })
        // At noon the office account is awake and stops at 17:00, before the evening one starts.
        expect((await loadSpecs(db, registry, inside)).nextChange).toEqual(new Date("2026-06-15T17:00:00Z"))
        // At 08:00 both are asleep, and the office one starts first.
        expect((await loadSpecs(db, registry, before)).nextChange).toEqual(new Date("2026-06-15T09:00:00Z"))

        await addAccount("ok-edge-unwanted", { running: false, schedule: { ...office, windows: [{ days: [1], start: "08:30", end: "08:40" }] } })
        expect((await loadSpecs(db, registry, before)).nextChange).toEqual(new Date("2026-06-15T09:00:00Z"))
    })

    test.each([
        ["an edge 12 s away is reconciled a second after it", 12_000, 13_000],
        ["an edge that has just passed is reconciled in a second", -50, 1000],
        ["an edge beyond the periodic reconcile is left to it", 29_500, undefined],
        ["an edge hours away is left to it", 5 * 3600_000, undefined],
    ])("%s", (_, away, delay) => {
        const now = Date.parse("2026-06-15T12:00:00Z")
        expect(edgeDelayMs(new Date(now + away), now, 30_000)).toBe(delay)
    })

    test("with no schedule edge ahead nothing is timed", () => {
        expect(edgeDelayMs(null, Date.now(), 30_000)).toBeUndefined()
    })

    test("an account without a schedule runs at any time", async () => {
        const id = await addAccount("ok-no-schedule")
        expect((await loadSpecs(db, registry, before)).sleeping.size).toBe(0)
        await reconcileAt(before)
        await until(async () => (await status(id))?.actualState === "running")
        await reconcileAt(after)
        await settle()
        expect((await status(id))?.actualState).toBe("running")
        expect(await runs(id)).toMatchObject([{ endReason: null }])
    })

    test("a sleeping account takes no room on the runner", async () => {
        supervisor = makeSupervisor({ maxAccounts: 1 })
        const sleeper = await addAccount("ok-room-sleeper", { schedule: office })
        const awake = await addAccount("ok-room-awake")
        await reconcileAt(before)
        await until(async () => (await status(awake))?.actualState === "running")
        expect(await status(sleeper)).toBeUndefined()
    })

    test("a sleeping account keeps its place in the plan, and an event twin follows its own schedule", async () => {
        await db.update(users).set({ maxBots: 1 }).where(eq(users.id, ownerId))
        const main = await addAccount("ok-plan-sleeper", { schedule: office })
        const twin = await addAccount("ok-plan-sleeper", { externalEvent: true })
        const extra = await addAccount("ok-plan-waiting")

        const asleep = await loadSpecs(db, registry, before)
        expect([...asleep.sleeping]).toEqual([main])
        expect([...asleep.specs.keys()]).toEqual([twin])
        expect(asleep.specs.has(extra)).toBe(false)

        const awake = await loadSpecs(db, registry, inside)
        expect(awake.sleeping.size).toBe(0)
        expect([...awake.specs.keys()].sort()).toEqual([main, twin].sort())
    })
})

describe("status lines for the owner's Discord channel", () => {
    const CHANNEL = "123456789012345678"
    let posted: { channelId: string | null; event: StatusEvent }[]
    const withStatus = (overrides: Partial<ConstructorParameters<typeof Supervisor>[0]> = {}) => {
        posted = []
        supervisor = makeSupervisor({ status: { post: (_owner, channelId, event) => posted.push({ channelId, event }) }, ...overrides })
    }
    const setChannel = (channelId: string | null) => db.update(users).set({ discordStatusChannel: channelId }).where(eq(users.id, ownerId))
    const kinds = () => posted.map(p => p.event.kind)

    test("a dropped connection posts the loss and then the reconnect, naming account, server, reason, attempt and wait", async () => {
        await setChannel(CHANNEL)
        withStatus()
        await addAccount("netfail-lines")
        await reconcile()
        await until(() => posted.length >= 2)

        expect(posted.slice(0, 2)).toEqual([
            { channelId: CHANNEL, event: { kind: "connectionLost", account: "netfail-lines", server: "India 1", reason: "SOCKET_ERROR:1006" } },
            { channelId: CHANNEL, event: { kind: "reconnecting", account: "netfail-lines", server: "India 1", attempt: 1, delayS: expect.any(Number) } },
        ])
    })

    test("each reconnect counts its attempt", async () => {
        await setChannel(CHANNEL)
        withStatus()
        await addAccount("netfail-attempts")
        await reconcile()
        await until(() => posted.filter(p => p.event.kind === "reconnecting").length >= 3)
        expect(posted.flatMap(p => p.event.kind === "reconnecting" ? [p.event.attempt] : []).slice(0, 3)).toEqual([1, 2, 3])
    })

    test("an account with no channel reports to nobody", async () => {
        withStatus()
        await addAccount("netfail-none")
        await reconcile()
        await until(() => posted.length >= 2)
        expect(new Set(posted.map(p => p.channelId))).toEqual(new Set([null]))
    })

    test("changing the channel takes effect without restarting the bot", async () => {
        withStatus()
        const id = await addAccount("login-channel")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "starting")
        await setChannel(CHANNEL)
        await reconcile()
        expect(supervisor.bots.get(id)!.spec.statusChannel).toBe(CHANNEL)
        expect(spawned).toHaveLength(1)
    })

    test("the game's login cooldown posts the wait the bot reports", async () => {
        await setChannel(CHANNEL)
        const warnings: unknown[][] = []
        withStatus({ logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("cooldown-lines")
        await reconcile()
        await until(() => posted.length >= 1 && warnings.length >= 1)
        expect(posted).toEqual([{ channelId: CHANNEL, event: { kind: "loginCooldown", account: "cooldown-lines", server: "India 1", waitS: 1959 } }])
        expect(warnings).toEqual([["dropped an invalid login cooldown", id]])
    })

    test("a game event starting is handed over with the account's player, channel and server, and a malformed report is dropped", async () => {
        await setChannel(CHANNEL)
        const warnings: unknown[][] = []
        const starts: unknown[] = []
        withStatus({ eventAlerts: { start: async start => { starts.push(start) } }, logger: { warn: (...args) => void warnings.push(args), error() {} } })
        const id = await addAccount("evstart-lines")
        await reconcile()
        await until(() => starts.length >= 1 && warnings.length >= 1)
        expect(starts).toEqual([{ ownerId, channelId: CHANNEL, serverId: 26, serverLabel: "India 1", eventId: 72, endsAt: 1_900_000_000_000, atLogin: true }])
        expect(warnings).toEqual([["dropped an invalid event start", id]])
    })

    test("an event server probe that hits the game's cooldown says so and logs in again after it", async () => {
        await setChannel(CHANNEL)
        withStatus()
        const id = await addAccount("coolprobe-event", { externalEvent: true })
        await reconcile()
        await until(async () => (await status(id))?.lastError === "The game asked to wait before logging in; trying again in 1s")
        await until(() => spawned.length >= 2)
        expect(spawnedAt[1]! - spawnedAt[0]!).toBeGreaterThanOrEqual(990)
        expect(posted[0]).toEqual({ channelId: CHANNEL, event: { kind: "loginCooldown", account: "coolprobe-event", server: "India 1", waitS: 1 } })
        expect(new Set(kinds())).toEqual(new Set(["loginCooldown"]))
    })

    test("an event server probe the game keeps asking to wait is given up on, saying why", async () => {
        const why = "The game asked the account to wait before logging in"
        await setChannel(CHANNEL)
        withStatus({ giveUp: { failures: 3, minAgeMs: 0 } })
        const id = await addAccount("coolprobe-giveup", { externalEvent: true })
        await reconcile()

        await until(async () => (await status(id))?.actualState === "crash_loop", 10_000)
        expect((await status(id))?.lastError).toBe(`Stopped after 3 failed starts in a row: ${why}`)
        expect(await desired(id)).toBe("stopped")
        expect(kinds()).toEqual(["loginCooldown", "loginCooldown", "stopped"])
        expect(posted.at(-1)!.event).toEqual({ kind: "stopped", account: "coolprobe-giveup", server: "India 1", reason: why, after: "3 failed starts in a row" })
        await new Promise(r => setTimeout(r, 1500))
        expect(spawned).toHaveLength(3)
    })

    test("a reconnect held back by the gap between logins says the real wait and posts no cooldown", async () => {
        await setChannel(CHANNEL)
        withStatus({ waits: { loginGapMs: 2000 } })
        await addAccount("netfail-gap")
        await reconcile()
        await until(() => spawned.length >= 2)
        expect(posted.find(p => p.event.kind === "reconnecting")!.event).toMatchObject({ delayS: 2 })
        expect(spawnedAt[1]! - spawnedAt[0]!).toBeGreaterThanOrEqual(1900)
        expect(kinds()).not.toContain("loginCooldown")
    })

    test("stopping and starting again right away posts nothing, nor does turning on a plugin", async () => {
        await setChannel(CHANNEL)
        withStatus({ waits: { loginGapMs: 500 } })
        const id = await addAccount("ok-stop-start")
        const running = () => until(async () => (await status(id))?.actualState === "running")
        const want = async (desiredState: "running" | "stopped") => {
            await db.update(gameAccounts).set({ desiredState }).where(eq(gameAccounts.id, id))
            await reconcile()
        }
        await reconcile()
        await running()
        await want("stopped")
        await until(async () => (await status(id))?.actualState === "stopped")
        await want("running")
        await until(() => spawned.length === 2)
        await running()
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: {} })
        await reconcile()
        await until(() => spawned.length === 3)
        await running()
        expect(posted).toEqual([])
    })

    test.each([
        ["banned-lines", "IS_BANNED"],
        ["authfail-lines", "INVALID_PASSWORD"],
        ["shutoff-lines", "SHUTOFF"],
    ])("%s posts once that the bot stopped", async (name, reason) => {
        await setChannel(CHANNEL)
        withStatus()
        const id = await addAccount(name)
        await reconcile()
        await until(async () => (await desired(id)) === "stopped")
        await until(async () => (await runs(id))[0]?.endedAt)
        expect(posted).toEqual([{ channelId: CHANNEL, event: { kind: "stopped", account: name, server: "India 1", reason } }])
    })

    test.each([
        ["no proxy is free", "No proxy is free"],
        ["it is over the plugin cap", "TOO_MANY_ATTACK_PLUGINS"],
    ])("a running bot stopped because %s posts it once", async (_, reason) => {
        await setChannel(CHANNEL)
        withStatus()
        const id = await addAccount("ok-refused")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        const refused = async () => {
            const wanted = await loadSpecs(db, registry)
            wanted.specs.get(id)!.refusal = reason
            supervisor.reconcile(wanted)
        }
        await refused()
        await until(async () => (await status(id))?.lastError === reason)
        await refused()
        expect(posted).toEqual([{ channelId: CHANNEL, event: { kind: "stopped", account: "ok-refused", server: "India 1", reason } }])
    })

    test("giving up on an account posts that the bot stopped, with the reason", async () => {
        await setChannel(CHANNEL)
        withStatus({ backoff: { baseMs: 20, maxMs: 40 }, giveUp: { failures: 3, minAgeMs: 0 } })
        await addAccount("crash-lines")
        await reconcile()
        await until(() => kinds().includes("stopped"))
        expect(posted.find(p => p.event.kind === "stopped")).toEqual({
            channelId: CHANNEL,
            event: { kind: "stopped", account: "crash-lines", server: "India 1", reason: "The bot stopped unexpectedly", after: "3 failed starts in a row" },
        })
        expect(kinds().filter(k => k === "stopped")).toHaveLength(1)
    })

    test("the player's own stop posts nothing", async () => {
        await setChannel(CHANNEL)
        withStatus()
        const id = await addAccount("login-stop")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "starting")
        await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
        await reconcile()
        await until(async () => (await status(id))?.actualState === "stopped")
        expect(posted).toEqual([])
    })

    test("a maintenance wait is posted once, however often the account rechecks it", async () => {
        await setChannel(CHANNEL)
        const end = Date.now() + 600
        withStatus({ waits: { afterMaintenanceMs: [50, 100], maintenanceRecheckMs: 100 }, maintenanceEndsAt: async () => Date.now() < end ? end : undefined })
        const id = await addAccount("ok-maint-lines")
        await reconcile()
        await until(async () => (await status(id))?.actualState === "running")
        expect(posted).toEqual([{
            channelId: CHANNEL,
            event: { kind: "maintenance", account: "ok-maint-lines", server: "India 1", until: expect.stringMatching(/^\d\d:\d\d UTC$/) },
        }])
    })

    test("two accounts sharing a channel each name themselves", async () => {
        await setChannel(CHANNEL)
        withStatus()
        await addAccount("netfail-a")
        await addAccount("netfail-b")
        await reconcile()
        await until(() => new Set(posted.map(p => p.event.account)).size === 2)
        expect(new Set(posted.map(p => p.channelId))).toEqual(new Set([CHANNEL]))
    })
})

describe("a run's login", () => {
    test("is stamped once the game lets the bot in, and stays empty for a run that never got that far", async () => {
        const playing = await addAccount("silent-login-stamp")
        const waiting = await addAccount("login-no-stamp")
        await reconcile()
        await until(async () => (await runs(playing))[0]?.loggedInAt)
        await until(async () => (await runs(waiting)).length)

        const [run] = await runs(playing)
        expect(run!.loggedInAt!.getTime()).toBeGreaterThanOrEqual(run!.startedAt.getTime())
        expect((await runs(waiting))[0]!.loggedInAt).toBeNull()
    })
})
