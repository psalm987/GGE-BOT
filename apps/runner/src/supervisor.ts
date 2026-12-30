import { createRequire } from "node:module"
import {
    BotActionReport, BotNotice, EventStarted, GameRefusal, LoginCooldown, PluginFinished, PluginMemoryWrite, PluginState, WheelSpun, type FeedAction, type PluginFinishReason, type PluginMemory,
} from "@gge/contracts"
import type { ActionFeed, QueuedLine } from "./action-feed.ts"
import type { BotSpec, Wanted } from "./specs.ts"
import type { GameLogin } from "@gge/db"
import type { AccountEnding, BanFacts, EndNotice, LoginHold, StatusPatch } from "./store.ts"
import { resolveEventServer, type EventData } from "./event-server.ts"
import { countReport, sessionToCount, type StoredSession } from "./farm-session.ts"
import type { EventAlerts } from "./event-alerts.ts"
import type { GgeTracker } from "./gge-tracker.ts"
import { CRASHED, EVENT_SERVER_NOT_FOUND, LOGIN_COOLDOWN, LOGIN_NOT_SAVED, OUT_OF_MEMORY, SHUTOFF, STOPPED_RESPONDING, type StatusEvent } from "./discord-status.ts"

const require = createRequire(import.meta.url)
const Action = require("@gge/bot-core/actions.json") as Record<string, number>
const { isRefusalLine } = require("@gge/bot-core/refusalLog.js") as { isRefusalLine(parts: unknown, command: string, error: string): boolean }

/** The part of worker_threads.Worker the supervisor uses. */
export interface WorkerLike {
    postMessage(message: unknown): void
    terminate(): Promise<number>
    on(event: "message", listener: (message: unknown[]) => void): this
    on(event: "error", listener: (error: Error) => void): this
    once(event: "exit", listener: (code: number) => void): this
    off(event: "message", listener: (message: unknown[]) => void): this
    getHeapStatistics?(): Promise<{ used_heap_size: number }>
}

/** `schedule` is a stop because the account's run window closed; the account is still wanted. */
export type EndReason = "stopped" | "restart" | "crash" | "error" | "stale" | "banned" | "auth_failed" | "shutoff" | "deploy" | "runner_lost" | "schedule"

/**
 * The status a stop on purpose leaves. An error from the window that just closed says nothing about the next one. Only
 * the player's stop ends the session: a closed run window, a restart or a deploy carries on with it.
 */
const stoppedBy = (reason: EndReason): StatusPatch =>
    reason === "schedule" ? { actualState: "stopped", lastError: null } : reason === "stopped" ? { actualState: "stopped", endSession: true } : { actualState: "stopped" }

/** Why a worker says it is stopping. */
type BotStopped = { state: string; reason: string; bannedUntil?: number }
/** The game turned the login down for good: trying again can't help. */
type Terminal = BotStopped & { state: "banned" | "auth_failed" }
const isTerminal = (said: BotStopped): said is Terminal => said.state === "banned" || said.state === "auth_failed"

/** Why a run is ending on its own, learned before the worker's exit is handled. */
type Failure = { endReason: "error" | "stale"; message: string }

/**
 * Whose doing an unexpected end is, which decides how long to wait and whether it counts toward giving up on the account.
 * Counted failures never stop an account while the fleet is failing together, so a bad deploy doesn't stop every bot.
 * - account: counts, with backoff.
 * - outside: the game, the network, the client version, the event server or a proxy. Backoff forever, so a game outage
 *   never stops a player's bot.
 * - player: the player opened the account on another device. The bot steps aside for a while, and it never counts.
 * - inGame: the game refused something serious, such as too many armies out. A long pause, and it counts.
 * - cooldown: the game told the account to wait before it logs in again. The game's wait, and it counts, so a login the
 *   game keeps holding back is given up on.
 */
export type Blame = "account" | "outside" | "player" | "inGame" | "cooldown"

/** A worker's reason for failing to reach or sign in to its proxy starts with this. */
const PROXY_FAILURE = "PROXY_"

/** The game no longer lets in the client build the bot announced. */
const VERSION_REFUSED = "CLIENT_VERSION_REJECTED"

const BLAME = new Map<string, Blame>([
    [VERSION_REFUSED, "outside"], [EVENT_SERVER_NOT_FOUND, "outside"], [LOGIN_NOT_SAVED, "outside"], ["CONNECTION_STALE", "outside"], ["LOGIN_TIMEOUT", "outside"], ["TOO_MANY_TIMEOUTS", "outside"],
    ["KICKED", "player"],
    [LOGIN_COOLDOWN, "cooldown"],
    ["tooManyImportantErrors", "inGame"], ["MOVEMENT_HAS_NO_UNITS", "inGame"], ["CANT_START_NEW_ARMIES", "inGame"],
])
const OUTSIDE_PREFIXES = [PROXY_FAILURE, "SOCKET_ERROR:"]

const MINUTE = 60_000

/** The waits that protect the account: from the player, from the game, and from logging in too often. */
export const WAITS = {
    /** After another login took the account. Doubled for each earlier kick within the reconnect window, up to 8 times. */
    kickedMs: 5 * MINUTE,
    /** After an in-game problem. */
    inGameMs: 30 * MINUTE,
    /** No two logins of one account closer than this, however they were started. */
    loginGapMs: MINUTE,
    /** A read of the saved next logins that takes longer than this failed, and is tried again. */
    loginReadMs: 15_000,
    /** A counted failure with this many counted reconnects already in the window stops the account. */
    reconnectsPerWindow: 6,
    reconnectWindowMs: 60 * MINUTE,
    /** An account logs in at a random moment this long after the game's maintenance ends, so accounts don't all log in at once. */
    afterMaintenanceMs: [MINUTE, 4 * MINUTE] as [number, number],
    /** How often an account waiting out a maintenance reads the file again, to notice an end that moved. */
    maintenanceRecheckMs: 10 * MINUTE,
}

type Reconnect = { at: number; blame: Blame }

type StatusDetail<E = StatusEvent> = E extends unknown ? Omit<E, "account" | "server"> : never
type Stopped = Omit<Extract<StatusDetail, { kind: "stopped" }>, "kind">

/** How the runner answers one class of failure. */
type RetryPolicy = {
    counts: boolean
    /** `recent` is this account's reconnects within the window, oldest first. */
    delayMs(recent: Reconnect[]): number
    status(why: string, delayMs: number): StatusPatch
    line(attempt: number, delayMs: number): StatusDetail
}

/** `ms` moved at random by up to `fraction` of itself either way. */
const spread = (ms: number, fraction: number) => Math.round(ms * (1 - fraction + Math.random() * 2 * fraction))
const minutes = (ms: number) => Math.max(1, Math.round(ms / MINUTE))
const seconds = (ms: number) => Math.ceil(ms / 1000)

const reconnecting: RetryPolicy["line"] = (attempt, delayMs) => ({ kind: "reconnecting", attempt, delayS: seconds(delayMs) })
const waitingForGame = (delayMs: number): StatusPatch =>
    ({ actualState: "starting", lastError: `The game asked to wait before logging in; trying again in ${seconds(delayMs)}s` })

