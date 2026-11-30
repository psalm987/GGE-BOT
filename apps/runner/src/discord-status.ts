import { NO_PROXY_FREE, TOO_MANY_ATTACK_PLUGINS } from "@gge/contracts"
import { DiscordHubError } from "./discord-hub.ts"

/** The reasons the runner gives itself for a run ending. */
export const CRASHED = "The bot stopped unexpectedly"
export const STOPPED_RESPONDING = "The bot stopped responding"
export const OUT_OF_MEMORY = "The bot ran out of memory"
export const EVENT_SERVER_NOT_FOUND = "Couldn't find the event server"
export const LOGIN_COOLDOWN = "The game asked the account to wait before logging in"
export const LOGIN_NOT_SAVED = "Couldn't save when the account may next log in"
export const SHUTOFF = "SHUTOFF"

/** What each reason a worker or the runner can give says to the player. */
const REASONS = new Map([
    // ggeBot.js sends this only for the game's "opened on another device" error.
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
    ["PROXY_AUTH", "The proxy rejected its username or password"],
    ["PROXY_TIMEOUT", "The proxy didn't answer"],
    [NO_PROXY_FREE, "No proxy is free for this account"],
    [TOO_MANY_ATTACK_PLUGINS, "Too many attack plugins are on. Turn some off, then start the bot"],
    [SHUTOFF, "The shutoff timer stopped the bot"],
    ...[CRASHED, STOPPED_RESPONDING, OUT_OF_MEMORY, EVENT_SERVER_NOT_FOUND, LOGIN_COOLDOWN, LOGIN_NOT_SAVED].map(sentence => [sentence, sentence] as const),
])

/** Reasons that end in a socket's or a proxy's own error code. */
const REASON_PREFIXES = [["SOCKET_ERROR:", "The connection to the game dropped"], ["PROXY_", "Couldn't connect through the proxy"]] as const

const inWords = (reason: string) =>
    REASONS.get(reason) ?? REASON_PREFIXES.find(([prefix]) => reason.startsWith(prefix))?.[1] ?? `Something went wrong (${reason})`

const duration = (seconds: number) => seconds < 90 ? `${seconds}s` : `${Math.round(seconds / 60)} min`

export type StatusEvent = { account: string; server: string } & (
    | { kind: "connectionLost"; reason: string }
    | { kind: "reconnecting"; attempt: number; delayS: number }
    | { kind: "loginCooldown"; waitS: number }
    | { kind: "maintenance"; until: string }
    /** `after` says how many failures led to giving up. */
    | { kind: "stopped"; reason: string; after?: string }
)

type Kind = StatusEvent["kind"]

const LINES: { [K in Kind]: { icon: string; title: (event: Extract<StatusEvent, { kind: K }>) => string; detail: (event: Extract<StatusEvent, { kind: K }>) => string } } = {
    connectionLost: { icon: "\u{1F50C}", title: () => "Connection lost", detail: e => inWords(e.reason) },
    reconnecting: { icon: "\u{1F504}", title: e => `Reconnecting in ${duration(e.delayS)}`, detail: e => `attempt ${e.attempt}` },
    loginCooldown: { icon: "\u{23F3}", title: () => "Login cooldown", detail: e => `logging in again in ${duration(e.waitS)}` },
    maintenance: { icon: "\u{1F6E0}\u{FE0F}", title: () => "Game maintenance", detail: e => `until ${e.until}, logging in a few minutes after it` },
    stopped: { icon: "\u{23F9}\u{FE0F}", title: () => "Bot stopped", detail: e => e.after ? `After ${e.after}. ${inWords(e.reason)}` : inWords(e.reason) },
}

