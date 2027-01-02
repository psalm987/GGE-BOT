import { runnerWarnings, type Db } from "@gge/db"

type Level = "warn" | "error"
const MAX_LENGTH = 2000
/** Different messages held for one write. A fault that says something new each time can't fill the table. */
const MAX_HELD = 200

/**
 * One line for what was logged. An error gives its message and its cause's, not its stack. A failed query's message ends
 * in the values it was sent, which can be a player's, and an address can hold a proxy's password; neither is kept.
 */
export function warningText(args: unknown[]) {
    const textOf = (value: unknown): string => {
        if (value instanceof Error)
            return value.message + (value.cause ? ` (${textOf(value.cause)})` : "")
        if (typeof value === "string")
            return value
        try {
            return JSON.stringify(value) ?? String(value)
        } catch {
            return String(value)
        }
    }
    return args.map(arg => textOf(arg).replace(/\n?params:[^]*?(?= \(|$)/, "")).join(" ")
        .replace(/:\/\/[^\s/@]+@/g, "://***@").slice(0, MAX_LENGTH)
}

/**
 * Also saves each console.warn and console.error of the runner, so Grafana shows them; they still print as before. Equal
 * messages between two writes are one row with their count. Call `flush` before the process ends.
 */
export function keepWarnings(db: Db, { target = console, flushMs = 5000 }: { target?: Pick<Console, Level>; flushMs?: number } = {}) {
    const printError = target.error.bind(target)
    let held = new Map<string, typeof runnerWarnings.$inferInsert & { count: number }>()
    let timer: NodeJS.Timeout | undefined
    let dropped = 0

    function hold(level: Level, args: unknown[]) {
        const message = warningText(args), key = `${level} ${message}`
        const same = held.get(key)
        if (same)
            same.count++
        else if (held.size < MAX_HELD)
            held.set(key, { level, message, ts: new Date(), count: 1 })
        else
            dropped++
        timer ??= setTimeout(() => void flush(), flushMs).unref()
    }
    async function flush() {
        clearTimeout(timer)
        timer = undefined
        const rows = [...held.values()]
        if (dropped)
            rows.push({ level: "warn", message: "more warnings than can be kept were dropped", ts: new Date(), count: dropped })
        held = new Map()
        dropped = 0
        if (rows.length)
            // Printed only: holding this one would fail the same way.
            await db.insert(runnerWarnings).values(rows).catch(error => printError("saving the runner's warnings failed", error))
    }

    for (const level of ["warn", "error"] as const) {
        const print = target[level].bind(target)
        target[level] = (...args: unknown[]) => {
            print(...args)
            hold(level, args)
        }
    }
    return { flush }
}