/** Names match in any case, as game_accounts_server_name compares them. */
const loginKey = ({ serverId, name }: GameLogin) => `${serverId}:${name.toLowerCase()}`

/** The short-lived worker that looks up the event server stopped, for the reason it reported. */
class ProbeFailed extends Error {
    readonly said: BotStopped
    constructor(said: BotStopped) {
        super(`the event server probe stopped: ${said.reason}`)
        this.said = said
    }
}

/** The short-lived worker that looks up the event server was told by the game to wait before it logs in. */
class ProbeCooldown extends Error {
    readonly waitS: number
    constructor(waitS: number) {
        super(`the event server probe has to wait ${waitS}s to log in`)
        this.waitS = waitS
    }
}

/** Saving when the account may next log in failed, so it doesn't log in now. */
class LoginNotSaved extends Error {
    constructor(cause: unknown) {
        super("saving the next login failed", { cause })
    }
}

const pluginKeys = (plugins: BotSpec["plugins"]) => JSON.stringify(Object.keys(plugins).sort())

/**
 * Whether the account's plugins changed in a way only a new worker can follow: one was turned on, or one was turned off
 * that is still at work in the current worker. An event plugin that finished sits idle, so turning it off is not.
 */
function reloads(bot: Bot, spec: BotSpec) {
    const before = Object.keys(bot.spec.plugins)
    return Object.keys(spec.plugins).some(key => !before.includes(key))
        || before.some(key => !(key in spec.plugins) && !bot.finished?.has(key))
}

export function blameFor(why: string): Blame {
    return BLAME.get(why) ?? (OUTSIDE_PREFIXES.some(prefix => why.startsWith(prefix)) ? "outside" : "account")
}

/** How often checkLiveness expects to be called, and what it tolerates. */
export const LIVENESS = { intervalMs: 30_000, staleMs: 90_000, maxLagMs: 15_000 }

/**
 * An account is given up on after `failures` counted failures in a row over at
 * least `minAgeMs`. A fleet outage puts that on hold: at least `outageMinBots`
 * accounts ended early within `outageWindowMs`, and they are at least
 * `outageShare` of the accounts started in that window.
 */
export const GIVE_UP = { failures: 8, minAgeMs: 30 * 60_000, outageWindowMs: 10 * 60_000, outageMinBots: 5, outageShare: 0.5 }

const TWIN_RECHECK_MS = 3 * 60_000

/** `login` is the game account's loginKey. */
type Hold = { until: number; blame: "player" | "inGame"; why: string; playerKey: string; login: string }

/**
 * One run's report that the game let its bot in, which starts the time of a licence that waited for it. `login` is what the
 * worker signed in with: by the time the report is written, a rename may have changed the bot's spec.
 */
type SignIn = { runId: Promise<number | undefined>; ownerId: string; login: GameLogin; state: "none" | "due" | "saved"; saving?: Promise<void> }

type Bot = {
    spec: BotSpec
    worker?: WorkerLike
    /** The playerKey the current worker started with. */
    startedFor?: string
    /** The plugins the current worker loaded when it started. */
    loaded?: Set<string>
    /** The event plugins of the current worker that said they are done. They sit idle, so switching them off needs no new login. */
    finished?: Set<string>
    startedAt?: number
    /** When the current worker last sent anything. */
    lastBeat?: number
    /**
     * Automatic reconnects within WAITS.reconnectWindowMs. They set the backoff and the reconnect cap. A long run doesn't
     * clear them, so a fault that comes back every quarter of an hour still adds up.
     */
    reconnects: Reconnect[]
    /** The game maintenance this account is waiting out, and when it will log in after it. */
    maintenance?: { end: number; loginAt: number }
    retryTimer?: NodeJS.Timeout
    terminal?: Terminal
    failure?: Failure
    /** The proxy the newest worker connects through, which its outcome is reported against. */
    proxyId?: string
    /** The newest run's id, which names that run's ending in a notification. */
    runId?: Promise<number | undefined>
    /** The newest run's sign-in, once the game let its bot in. */
    signIn?: SignIn
    /** Settles once the current worker's exit has been recorded. */
    exited?: Promise<void>
    /** What the bot gained since the player started it, counted from each worker's status reports. */
    session?: StoredSession
    justLogged?: { line: QueuedLine; parts: unknown }
}

export type SupervisorDeps = {
    spawn: (workerData: Record<string, unknown>) => WorkerLike
    store: {
        openRun(accountId: string): Promise<number | undefined>
        runLoggedIn(id: number | undefined, ownerId: string, login: GameLogin): Promise<void>
        closeRun(id: number | undefined, reason: string, error?: string | null): Promise<void>
        setStatus(accountId: string, patch: StatusPatch): Promise<void>
        setPluginState(accountId: string, plugin: string, state: PluginState): Promise<void>
        notifyOwner(accountId: string, notice: BotNotice): Promise<void>
        finishPlugin(accountId: string, plugin: string, reason: PluginFinishReason): Promise<void>
        touchHeartbeat(accountId: string): Promise<void>
        endAccount(accountId: string, ending: AccountEnding): Promise<void>
        /** Saves what the bot was doing before a ban, for the admin app. */
        recordBan(accountId: string, ban: BanFacts): Promise<void>
        proxyOk(proxyId: string): Promise<void>
        proxyFailed(proxyId: string, error: string, options: { counts: boolean }): Promise<void>
        log(accountId: string, level: number, parts: unknown, message: string): QueuedLine
        /** The account's stored session, which a starting bot carries on with while it is open. */
        session?(accountId: string): Promise<unknown>
        noteRefusal(accountId: string, refusal: GameRefusal): void
        addWheelPrizes(accountId: string, spin: WheelSpun): Promise<void>
        /** The day's wheel spins in the last status report, which a starting bot counts against its daily spin limit. */
        wheelSpins?(accountId: string): Promise<unknown>
        /** What each plugin kept on the account in earlier runs, which a starting bot is handed. */
        pluginMemory?(accountId: string): Promise<PluginMemory>
        /** The live map's feed earlier runs left, which a starting bot's actions are added to. */
        recentActions?(accountId: string): Promise<FeedAction[]>
        rememberForPlugin(accountId: string, write: PluginMemoryWrite): Promise<boolean>
        loginHolds(): Promise<(GameLogin & LoginHold)[]>
        /** Saves the game login's next login, unless a later one is saved already. */
        holdLogin(login: GameLogin, hold: LoginHold): Promise<void>
    }
    /** Opens a sealed game password or proxy URL. */
    openSealed: (sealed: Buffer) => string
    renderLog: (parts: unknown) => string
    ggeConfig: Record<string, unknown>
    /** The game refused a bot's client build. The next login reads ggeConfig again. */
    versionRefused?: () => void
    /** The humanize flags an account's worker gets as ggeConfig.humanize. */
    humanizeFor?: (accountId: string) => Record<string, boolean>
    /** This runner's version, which a ban report names. */
    runnerVersion?: string
    startGapMs: number
    maxAccounts: number
    backoff?: { baseMs: number; maxMs: number }
    /** A run this long is healthy: what came before it is forgotten. */
    stableMs?: number
    liveness?: Partial<typeof LIVENESS>
    giveUp?: Partial<typeof GIVE_UP>
    waits?: Partial<typeof WAITS>
    /** When the game's maintenance on this account's server ends, in ms since the epoch, or undefined when there is none. */
    maintenanceEndsAt?: (spec: BotSpec) => Promise<number | undefined>
    eventTimeoutMs?: number
    /** The clock, in ms since the epoch. */
    now?: () => number
    logger?: Pick<Console, "warn" | "error">
    /** Receives each worker's metric batch. */
    onMetrics?: (batch: never) => void
    /** The shared Discord connection: takes each worker's Action.Discord requests and answers on its port. */
    discord?: {
        request(port: Pick<WorkerLike, "postMessage">, ownerId: string, payload: unknown): void
        release(port: Pick<WorkerLike, "postMessage">): void
    }
    status?: { post(ownerId: string, channelId: string | null, event: StatusEvent): void }
    eventAlerts?: Pick<EventAlerts, "start">
    /**
     * The Store's channel: takes each worker's Action.Store answers and Action.ShopListed lists, and learns when a worker
     * is gone.
     */
    storeDesk?: {
        answer(port: Pick<WorkerLike, "postMessage">, payload: unknown): void
        listed(serverId: number, payload: unknown): void
        release(port: Pick<WorkerLike, "postMessage">): void
    }
    /** The shared gge-tracker.com timetables: answers each worker's Action.GgeTracker requests for its account. */
    ggeTracker?: Pick<GgeTracker, "answer">
    /** Each account's latest actions for the live map's feed, linked to their log lines. */
    actionFeed?: Pick<ActionFeed, "seed" | "report" | "refused" | "logged">
}

