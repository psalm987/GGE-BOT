import { and, asc, desc, eq, gte, min, sql } from "drizzle-orm"
import { WHEEL_PERIOD_DAYS, type Wheel, type WheelPeriod, type WheelWinnings } from "@gge/contracts"
import { wheelPrizes, type Db } from "@gge/db"

const DAY_MS = 24 * 60 * 60_000

const total = (column: typeof wheelPrizes.wins | typeof wheelPrizes.amount | typeof wheelPrizes.tickets) => sql<number>`sum(${column})`.mapWith(Number)

/** What the account's wheels won in the period, added up per prize under the name it was last given. */
export async function wheelWinnings(db: Pick<Db, "select">, accountId: string, period: WheelPeriod, wheel: Wheel | undefined, now = Date.now()): Promise<WheelWinnings> {
    const days = WHEEL_PERIOD_DAYS[period]
    const from = days === null ? undefined : new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10)
    const wins = total(wheelPrizes.wins)
    const [rows, seen] = await Promise.all([
        db.select({
            prize: wheelPrizes.prize, kind: wheelPrizes.kind, wins, amount: total(wheelPrizes.amount), tickets: total(wheelPrizes.tickets),
            name: sql<string>`(array_agg(${wheelPrizes.name} order by ${wheelPrizes.lastAt} desc))[1]`,
        }).from(wheelPrizes)
            .where(and(eq(wheelPrizes.accountId, accountId), wheel && eq(wheelPrizes.wheel, wheel), from ? gte(wheelPrizes.day, from) : undefined))
            .groupBy(wheelPrizes.prize, wheelPrizes.kind).orderBy(desc(wins), asc(wheelPrizes.prize)),
        db.select({ wheel: wheelPrizes.wheel, since: min(wheelPrizes.day) }).from(wheelPrizes)
            .where(eq(wheelPrizes.accountId, accountId)).groupBy(wheelPrizes.wheel).orderBy(asc(wheelPrizes.wheel)),
    ])
    return {
        since: seen.flatMap(({ since }) => since ?? []).sort()[0] ?? null,
        wheels: seen.map(row => row.wheel),
        prizes: rows.map(({ tickets: _, ...row }) => row),
        wins: rows.reduce((sum, row) => sum + row.wins, 0),
        tickets: rows.reduce((sum, row) => sum + row.tickets, 0),
    }
}
