import { DiscordHubError } from "./discord-hub.ts"

export type StatusEvent = { account: string; server: string } & (
    | { kind: "connectionLost"; reason: string }
    | { kind: "reconnecting"; attempt: number; delayS: number }
    | { kind: "loginCooldown"; waitS: number }
    | { kind: "maintenance"; until: string }
    | { kind: "stopped"; reason: string }
)

type Kind = StatusEvent["kind"]

const LINES: { [K in Kind]: { icon: string; title: (event: Extract<StatusEvent, { kind: K }>) => string; detail: (event: Extract<StatusEvent, { kind: K }>) => string } } = {
    connectionLost: { icon: "\u{1F50C}", title: () => "Connection lost", detail: e => e.reason },
    reconnecting: { icon: "\u{1F504}", title: e => `Reconnecting in ${e.delayS}s`, detail: e => `attempt ${e.attempt}` },
    loginCooldown: { icon: "\u{23F3}", title: () => "Login cooldown", detail: e => `logging in again in ${e.waitS}s` },
    maintenance: { icon: "\u{1F6E0}\u{FE0F}", title: () => "Game maintenance", detail: e => `until ${e.until}, logging in a few minutes after it` },
    stopped: { icon: "\u{23F9}\u{FE0F}", title: () => "Bot stopped", detail: e => e.reason },
}

const plain = (text: string) => text.replace(/[`*\n]/g, "'")

export function statusLine<E extends StatusEvent>(event: E) {
    const line = LINES[event.kind] as (typeof LINES)[Kind] & { title(e: E): string; detail(e: E): string }
    return `${line.icon} **${line.title(event)}** · \`${plain(event.account)}\` @ \`${plain(event.server)}\` · *${plain(line.detail(event))}*`
}

const MESSAGE_LIMIT = 2000

/** Joins lines into one message that fits Discord's limit, saying how many it left out. */
export function groupedMessage(lines: string[]) {
    const kept: string[] = []
    let length = 0
    for (const line of lines) {
        if (length + line.length + 1 > MESSAGE_LIMIT - 40)
            break
        kept.push(line)
        length += line.length + 1
    }
    const left = lines.length - kept.length
    if (!kept.length)
        return `${lines[0]!.slice(0, MESSAGE_LIMIT - 40)}${left > 1 ? `\n\u2026 and ${left - 1} more` : ""}`
    return left ? `${kept.join("\n")}\n\u2026 and ${left} more` : kept.join("\n")
}

export type StatusPosterOptions = {
    send(channelId: string, content: string): Promise<unknown>
    windowMs?: number
    settleMs?: number
    now?: () => number
    logger?: Pick<Console, "warn">
}

type Pending = { lines: string[]; timer?: NodeJS.Timeout; lastSentAt: number }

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

    post(channelId: string | null | undefined, event: StatusEvent) {
        if (!channelId)
            return
        const pending = this.channels.get(channelId) ?? { lines: [], lastSentAt: -Infinity }
        this.channels.set(channelId, pending)
        pending.lines.push(statusLine(event))
        if (!pending.timer) {
            const wait = Math.max(this.settleMs, pending.lastSentAt + this.windowMs - this.now())
            pending.timer = setTimeout(() => this.flushChannel(channelId, pending), wait)
            pending.timer.unref()
        }
    }

    async flush() {
        await Promise.all([...this.channels].map(([id, pending]) => this.flushChannel(id, pending)))
    }

    stop() {
        for (const pending of this.channels.values())
            clearTimeout(pending.timer)
        this.channels.clear()
    }

    private async flushChannel(channelId: string, pending: Pending) {
        clearTimeout(pending.timer)
        pending.timer = undefined
        if (!pending.lines.length)
            return
        const content = groupedMessage(pending.lines)
        pending.lines = []
        pending.lastSentAt = this.now()
        try {
            await this.options.send(channelId, content)
        } catch (error) {
            const { message } = error as { message?: string }
            if (error instanceof DiscordHubError && error.code === "not_configured") {
                if (!this.warnedNotConfigured)
                    this.log.warn("Discord isn't configured, so status lines aren't posted")
                this.warnedNotConfigured = true
            } else {
                this.log.warn(`Posting to the status channel ${channelId} failed: ${message ?? error}`)
            }
        }
    }
}