export function workerDataFor(spec: BotSpec, password: string, ggeConfig: Record<string, unknown>, proxyUrl?: string) {
    return {
        ...(proxyUrl && { proxyUrl }),
        name: spec.name,
        pass: password,
        gameURL: spec.host,
        gameServer: spec.zone,
        gameID: spec.serverId,
        externalEvent: spec.externalEvent,
        plugins: spec.plugins,
        ggeConfig,
    }
}

/**
 * Owns one worker per account the database wants running. reconcile() moves
 * toward the wanted set; worker messages and exits move each bot through
 * starting, running, stopped, and retry-with-backoff.
 */
export class Supervisor {
    readonly bots = new Map<string, Bot>()
    private queue: string[] = []
    private draining: Promise<void> | undefined
    /**
     * When the last start from the queue finished, on the timers' clock rather than `now`, which a test may freeze. It
     * outlives each drain, so starts released by separate retry timers are startGapMs apart as well.
     */
    private lastStartDone = -Infinity
    /** Wanted accounts left unstarted for lack of room, told so once. */
    private readonly atCapacity = new Set<string>()
    private readonly refused = new Set<string>()
    /**
     * Failures in a row that count toward giving up, by account id. A streak outlives the bot, so sleeping between
     * run windows doesn't end it. It ends when a run lasts stableMs, the account's login changes, the account is
     * no longer wanted, or the runner gives up.
     */
    private readonly streaks = new Map<string, { count: number; since: number; restartKey: string }>()
    /**
     * Waits that protect a player: they are playing on another device, or something in the game needs them. One outlives
     * the bot's restarts, so an admin's block can't log a bot in over them, and ends when the player changes something.
     */
    private readonly holds = new Map<string, Hold>()
    /** Sleeping accounts whose stale error is being cleared right now. */
    private readonly clearing = new Set<string>()
    /** Set by stopAll: a reconcile still in flight must not start bots during shutdown. */
    private closed = false
    private readonly endReasons = new WeakMap<WorkerLike, EndReason>()
    /** Workers that have exited. A bot still names its worker until its run is closed. */
    private readonly exited = new WeakSet<WorkerLike>()
    /** Store writes and stops started from events, so shutdown can wait for them. */
    private readonly inFlight = new Set<Promise<unknown>>()
    private readonly backoff: { baseMs: number; maxMs: number }
    private readonly stableMs: number
    private readonly liveness: typeof LIVENESS
    private readonly giveUp: typeof GIVE_UP
    private readonly waits: typeof WAITS
    private readonly policies: Record<Blame, RetryPolicy>
    private lastLivenessCheck: number | undefined
    /** By loginKey, so an account's row and its event twin wait for each other's logins. */
    private readonly nextLogin = new Map<string, LoginHold>()
    /** While the saved next logins are unread, no account logs in; the first start from retryAt on reads them again. */
    private unread: { retryAt: number; failures: number } | undefined = { retryAt: 0, failures: 0 }
    /** When each account last started and last ended early, to tell one broken account from a fleet outage. */
    private readonly lastStart = new Map<string, number>()
    private readonly lastEarlyEnd = new Map<string, number>()
    private readonly log: Pick<Console, "warn" | "error">
    private readonly now: () => number

    private readonly deps: SupervisorDeps

    constructor(deps: SupervisorDeps) {
        this.deps = deps
        this.backoff = deps.backoff ?? { baseMs: 5_000, maxMs: 5 * 60_000 }
        this.stableMs = deps.stableMs ?? 10 * 60_000
        this.liveness = { ...LIVENESS, ...deps.liveness }
        this.giveUp = { ...GIVE_UP, ...deps.giveUp }
        this.waits = { ...WAITS, ...deps.waits }
        this.log = deps.logger ?? console
        this.now = deps.now ?? Date.now
        const backoff: RetryPolicy["delayMs"] = recent => spread(Math.min(this.backoff.maxMs, this.backoff.baseMs * 2 ** recent.length), 0.5)
        const retrying: RetryPolicy["status"] = (why, delayMs) => ({ actualState: "error", lastError: `${why}; retrying in ${seconds(delayMs)}s` })
        this.policies = {
            account: { counts: true, delayMs: backoff, status: retrying, line: reconnecting },
            outside: { counts: false, delayMs: backoff, status: retrying, line: reconnecting },
            player: {
                counts: false,
                delayMs: recent => spread(this.waits.kickedMs * 2 ** Math.min(recent.filter(r => r.blame === "player").length, 3), 0.2),
                status: (_, delayMs) => ({ actualState: "starting", lastError: `Paused: you're playing on another device. Back in ${minutes(delayMs)} min` }),
                line: reconnecting,
            },
            inGame: {
                counts: true,
                delayMs: () => spread(this.waits.inGameMs, 0.2),
                status: (why, delayMs) => ({ actualState: "error", lastError: `${why}; paused in the game, reconnecting in ${minutes(delayMs)} min` }),
                line: reconnecting,
            },
            cooldown: { counts: true, delayMs: () => 0, status: (_, delayMs) => waitingForGame(delayMs), line: (_, delayMs) => ({ kind: "loginCooldown", waitS: seconds(delayMs) }) },
        }
    }