const plain = (text: string) => text.replace(/[`*\n]/g, "'")

export function statusLine<E extends StatusEvent>(event: E) {
    const line = LINES[event.kind] as (typeof LINES)[Kind] & { title(e: E): string; detail(e: E): string }
    return `${line.icon} **${line.title(event)}** · \`${plain(event.account)}\` @ \`${plain(event.server)}\` · *${plain(line.detail(event))}*`
}

const MESSAGE_LIMIT = 2000

/** How many of the lines, from the first, fit whole in one message. */
function fitting(lines: string[]) {
    let length = 0
    let count = 0
    for (const line of lines) {
        if (length + line.length + 1 > MESSAGE_LIMIT - 40)
            break
        count++
        length += line.length + 1
    }
    return count
}

/** Joins lines into one message that fits Discord's limit, saying how many it left out. */
export function groupedMessage(lines: string[]) {
    const kept = lines.slice(0, fitting(lines))
    const left = lines.length - kept.length
    if (!kept.length)
        return `${lines[0]!.slice(0, MESSAGE_LIMIT - 40)}${left > 1 ? `\n\u2026 and ${left - 1} more` : ""}`
    return left ? `${kept.join("\n")}\n\u2026 and ${left} more` : kept.join("\n")
}

export type StatusPosterOptions = {
    send(ownerId: string, channelId: string, content: string): Promise<unknown>
    windowMs?: number
    settleMs?: number
    now?: () => number
    logger?: Pick<Console, "warn">
}

/** `sent` settles once the line's message went out (true) or didn't (false). */
type Line = { text: string; sent(ok: boolean): void }

type Pending = { ownerId: string; channelId: string; lines: Line[]; timer?: NodeJS.Timeout; lastSentAt: number }

export class StatusPoster {
    private readonly options: StatusPosterOptions
    private readonly channels = new Map<string, Pending>()
    private readonly windowMs: number
    private readonly settleMs: number
    private readonly now: () => number
    private readonly log: Pick<Console, "warn">
    private warnedNotConfigured = false

    constructor(options: StatusPosterOptions) {
        this.options = options
        this.windowMs = options.windowMs ?? 60_000
        this.settleMs = options.settleMs ?? 1000
        this.now = options.now ?? Date.now
        this.log = options.logger ?? console
    }

    post(ownerId: string, channelId: string | null | undefined, event: StatusEvent) {
        if (channelId)
            void this.postLine(ownerId, channelId, statusLine(event))
    }

    /** Resolves true once the message carrying the line was sent, false when it wasn't or the line had no room in it. */
    postLine(ownerId: string, channelId: string, text: string) {
        const key = `${ownerId}/${channelId}`
        const pending = this.channels.get(key) ?? { ownerId, channelId, lines: [], lastSentAt: -Infinity }
        this.channels.set(key, pending)
        const sent = new Promise<boolean>(resolve => pending.lines.push({ text, sent: resolve }))
        if (!pending.timer) {
            const wait = Math.max(this.settleMs, pending.lastSentAt + this.windowMs - this.now())
            pending.timer = setTimeout(() => this.flushChannel(pending), wait)
            pending.timer.unref()
        }
        return sent
    }

    /** Sends what is waiting. Gives up after `withinMs`, so a Discord that doesn't answer can't hold up a shutdown. */
    async flush(withinMs = 5000) {
        let timer: NodeJS.Timeout | undefined
        await Promise.race([
            Promise.all([...this.channels.values()].map(pending => this.flushChannel(pending))),
            new Promise(resolve => { timer = setTimeout(resolve, withinMs) }),
        ])
        clearTimeout(timer)
    }

    stop() {
        for (const pending of this.channels.values()) {
            clearTimeout(pending.timer)
            pending.lines.forEach(line => line.sent(false))
        }
        this.channels.clear()
    }

    private async flushChannel(pending: Pending) {
        clearTimeout(pending.timer)
        pending.timer = undefined
        if (!pending.lines.length)
            return
        const { lines } = pending
        const texts = lines.map(line => line.text)
        const shown = Math.max(1, fitting(texts))
        lines.slice(shown).forEach(line => line.sent(false))
        pending.lines = []
        pending.lastSentAt = this.now()
        try {
            await this.options.send(pending.ownerId, pending.channelId, groupedMessage(texts))
            lines.slice(0, shown).forEach(line => line.sent(true))
        } catch (error) {
            lines.slice(0, shown).forEach(line => line.sent(false))
            const { message } = error as { message?: string }
            if (error instanceof DiscordHubError && error.code === "not_configured") {
                if (!this.warnedNotConfigured)
                    this.log.warn("Discord isn't configured, so status lines aren't posted")
                this.warnedNotConfigured = true
            } else {
                this.log.warn(`Posting to the status channel ${pending.channelId} failed: ${message ?? error}`)
            }
        }
    }
}
