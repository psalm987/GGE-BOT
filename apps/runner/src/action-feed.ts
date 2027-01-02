import { ACTIONS_KEPT, ATTACKS_KEPT, type BotActionReport, type FeedAction, type GameRefusal } from "@gge/contracts"

/** A log line the store has queued: the script that wrote it, and its id once written. */
export type QueuedLine = { tag: string | null; id?: number }

/** How long a reported action waits for its script's next log line; after that it stays unlinked. */
const LINK_MS = 60_000

type Refused = Omit<Extract<FeedAction, { kind: "refused" }>, "log">
type Entry = { action: BotActionReport | Refused; line: QueuedLine | null; waitsForLine: boolean }
/** `writing` is the one write in flight; `dirty` asks for one more once it finishes, of whatever the feed holds then. */
type AccountFeed = { entries: Entry[]; timer?: NodeJS.Timeout; writing?: Promise<void>; dirty: boolean; doneAt: number }

export type ActionFeedDeps = {
    /** Saves an account's feed, newest first, and publishes it. */
    write(accountId: string, actions: FeedAction[]): Promise<void>
    /** Writes the queued log lines, so the lines the actions link to have their ids. */
    beforeWrite(): Promise<void>
    intervalMs?: number
    /** How long a write waits after a quiet spell, for the line that tells of the action to come along. */
    settleMs?: number
}

const feedAction = ({ action, line }: Entry) =>
    ({ ...action, log: line?.id !== undefined && line.tag ? { id: line.id, tag: line.tag } : null }) as FeedAction

/**
 * Each account's latest actions for the live map's feed, the ACTIONS_KEPT newest with at most ATTACKS_KEPT attacks, each linked to the log line that tells
 * of it. Each account has at most one write in flight, and the next starts `intervalMs` (one second by default) after
 * it finished, so a slow database never lets writes queue up and publish back to back.
 */
export function createActionFeed({ write, beforeWrite, intervalMs = 1000, settleMs = 250 }: ActionFeedDeps) {
    const feeds = new Map<string, AccountFeed>()
    const feedOf = (accountId: string) => {
        let feed = feeds.get(accountId)
        if (!feed)
            feeds.set(accountId, feed = { entries: [], dirty: false, doneAt: 0 })
        return feed
    }

    function writeNow(accountId: string, feed: AccountFeed) {
        clearTimeout(feed.timer)
        feed.timer = undefined
        feed.dirty = false
        return feed.writing = (async () => {
            try {
                await beforeWrite()
                await write(accountId, feed.entries.map(feedAction))
            } catch (error) {
                console.error("writing the action feed failed", accountId, error)
            }
            feed.doneAt = Date.now()
            feed.writing = undefined
            if (feed.dirty)
                schedule(accountId, feed)
        })()
    }

    function schedule(accountId: string, feed: AccountFeed) {
        if (feed.writing)
            feed.dirty = true
        else
            feed.timer ??= setTimeout(() => void writeNow(accountId, feed), Math.max(settleMs, feed.doneAt + intervalMs - Date.now()))
    }

    function changed(accountId: string, feed: AccountFeed) {
        let attacks = 0
        feed.entries = feed.entries.filter(({ action }) => action.kind !== "attackSent" || ++attacks <= ATTACKS_KEPT).slice(0, ACTIONS_KEPT)
        schedule(accountId, feed)
    }

    return {
        /** What earlier runs left, which this run's actions are added to. Ignored once this runner holds the account's feed. */
        seed(accountId: string, actions: readonly FeedAction[]) {
            if (feeds.has(accountId))
                return
            feedOf(accountId).entries = actions.map(({ log, ...action }) => ({ action, line: log, waitsForLine: false }))
        },

        /** The worker reported an action; the next line its script logs tells of it. */
        report(accountId: string, action: BotActionReport) {
            const feed = feedOf(accountId)
            feed.entries.unshift({ action, line: null, waitsForLine: true })
            changed(accountId, feed)
        },

        /** The game refused a request. `line` is the log line that came with it, if one did. */
        refused(accountId: string, { plugin, command, error, at }: GameRefusal, line: QueuedLine | null) {
            const feed = feedOf(accountId)
            const [newest] = feed.entries
            if (newest?.action.kind === "refused" && newest.action.tag === plugin && newest.action.command === command && newest.action.error === error) {
                newest.action = { ...newest.action, count: newest.action.count + 1, at }
                newest.line ??= line
            } else
                feed.entries.unshift({ action: { kind: "refused", tag: plugin, at, command, error, count: 1 }, line, waitsForLine: false })
            changed(accountId, feed)
        },

        /** The worker logged a line: it tells of the oldest action still waiting for a line from its script. */
        logged(accountId: string, line: QueuedLine) {
            const feed = feeds.get(accountId)
            const waiting = feed?.entries.findLast(({ action, waitsForLine }) => waitsForLine && action.tag === line.tag && Date.now() - action.at <= LINK_MS)
            if (!feed || !waiting)
                return
            waiting.line = line
            waiting.waitsForLine = false
            changed(accountId, feed)
        },

        /** Writes every change still waiting for its turn, as the runner shuts down. */
        async flush() {
            await Promise.all([...feeds].map(async ([accountId, feed]) => {
                await feed.writing
                if (feed.timer)
                    await writeNow(accountId, feed)
            }))
        },
    }
}

export type ActionFeed = ReturnType<typeof createActionFeed>