    /** The account's worker while it runs. */
    workerOf(accountId: string): Pick<WorkerLike, "postMessage"> | undefined {
        const worker = this.bots.get(accountId)?.worker
        return worker && !this.exited.has(worker) ? worker : undefined
    }

    get running() {
        return [...this.bots.values()].filter(b => b.worker).length
    }

    /** V8 heap in use by each live worker, for the memory gauge. */
    async heapSizes() {
        const workers = [...this.bots.values()].flatMap(b => b.worker?.getHeapStatistics ? [b.worker] : [])
        const stats = await Promise.allSettled(workers.map(w => w.getHeapStatistics!()))
        return stats.flatMap(s => s.status === "fulfilled" ? [s.value.used_heap_size] : [])
    }

    reconcile({ specs, sleeping, staleErrors }: Wanted) {
        if (this.closed)
            return
        // A bot's own stop clears its status, so only accounts without one are cleared here.
        for (const id of staleErrors)
            if (!this.bots.has(id))
                this.clearStaleError(id)
        for (const [id, bot] of this.bots)
            if (!specs.has(id)) {
                // Dropping the bot drops its retry timer and backoff with it. Its failure streak stays while it sleeps.
                this.bots.delete(id)
                this.track(this.stop(bot, sleeping.has(id) ? "schedule" : "stopped"))
            }
        for (const id of this.streaks.keys())
            if (!specs.has(id) && !sleeping.has(id))
                this.streaks.delete(id)
        for (const [id, hold] of this.holds)
            // A bot that is still here settles its hold below, as not every change restarts it.
            if (!sleeping.has(id) && !this.bots.has(id) && specs.get(id)?.playerKey !== hold.playerKey)
                this.holds.delete(id)
        for (const id of this.atCapacity)
            if (!specs.has(id))
                this.atCapacity.delete(id)
        for (const id of this.refused)
            if (!specs.get(id)?.refusal)
                this.refused.delete(id)
        for (const spec of specs.values()) {
            if (spec.refusal) {
                const running = this.bots.get(spec.accountId)
                const reason = spec.refusal
                if (running) {
                    this.bots.delete(spec.accountId)
                    running.spec = spec
                    this.say(running, { kind: "stopped", reason })
                    // Stopping writes "stopped"; the refusal goes on top of it.
                    this.track(this.stop(running, "stopped").then(() => this.tellRefused(spec.accountId, reason)))
                } else {
                    this.tellRefused(spec.accountId, reason)
                }
                continue
            }
            const bot = this.bots.get(spec.accountId)
            if (!bot) {
                if (this.bots.size >= this.deps.maxAccounts) {
                    this.tellAtCapacity(spec.accountId)
                    continue
                }
                this.atCapacity.delete(spec.accountId)
                this.bots.set(spec.accountId, { spec, reconnects: [] })
                this.enqueue(spec.accountId)
            } else if (bot.spec.restartKey !== spec.restartKey || reloads(bot, spec)) {
                // Earlier kicks still lengthen the next wait, unless the player changed something.
                const sameChoice = bot.spec.playerKey === spec.playerKey
                bot.reconnects = sameChoice ? bot.reconnects.filter(r => r.blame === "player") : []
                if (!sameChoice)
                    this.holds.delete(spec.accountId)
                bot.spec = spec
                this.track(this.restart(bot))
            } else if (bot.spec.optionsKey !== spec.optionsKey) {
                this.keepWaiting(bot, spec)
                bot.spec = spec
                bot.worker?.postMessage([Action.SetPluginOptions, { plugins: spec.plugins }])
            } else {
                this.keepWaiting(bot, spec)
                bot.spec = spec
            }
        }
    }

    /** The player changed something that restarts nothing, such as a blocked plugin, so a wait for them goes on. */
    private keepWaiting(bot: Bot, { accountId, playerKey }: BotSpec) {
        const hold = this.holds.get(accountId)
        if (hold)
            hold.playerKey = playerKey
        if (bot.startedFor === bot.spec.playerKey)
            bot.startedFor = playerKey
    }

    /** A sleeping account's status still says error, which is about a window that has closed. */
    private clearStaleError(id: string) {
        if (this.clearing.has(id))
            return
        this.clearing.add(id)
        this.track(this.deps.store.setStatus(id, stoppedBy("schedule")).finally(() => this.clearing.delete(id)))
    }

    private tellRefused(id: string, reason: string) {
        if (this.refused.has(id))
            return
        this.refused.add(id)
        this.track(this.deps.store.setStatus(id, { actualState: "error", lastError: reason }).catch(error => {
            this.refused.delete(id)
            throw error
        }))
    }

    private tellAtCapacity(id: string) {
        if (this.atCapacity.has(id))
            return
        this.atCapacity.add(id)
        this.track(this.deps.store.setStatus(id, { actualState: "error", lastError: "The runner is at capacity" }).catch(error => {
            this.atCapacity.delete(id)
            throw error
        }))
    }

    /**
     * Ends every worker that has sent nothing for staleMs, so its exit is
     * recorded as "stale" and retried. Call every LIVENESS.intervalMs.
     * Returns the accounts it ended.
     */
    checkLiveness(now = this.now()) {
        const { intervalMs, staleMs, maxLagMs } = this.liveness
        const late = this.lastLivenessCheck !== undefined && now - this.lastLivenessCheck > intervalMs + maxLagMs
        this.lastLivenessCheck = now
        // A late check means this thread was too busy to read the workers' messages, so their silence proves nothing.
        if (late)
            return []
        const stale = [...this.bots.values()].filter(bot => bot.worker && now - (bot.lastBeat ?? now) > staleMs)
        for (const bot of stale) {
            bot.failure ??= { endReason: "stale", message: STOPPED_RESPONDING }
            void bot.worker!.terminate()
        }
        return stale.map(bot => bot.spec.accountId)
    }

    async stopAll(reason: EndReason) {
        this.closed = true
        const bots = [...this.bots.values()]
        this.bots.clear()
        this.queue = []
        await this.draining
        await Promise.all(bots.map(bot => this.stop(bot, reason)))
        while (this.inFlight.size)
            await Promise.allSettled(this.inFlight)
    }

    private track(work: Promise<unknown>) {
        const tracked: Promise<unknown> = work
            .catch(error => this.log.error("store write failed", error))
            .finally(() => this.inFlight.delete(tracked))
        this.inFlight.add(tracked)
    }

    private say(bot: Bot, event: StatusDetail) {
        this.deps.status?.post(bot.spec.ownerId, bot.spec.statusChannel, { account: bot.spec.name, server: bot.spec.serverLabel, ...event } as StatusEvent)
    }

    private enqueue(id: string) {
        if (!this.queue.includes(id))
            this.queue.push(id)
        void this.drain()
    }

    private drain() {
        this.draining ??= (async () => {
            while (this.queue.length) {
                const wait = this.lastStartDone + this.deps.startGapMs - performance.now()
                if (wait > 0) {
                    await new Promise(r => setTimeout(r, wait))
                    continue
                }
                await this.start(this.queue.shift()!).catch(error => this.log.error("start failed", error))
                this.lastStartDone = performance.now()
            }
        })().finally(() => { this.draining = undefined })
        return this.draining
    }

