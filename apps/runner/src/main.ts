import { createRequire } from "node:module"
import path from "node:path"
import { Worker } from "node:worker_threads"
import { sql } from "drizzle-orm"
import { CHANNELS, createDb, servers } from "@gge/db"
import { openSealed } from "@gge/crypto"
import { readPluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { publishCatalog } from "./catalog.ts"
import { ChannelCodePoster } from "./channel-codes.ts"
import { ClientBuild } from "./client-build.ts"
import { createDiscordClient, DiscordHub } from "./discord-hub.ts"
import { StatusPoster } from "./discord-status.ts"
import { claimEventStart, EventAlerts, loadEventAlertPrefs, releaseEventStart } from "./event-alerts.ts"
import { humanizeFor, parseEnv, workerConfig } from "./env.ts"
import { readServers, refreshGameData } from "./game-data.ts"
import { gameMaintenance } from "./gameMaintenance.ts"
import { GgeTracker, type ServerNames } from "./gge-tracker.ts"
import { publishGameItems, readGameItems } from "./game-items.ts"
import { acquireRunnerLock } from "./lock.ts"
import { createLogRenderer } from "./log-render.ts"
import { prunes, runPrunes } from "./maintenance.ts"
import { assignProxies } from "./proxies.ts"
import { createMetrics, serveMetrics, type MetricBatch } from "./metrics.ts"
import { edgeDelayMs, loadSpecs } from "./specs.ts"
import { createStore } from "./store.ts"
import { readShopData, type ShopData } from "./shop-data.ts"
import { StoreDesk } from "./store-desk.ts"
import { publishStoreNames, readStoreNames } from "./store-names.ts"
import { createActionFeed } from "./action-feed.ts"
import { LIVENESS, Supervisor } from "./supervisor.ts"
import { loadVerifiedChannels, VerifiedChannels } from "./verified-channels.ts"
import { keepWarnings } from "./warnings.ts"

const require = createRequire(import.meta.url)
const paths = require("@gge/bot-core/paths.js") as { data: string }
const ggeBotPath = require.resolve("@gge/bot-core/ggeBot.js")
const VERSION = process.env.GGE_VERSION ?? "dev"

const env = parseEnv()
const db = createDb(env.DATABASE_URL)
const warnings = keepWarnings(db)
const store = createStore(db)
const actionFeed = createActionFeed({ write: (accountId, actions) => store.setActions(accountId, actions), beforeWrite: () => store.flush() })
const ggeConfig = workerConfig(env)
const clientBuild = new ClientBuild({ config: ggeConfig, file: path.join(paths.data, "client-build") })

const verifiedChannels = new VerifiedChannels(loadVerifiedChannels(db))
const discord = new DiscordHub({ token: env.DISCORD_TOKEN, createClient: createDiscordClient, ownership: verifiedChannels })
discord.start()
const status = new StatusPoster({ send: (ownerId, channelId, content) => discord.send(ownerId, channelId, content) })
const eventAlerts = new EventAlerts({
    prefs: loadEventAlertPrefs(db),
    ownership: verifiedChannels,
    claim: claimEventStart(db),
    release: releaseEventStart(db),
    post: (ownerId, channelId, line) => status.postLine(ownerId, channelId, line),
})
const channelCodes = new ChannelCodePoster({
    db,
    send: (channelId, content) => discord.sendVerificationCode(channelId, content),
    onConfirmed: ownerId => verifiedChannels.refresh(ownerId),
})

let applyMetrics: (batch: MetricBatch) => void = () => {}
/** Each server's zoneId, which names it in the game's maintenance file. Filled from 1.xml below, before any bot starts. */
const zoneIds = new Map<number, string | undefined>()
/** Each server's 1.xml names, from which gge-tracker.com's name for it is found. Filled with zoneIds. */
const serverNames = new Map<number, ServerNames>()
const maintenanceEndsAt = gameMaintenance()
/** The game's shop data, which a stopped bot's Store reads shops with. Read with the rest of the game data below. */
let shopData: ShopData | undefined
const storeDesk = new StoreDesk({ db, workerOf: accountId => supervisor.workerOf(accountId), shopData: () => shopData, logger: console })
const supervisor: Supervisor = new Supervisor({
    storeDesk,
    maintenanceEndsAt: spec => maintenanceEndsAt(zoneIds.get(spec.serverId)),
    discord,
    status,
    eventAlerts,
    ggeTracker: new GgeTracker({ serverNames: id => serverNames.get(id) }),
    spawn: workerData => new Worker(ggeBotPath, { workerData, resourceLimits: { maxOldGenerationSizeMb: env.WORKER_MAX_OLD_MB } }),
    onMetrics: (batch: MetricBatch) => applyMetrics(batch),
    store,
    actionFeed,
    openSealed: sealed => openSealed(env.SEAL_PRIVATE_KEY, sealed),
    renderLog: createLogRenderer(),
    ggeConfig,
    versionRefused: () => env.GAME_CLIENT_BUILD || clientBuild.refused(),
    humanizeFor: humanizeFor(env),
    runnerVersion: VERSION,
    startGapMs: env.START_GAP_MS,
    maxAccounts: env.MAX_ACCOUNTS,
})

const lock = await acquireRunnerLock(db.$pool, {
    onLost: async error => {
        // Postgres has already freed the lock and another runner may log these accounts in, so stop ours first.
        console.error("Lost the runner lock's connection; stopping every bot and exiting.", error)
        await Promise.race([
            supervisor.stopAll("runner_lost").then(() => actionFeed.flush()).then(() => store.flush()).catch(e => console.error("stopping the bots failed", e)).then(() => warnings.flush()),
            new Promise(resolve => setTimeout(resolve, 20_000)),
        ])
        process.exit(1)
    },
})
if (!lock) {
    console.error("Another runner holds the lock; exiting so no account logs in twice.")
    await warnings.flush()
    await db.$pool.end()
    process.exit(1)
}

await store.recoverFromLastRun()

if (env.REFRESH_GAME_DATA)
    await refreshGameData(paths.data)
if (!env.GAME_CLIENT_BUILD)
    await clientBuild.start()
for (const { zoneId, names, ...server } of await readServers(paths.data)) {
    zoneIds.set(server.id, zoneId)
    if (names)
        serverNames.set(server.id, names)
    await db.insert(servers).values(server).onConflictDoUpdate({ target: servers.id, set: { ...server, updatedAt: sql`now()` } })
}
async function publishGameData() {
    await publishGameItems(db, await readGameItems(paths.data))
    await publishStoreNames(db, await readStoreNames(paths.data))
    shopData = await readShopData(paths.data)
}
await publishGameData()
async function followGameData() {
    try {
        if ((await refreshGameData(paths.data)).itemsChanged)
            await publishGameData()
    } catch (error) {
        console.error("refreshing game data failed", error)
    }
}

const registry = readPluginRegistry(ggeConfig)
await publishCatalog(db, registry.catalog)

const metrics = createMetrics({ db, heapSizes: () => supervisor.heapSizes() })
applyMetrics = metrics.apply
const metricsServer = await serveMetrics(metrics.registry, env.METRICS_PORT)

let reconciling: Promise<void> | undefined
let again = false
/** Fires a reconcile just after the next schedule edge, so a window doesn't wait for the 30-second one. */
let edgeTimer: NodeJS.Timeout | undefined
async function reconcile() {
    if (reconciling) {
        again = true
        return reconciling
    }
    reconciling = (async () => {
        do {
            again = false
            await assignProxies(db)
            const wanted = await loadSpecs(db, registry, new Date(), { proxyRequired: env.PROXY_REQUIRED })
            supervisor.reconcile(wanted)
            clearTimeout(edgeTimer)
            const delay = edgeDelayMs(wanted.nextChange, Date.now(), LIVENESS.intervalMs)
            edgeTimer = delay === undefined ? undefined : setTimeout(() => void reconcile(), delay)
        } while (again)
    })().catch(error => console.error("reconcile failed", error)).finally(() => { reconciling = undefined })
    return reconciling
}

// The lock's connection doubles as the listener: if it drops, we lose both together.
await storeDesk.start()
lock.client.on("notification", ({ channel, payload }) => void (channel === CHANNELS.store ? storeDesk.take(payload ?? "") : reconcile()))
await lock.client.query(`listen ${CHANNELS.desired}`)
await lock.client.query(`listen ${CHANNELS.store}`)

const startedAt = new Date()
const timers = [
    setInterval(() => {
        supervisor.checkLiveness()
        void reconcile()
    }, LIVENESS.intervalMs),
    setInterval(() => void channelCodes.tick().catch(error => console.error("posting channel codes failed", error)), 2000),
    setInterval(() => void store.beat(startedAt, VERSION, supervisor.running).catch(e => console.error("heartbeat failed", e)), 10_000),
    setInterval(() => void runPrunes(prunes(db, { auditDays: env.AUDIT_RETENTION_DAYS })), 3600_000),
    ...env.REFRESH_GAME_DATA ? [setInterval(() => void followGameData(), 3600_000)] : [],
]
await store.beat(startedAt, VERSION, 0)
await reconcile()
console.log(`runner ${VERSION} started`)

for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.once(signal, async () => {
        timers.forEach(clearInterval)
        clientBuild.stop()
        clearTimeout(edgeTimer)
        metricsServer.close()
        await supervisor.stopAll("deploy")
        await storeDesk.flush()
        await actionFeed.flush()
        await store.flush()
        await lock.release()
        await status.flush()
        status.stop()
        await discord.stop().catch(error => console.error("stopping Discord failed", error))
        await warnings.flush()
        await db.$pool.end()
        process.exit(0)
    })