    private async stop(bot: Bot, reason: EndReason) {
        clearTimeout(bot.retryTimer)
        bot.retryTimer = undefined
        this.queue = this.queue.filter(id => id !== bot.spec.accountId)
        const worker = bot.worker
        if (!worker) {
            if (!bot.terminal && reason !== "restart")
                await this.deps.store.setStatus(bot.spec.accountId, stoppedBy(reason))
            return
        }
        this.endReasons.set(worker, reason)
        const exited = bot.exited
        await worker.terminate()
        await exited
        if (bot.worker === worker)
            bot.worker = undefined
    }

    private async restart(bot: Bot) {
        await this.stop(bot, "restart")
        if (this.bots.get(bot.spec.accountId) === bot)
            this.enqueue(bot.spec.accountId)
    }

    private async start(id: string) {
        const bot = this.bots.get(id)
        if (!bot || bot.worker || bot.retryTimer)
            return
        const wait = await this.loginWait(bot)
        if (this.bots.get(id) !== bot || bot.worker)
            return
        if (wait)
            return this.retryIn(bot, wait.ms, wait.status)
        const spec = bot.spec
        const superseded = () => this.bots.get(id) !== bot || bot.worker !== undefined || bot.spec.restartKey !== spec.restartKey
        const { openSealed } = this.deps
        let workerData: Record<string, unknown> = workerDataFor(spec, openSealed(spec.passwordSealed), { ...this.deps.ggeConfig, humanize: this.deps.humanizeFor?.(spec.accountId) ?? {} }, spec.proxy ? openSealed(spec.proxy.urlSealed) : undefined)
        bot.proxyId = spec.proxy?.id
        if (spec.externalEvent) {
            let lookupError: unknown
            const target = await this.findEventServer(bot, workerData, superseded).catch(error => {
                lookupError = error
                if (error instanceof ProbeCooldown)
                    this.holdForGame(spec, error.waitS)
                return null
            })
            if (superseded())
                return
            if (lookupError instanceof ProbeCooldown)
                return this.failed(bot, LOGIN_COOLDOWN)
            if (lookupError instanceof LoginNotSaved)
                return this.notSaved(bot, lookupError)
            const said = lookupError instanceof ProbeFailed ? lookupError.said : undefined
            if (said && isTerminal(said)) {
                // The probe has no run of its own, and an earlier start's must not be named for it.
                bot.runId = undefined
                return this.endRefused(bot, said)
            }
            if (lookupError)
                this.log.warn("event server lookup failed", lookupError)
            if (!target)
                return this.failed(bot, said?.reason.startsWith(PROXY_FAILURE) ? said.reason : EVENT_SERVER_NOT_FOUND)
            workerData = { ...workerData, gameURL: target.host, gameServer: target.zone, tempServerData: target.data }
        }
        if (superseded())
            return
        const stored = bot.session ?? await this.deps.store.session?.(id).catch(error => {
            this.log.warn("reading the session failed; a new one starts", error)
            return undefined
        })
        if (superseded())
            return
        bot.session = sessionToCount(stored, this.now())
        // Written before the worker exists, so nothing it reports can be overwritten by it.
        await this.deps.store.setStatus(id, { actualState: "starting", lastError: null, bannedUntil: null, pluginStates: {}, session: bot.session })
        if (superseded())
            return
        const [wheelSpins, pluginMemory, actions] = await Promise.all([
            this.deps.store.wheelSpins?.(id).catch(error => {
                this.log.warn("reading the day's wheel spins failed; the daily spin limit starts from nothing", error)
                return undefined
            }),
            this.deps.store.pluginMemory?.(id).catch(error => {
                this.log.warn("reading the plugins' memory failed; they start from nothing", error)
                return undefined
            }),
            this.deps.store.recentActions?.(id).catch(error => {
                this.log.warn("reading the live map's feed failed; it starts from nothing", error)
                return undefined
            }),
        ])
        if (superseded())
            return
        if (actions)
            this.deps.actionFeed?.seed(id, actions)
        const { plugins } = bot.spec
        const replugged = () => pluginKeys(bot.spec.plugins) !== pluginKeys(plugins)
        workerData = { ...workerData, plugins, ...(wheelSpins !== undefined && { wheelSpins }), ...(pluginMemory && { pluginMemory }) }

        let worker: WorkerLike | undefined
        try {
            worker = await this.logIn(spec, workerData, () => superseded() || replugged())
        } catch (error) {
            if (!(error instanceof LoginNotSaved))
                throw error
            return superseded() ? undefined : this.notSaved(bot, error)
        }
        if (!worker) {
            // The new plugins may have come without a restart of their own, so this start asks for the next one.
            if (!superseded())
                this.enqueue(id)
            return
        }
        bot.worker = worker
        bot.startedFor = bot.spec.playerKey
        bot.loaded = new Set(Object.keys(plugins))
        bot.finished = new Set()
        bot.startedAt = bot.lastBeat = this.now()
        this.lastStart.set(id, bot.startedAt)
        bot.terminal = undefined
        bot.failure = undefined
        const runId = bot.runId = this.deps.store.openRun(id)
        const signIn: SignIn = bot.signIn = { runId, ownerId: spec.ownerId, login: { serverId: spec.serverId, name: spec.name }, state: "none" }
        worker.on("message", message => this.onMessage(bot, worker, message))
        worker.on("error", error => {
            // Emitted before "exit", so onExit records it as the run's error.
            if ((error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY")
                bot.failure = { endReason: "error", message: OUT_OF_MEMORY }
            this.log.error(`worker ${spec.name} failed`, error)
        })
        bot.exited = new Promise(resolve => worker.once("exit", () =>
            void this.onExit(bot, worker, signIn).catch(error => this.log.error("exit handling failed", error)).finally(resolve)))
    }

    private onMessage(bot: Bot, worker: WorkerLike, [type, payload, extra]: unknown[]) {
        const id = bot.spec.accountId
        const { store, actionFeed } = this.deps
        bot.lastBeat = this.now()
        const previous = bot.justLogged
        bot.justLogged = undefined
        switch (type) {
            case Action.Heartbeat:
                if ((payload as { phase?: string }).phase === "running")
                    this.track(store.touchHeartbeat(id))
                if (bot.signIn?.state === "due")
                    this.track(this.saveSignIn(bot.signIn))
                break
            case Action.GetLogs: {
                const line = store.log(id, Number(payload), extra, this.deps.renderLog(extra))
                bot.justLogged = { line, parts: extra }
                actionFeed?.logged(id, line)
                break
            }
            case Action.BotAction: {
                const action = BotActionReport.safeParse(payload)
                if (action.success)
                    actionFeed?.report(id, action.data)
                else
                    this.log.warn("dropped an invalid action", id)
                break
            }
            case Action.Metrics:
                this.deps.onMetrics?.(payload as never)
                break
            case Action.Discord:
                this.deps.discord?.request(worker, bot.spec.ownerId, payload)
                break
            case Action.GgeTracker:
                void this.deps.ggeTracker?.answer(bot.spec, payload).then(reply => {
                    if (reply && bot.worker === worker)
                        worker.postMessage([Action.GgeTracker, reply])
                }, error => this.log.warn("a gge-tracker request failed", id, error))
                break
            case Action.Store:
                this.deps.storeDesk?.answer(worker, payload)
                break
            case Action.ShopListed:
                this.deps.storeDesk?.listed(bot.spec.serverId, payload)
                break
            case Action.StatusUser:
                bot.session &&= countReport(bot.session, payload)
                this.track(store.setStatus(id, { resources: payload, heartbeat: true, session: bot.session }))
                break
            case Action.PluginStatus: {
                const { plugin, ...report } = (payload ?? {}) as { plugin?: unknown }
                const state = PluginState.safeParse(report)
                if (typeof plugin === "string" && plugin !== "" && plugin.length <= 64 && state.success)
                    this.track(store.setPluginState(id, plugin, state.data))
                else
                    this.log.warn("dropped an invalid plugin status", id)
                break
            }
            case Action.PluginMemory: {
                const write = PluginMemoryWrite.safeParse(payload)
                if (write.success && bot.loaded?.has(write.data.plugin))
                    this.track(store.rememberForPlugin(id, write.data).then(kept => {
                        if (!kept) this.log.warn("refused a plugin memory write over the size cap", id, write.data.plugin)
                    }))
                else
                    this.log.warn("dropped an invalid plugin memory write", id)
                break
            }
            case Action.WheelSpun: {
                const spin = WheelSpun.safeParse(payload)
                if (spin.success)
                    this.track(store.addWheelPrizes(id, spin.data))
                else
                    this.log.warn("dropped an invalid wheel spin", id)
                break
            }
            case Action.PluginFinished: {
                const finished = PluginFinished.safeParse(payload)
                if (finished.success && bot.spec.plugins[finished.data.plugin]?.eventOnly !== undefined) {
                    bot.finished?.add(finished.data.plugin)
                    this.track(store.finishPlugin(id, finished.data.plugin, finished.data.reason))
                } else
                    this.log.warn("dropped a PluginFinished from a plugin that isn't event-only", id)
                break
            }
            case Action.LoginCooldown: {
                const cooldown = LoginCooldown.safeParse(payload)
                if (cooldown.success) {
                    // The worker waits it out itself; this holds the next worker to it if the player restarts or this one dies.
                    this.holdForGame(bot.spec, cooldown.data.waitS)
                    if (this.bots.get(id) === bot)
                        this.say(bot, { kind: "loginCooldown", waitS: cooldown.data.waitS })
                } else
                    this.log.warn("dropped an invalid login cooldown", id)
                break
            }
            case Action.EventStarted: {
                const started = EventStarted.safeParse(payload)
                if (started.success)
                    void this.deps.eventAlerts?.start({
                        ownerId: bot.spec.ownerId, channelId: bot.spec.statusChannel, serverId: bot.spec.serverId, serverLabel: bot.spec.serverLabel, ...started.data,
                    })
                else
                    this.log.warn("dropped an invalid event start", id)
                break
            }
            case Action.GameRefusal: {
                const refusal = GameRefusal.safeParse(payload)
                if (refusal.success) {
                    store.noteRefusal(id, refusal.data)
                    const { command, error } = refusal.data
                    actionFeed?.refused(id, refusal.data, previous && isRefusalLine(previous.parts, command, error) ? previous.line : null)
                } else
                    this.log.warn("dropped an invalid game refusal", id)
                break
            }
            case Action.Notify: {
                const notice = BotNotice.safeParse(payload)
                if (notice.success)
                    this.track(store.notifyOwner(id, notice.data))
                else
                    this.log.warn("dropped an invalid notice", id)
                break
            }
            case Action.Started:
                this.track(store.setStatus(id, { actualState: "running", heartbeat: true }))
                if (bot.signIn?.state === "none") {
                    bot.signIn.state = "due"
                    this.track(this.saveSignIn(bot.signIn))
                }
                if (bot.proxyId)
                    this.track(store.proxyOk(bot.proxyId))
                break
            case Action.BotState: {
                const state = payload as BotStopped
                if (isTerminal(state)) {
                    this.endRefused(bot, state)
                } else {
                    bot.failure = { endReason: "error", message: state.reason }
                    this.track(store.setStatus(id, { actualState: "error", lastError: state.reason }))
                }
                break
            }
            case Action.KillBot:
                // Sent after a BotState, or alone by the shutoff timer plugin.
                if (!bot.terminal) {
                    // No status here: the worker's exit writes "stopped".
                    this.end(bot, {}, { kind: "shutoff" }, { reason: SHUTOFF })
                    this.forget(bot, "shutoff")
                }
                break
        }
    }

    /** The game refused the login with a ban or a wrong password: the account stops, and a ban is reported. */
    private endRefused(bot: Bot, said: Terminal) {
        const { state, reason } = said
        bot.terminal = said
        const bannedUntil = said.bannedUntil ? new Date(said.bannedUntil) : null
        this.end(bot, { actualState: state, lastError: reason, bannedUntil }, state === "banned"
            ? { kind: "banned", bannedUntil: bannedUntil?.toISOString() ?? null }
            : { kind: "auth_failed", lastError: reason }, { reason })
        if (state === "banned")
            this.recordBan(bot, reason, bannedUntil)
        this.forget(bot, state)
    }

    /** Stops the account for good and tells its owner why, as one write. */
    private end(bot: Bot, status: Omit<AccountEnding, "notification">, notice: EndNotice, said: Stopped) {
        const { runId } = bot
        this.say(bot, { kind: "stopped", ...said })
        this.track((async () => this.deps.store.endAccount(bot.spec.accountId, { ...status, notification: { ...notice, runId: await runId } }))())
    }

    /** Tracked on its own, so a report that fails is logged and changes nothing about the ban. */
    private recordBan(bot: Bot, reason: string, bannedUntil: Date | null) {
        const { runId, proxyId, spec: { accountId, plugins } } = bot
        const detectedAt = new Date(this.now())
        this.track((async () => this.deps.store.recordBan(accountId, {
            runId: await runId, reason, bannedUntil, detectedAt, plugins, proxyId,
            humanize: this.deps.humanizeFor?.(accountId) ?? {}, runnerVersion: this.deps.runnerVersion ?? "unknown",
        }))())
    }

    private forget(bot: Bot, reason: EndReason) {
        if (this.bots.get(bot.spec.accountId) === bot)
            this.bots.delete(bot.spec.accountId)
        this.track(this.stop(bot, reason))
    }

    /** Writes a sign-in that isn't saved yet. One that fails stays due, for the next heartbeat or the run's end to try again. */
    private saveSignIn(signIn: SignIn) {
        return signIn.saving ??= (async () => {
            try {
                await this.deps.store.runLoggedIn(await signIn.runId, signIn.ownerId, signIn.login)
                signIn.state = "saved"
            } finally {
                signIn.saving = undefined
            }
        })()
    }

    private async onExit(bot: Bot, worker: WorkerLike, signIn: SignIn) {
        this.exited.add(worker)
        this.deps.discord?.release(worker)
        this.deps.storeDesk?.release(worker)
        const intended = this.endReasons.get(worker)
        const failure = bot.failure
        const reason = intended ?? bot.terminal?.state ?? failure?.endReason ?? "crash"
        await signIn.saving?.catch(() => {})
        if (signIn.state === "due")
            await this.saveSignIn(signIn).catch(error => this.log.error("saving a sign-in failed for good", error))
        await this.deps.store.closeRun(await signIn.runId, reason, failure?.message ?? bot.terminal?.reason)
        if (bot.worker === worker)
            bot.worker = undefined
        if (intended) {
            if (intended !== "restart" && !bot.terminal)
                await this.deps.store.setStatus(bot.spec.accountId, stoppedBy(intended))
            // Kicked just before a restart that isn't the player's: the next start waits for them all the same.
            if (intended === "restart" && failure && bot.startedFor === bot.spec.playerKey) {
                const now = this.now()
                bot.reconnects = bot.reconnects.filter(r => now - r.at < this.waits.reconnectWindowMs)
                if (this.holdFor(bot, failure.message))
                    bot.reconnects.push({ at: now, blame: blameFor(failure.message) })
            }
            return
        }
        if (bot.terminal || this.bots.get(bot.spec.accountId) !== bot)
            return
        const now = this.now()
        if (now - (bot.startedAt ?? 0) > this.stableMs) {
            this.streaks.delete(bot.spec.accountId)
        } else {
            this.lastEarlyEnd.set(bot.spec.accountId, now)
        }
        const why = failure?.message ?? CRASHED
        this.say(bot, { kind: "connectionLost", reason: why })
        await this.failed(bot, why)
    }

    /** A start or run failed: retry it, unless this account has now failed often enough to give up on. */
    private async failed(bot: Bot, why: string) {
        const now = this.now()
        const { accountId } = bot.spec
        const restartKey = bot.spec.restartKey + JSON.stringify(Object.keys(bot.spec.plugins).sort())
        bot.failure = undefined
        if (why === VERSION_REFUSED)
            this.deps.versionRefused?.()
        // While most of the fleet is failing, the cause is more likely the game or the network than every proxy at once.
        if (bot.proxyId && why.startsWith(PROXY_FAILURE))
            this.track(this.deps.store.proxyFailed(bot.proxyId, why, { counts: !this.fleetOutage(now) }))
        // A drop during the game's maintenance is nobody's fault. The next start waits the maintenance out.
        if (await this.maintenanceEnd(bot)) {
            if (this.bots.get(accountId) === bot)
                this.enqueue(accountId)
            return
        }
        const blame = blameFor(why)
        const policy = this.policies[blame]
        if (policy.counts) {
            let streak = this.streaks.get(accountId)
            // A changed login or set of plugins is a new thing to try, so what failed before it doesn't count.
            if (streak?.restartKey !== restartKey)
                this.streaks.set(accountId, streak = { count: 0, since: now, restartKey })
            streak.count++
            if (streak.count >= this.giveUp.failures && now - streak.since >= this.giveUp.minAgeMs && !this.fleetOutage(now))
                return this.giveUpOn(bot, streak.count, why, `${streak.count} failed starts in a row`)
        }
        const recent = bot.reconnects = bot.reconnects.filter(r => now - r.at < this.waits.reconnectWindowMs)
        const counted = recent.filter(r => this.policies[r.blame].counts).length
        if (policy.counts && counted >= this.waits.reconnectsPerWindow && !this.fleetOutage(now))
            return this.giveUpOn(bot, counted + 1, why, `${counted + 1} failures within an hour`)
        const delayMs = Math.max(policy.delayMs(recent), this.untilNextLogin(bot.spec))
        this.holdFor(bot, why, delayMs)
        recent.push({ at: now, blame })
        this.say(bot, policy.line(recent.length, delayMs))
        await this.retryIn(bot, delayMs, policy.status(why, delayMs))
    }

    /** Keeps the wait after `why`, if it is one that protects the player, and says whether it is. */
    private holdFor(bot: Bot, why: string, delayMs?: number) {
        const blame = blameFor(why)
        if (blame !== "player" && blame !== "inGame")
            return false
        const { accountId, playerKey } = bot.spec
        this.holds.set(accountId, { until: this.now() + (delayMs ?? this.policies[blame].delayMs(bot.reconnects)), blame, why, playerKey, login: loginKey(bot.spec) })
        return true
    }

    /** The wait a start has to keep. An event twin also keeps its main account's, as its probe may log in to the main server. */
    private holdOn({ accountId, externalEvent, ...login }: BotSpec) {
        const mains = externalEvent ? [...this.holds.values()].filter(h => h.blame === "player" && h.login === loginKey(login)) : []
        return [this.holds.get(accountId), ...mains].filter(h => h !== undefined).toSorted((a, b) => b.until - a.until)[0]
    }

    /** When the maintenance on this account's game server ends, or undefined when there is none or it can't be told. */
    private async maintenanceEnd(bot: Bot) {
        const end = await this.deps.maintenanceEndsAt?.(bot.spec).catch(error => {
            this.log.warn("checking the game's maintenance failed", error)
            return undefined
        })
        return end !== undefined && end > this.now() ? end : undefined
    }

    /** Why this account must not log in yet and for how long, or undefined when it may. */
    private async loginWait(bot: Bot): Promise<{ ms: number; status: StatusPatch } | undefined> {
        const end = await this.maintenanceEnd(bot)
        const now = this.now()
        const [afterMin, afterMax] = this.waits.afterMaintenanceMs
        const afterMaintenance = () => afterMin + Math.random() * (afterMax - afterMin)
        if (end) {
            // What failed during it doesn't count against the account.
            bot.reconnects = []
            const until = new Date(end).toISOString().slice(11, 16)
            if (bot.maintenance?.end !== end) {
                bot.maintenance = { end, loginAt: end + afterMaintenance() }
                this.say(bot, { kind: "maintenance", until: `${until} UTC` })
            }
            return {
                ms: Math.min(bot.maintenance.loginAt - now, this.waits.maintenanceRecheckMs),
                status: { actualState: "starting", lastError: `Game maintenance until ${until} UTC; logging in a few minutes after it` },
            }
        }
        if (bot.maintenance) {
            // Over, perhaps before its announced end: a few minutes from now at the latest.
            const loginAt = bot.maintenance.loginAt = Math.min(bot.maintenance.loginAt, now + afterMaintenance())
            if (now < loginAt)
                return { ms: loginAt - now, status: { actualState: "starting", lastError: "Game maintenance is over; logging in in a few minutes" } }
            bot.maintenance = undefined
        }
        const hold = this.holdOn(bot.spec)
        // A timer may fire a moment early, so a wait with under a second left is over.
        if (hold && hold.until - now > 1000)
            // A twin looks again now and then, as its main account's wait may end early.
            return { ms: hold === this.holds.get(bot.spec.accountId) ? hold.until - now : Math.min(hold.until - now, TWIN_RECHECK_MS), status: this.policies[hold.blame].status(hold.why, hold.until - now) }
        this.holds.delete(bot.spec.accountId)
        await this.readLogins()
        const gap = (ms: number): { ms: number; status: StatusPatch } => ({ ms, status: { actualState: "starting", lastError: `Logging in in ${seconds(ms)}s; logins of one account are at least a minute apart` } })
        if (this.unread)
            return gap(Math.max(0, this.unread.retryAt - this.now()))
        const ms = this.untilNextLogin(bot.spec)
        if (!ms)
            return undefined
        if (this.nextLogin.get(loginKey(bot.spec))!.by === "game")
            return { ms, status: waitingForGame(ms) }
        return gap(ms)
    }

    /** Reads the saved next logins while they are unread and the backoff after the last failed read is over. */
    private async readLogins() {
        const unread = this.unread
        if (!unread || this.now() < unread.retryAt)
            return
        let timer: NodeJS.Timeout | undefined
        const timedOut = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`no answer in ${this.waits.loginReadMs}ms`)), this.waits.loginReadMs)
        })
        try {
            for (const { at, by, ...login } of await Promise.race([this.deps.store.loginHolds(), timedOut]))
                this.moveNextLogin(login, { at, by })
            this.unread = undefined
        } catch (error) {
            const ms = Math.min(this.backoff.maxMs, this.backoff.baseMs * 2 ** unread.failures)
            this.unread = { retryAt: this.now() + ms, failures: unread.failures + 1 }
            this.log.error(`reading the saved login times failed; no account logs in until a read succeeds, the next in ${seconds(ms)}s`, error)
        } finally {
            clearTimeout(timer)
        }
    }

    private untilNextLogin(login: GameLogin) {
        return Math.max(0, (this.nextLogin.get(loginKey(login))?.at ?? -Infinity) - this.now())
    }

    private moveNextLogin(login: GameLogin, hold: LoginHold) {
        const key = loginKey(login)
        if (hold.at <= (this.nextLogin.get(key)?.at ?? -Infinity))
            return false
        this.nextLogin.set(key, hold)
        return true
    }

    /** Spawns a worker that logs the account in, once its gap is saved. Undefined when the start was superseded meanwhile. */
    private async logIn(login: GameLogin, workerData: Record<string, unknown>, superseded: () => boolean) {
        const hold: LoginHold = { at: this.now() + this.waits.loginGapMs, by: "gap" }
        if (this.moveNextLogin(login, hold))
            await this.deps.store.holdLogin(login, hold).catch(error => { throw new LoginNotSaved(error) })
        if (superseded())
            return undefined
        // The gap runs from the login, which comes after the save; the saved time stays as it is, one write per login.
        this.moveNextLogin(login, { at: this.now() + this.waits.loginGapMs, by: "gap" })
        return this.deps.spawn(workerData)
    }

    /** The next login moved in memory all the same, so the retry still waits it out. */
    private notSaved(bot: Bot, error: LoginNotSaved) {
        this.log.error(`${bot.spec.name} didn't log in`, error)
        return this.failed(bot, LOGIN_NOT_SAVED)
    }

    /**
     * Not awaited, as nothing logs this login in before the wait ends anyway. A runner killed before the save lands forgets
     * the wait, and the game repeats it at the next login; a stop on purpose waits for the save.
     */
    private holdForGame(login: GameLogin, waitS: number) {
        const hold: LoginHold = { at: this.now() + waitS * 1000, by: "game" }
        if (this.moveNextLogin(login, hold))
            this.track(this.deps.store.holdLogin(login, hold))
    }

    private fleetOutage(now: number) {
        const { outageWindowMs, outageMinBots, outageShare } = this.giveUp
        const recent = (times: Map<string, number>) => {
            for (const [id, at] of times)
                if (now - at > outageWindowMs)
                    times.delete(id)
            return times.size
        }
        const endedEarly = recent(this.lastEarlyEnd)
        return endedEarly >= outageMinBots && endedEarly >= outageShare * recent(this.lastStart)
    }

    private giveUpOn(bot: Bot, failures: number, why: string, after: string) {
        this.bots.delete(bot.spec.accountId)
        this.streaks.delete(bot.spec.accountId)
        this.end(bot, { actualState: "crash_loop", lastError: `Stopped after ${after}: ${why}` }, { kind: "crash_loop", failures, lastError: why }, { reason: why, after })
    }

    /** Tells the player why the account is waiting, and starts it again after `delayMs`. */
    private async retryIn(bot: Bot, delayMs: number, status: StatusPatch) {
        await this.deps.store.setStatus(bot.spec.accountId, status)
        bot.retryTimer = setTimeout(() => {
            bot.retryTimer = undefined
            if (this.bots.get(bot.spec.accountId) === bot)
                this.enqueue(bot.spec.accountId)
        }, delayMs)
    }

    /**
     * An external-event account plays on a temporary server. A logged-in bot
     * finds which: the account's non-event twin if it is running, otherwise a
     * short-lived worker with no plugins.
     */
    private async findEventServer(bot: Bot, workerData: Record<string, unknown>, superseded: () => boolean) {
        const twin = [...this.bots.values()].find(b => b !== bot && !b.spec.externalEvent && b.worker && loginKey(b.spec) === loginKey(bot.spec))
        let data: EventData
        if (twin?.worker) {
            data = await this.requestEventData(twin.worker, false)
        } else {
            const probe = await this.logIn(bot.spec, { ...workerData, externalEvent: false, plugins: {} }, superseded)
            if (!probe)
                return null
            try {
                data = await this.requestEventData(probe, true)
            } finally {
                await probe.terminate()
            }
        }
        const target = resolveEventServer(data)
        return target && { ...target, data }
    }

    private requestEventData(worker: WorkerLike, waitForLogin: boolean) {
        return new Promise<EventData>((resolve, reject) => {
            const timer = setTimeout(() => {
                worker.off("message", onMessage)
                reject(new Error("timed out waiting for event data"))
            }, this.deps.eventTimeoutMs ?? 60_000)
            const onMessage = ([type, payload]: unknown[]) => {
                if (type === Action.Started)
                    worker.postMessage([Action.GetExternalEvent])
                // Waiting it out here would hold up every start queued behind this one, often past the probe's timeout.
                if (waitForLogin && type === Action.LoginCooldown) {
                    const cooldown = LoginCooldown.safeParse(payload)
                    if (cooldown.success) {
                        clearTimeout(timer)
                        worker.off("message", onMessage)
                        reject(new ProbeCooldown(cooldown.data.waitS))
                    }
                }
                // A probe that reports why it is stopping will never answer.
                if (waitForLogin && type === Action.BotState) {
                    clearTimeout(timer)
                    worker.off("message", onMessage)
                    reject(new ProbeFailed(payload as BotStopped))
                }
                if (type === Action.GetExternalEvent) {
                    clearTimeout(timer)
                    worker.off("message", onMessage)
                    resolve(payload as EventData)
                }
            }
            worker.on("message", onMessage)
            if (!waitForLogin)
                worker.postMessage([Action.GetExternalEvent])
        })
    }
}
