import type { LogActivity, PublicAccount } from "@gge/contracts"
import { needsAttention } from "./attention.ts"

/** A count from the kept log lines. `complete` false means the cap on kept lines may have dropped some, so it is a floor. */
export type Counted = { count: number; complete: boolean }

export type ActivityTotals = { attacks: Counted; errors: Counted }

/** The totals across accounts, or undefined while the activity hasn't loaded. */
export function totalsOf(activity: LogActivity | undefined): ActivityTotals | undefined {
    if (!activity)
        return undefined
    const sum = (count: (row: LogActivity["accounts"][number]) => number, complete: (row: LogActivity["accounts"][number]) => boolean): Counted =>
        ({ count: activity.accounts.reduce((total, row) => total + count(row), 0), complete: activity.accounts.every(complete) })
    return { attacks: sum(row => row.attacks, row => row.attacksComplete), errors: sum(row => row.errors, row => row.errorsComplete) }
}

export type TopAccount = { account: PublicAccount; attacks: number; errors: number; complete: boolean }

/** The accounts that attacked in the window, most attacks first, then fewest errors, then by name. An account that didn't attack isn't ranked. */
export function topAccounts(accounts: readonly PublicAccount[], activity: LogActivity | undefined, limit: number): TopAccount[] {
    const byId = new Map(activity?.accounts.map(row => [row.accountId, row]))
    return accounts
        .flatMap(account => {
            const row = byId.get(account.id)
            return row && row.attacks > 0 ? [{ account, attacks: row.attacks, errors: row.errors, complete: row.attacksComplete }] : []
        })
        .sort((a, b) => b.attacks - a.attacks || a.errors - b.errors || a.account.name.localeCompare(b.account.name))
        .slice(0, limit)
}

export type ResourceTotals = { coins: number | null; rubies: number | null }

/** Coins and rubies across the accounts' latest reports, or null for a figure no account has reported. Event twins are other servers' money, so they count too. */
export function resourceTotals(accounts: readonly PublicAccount[]): ResourceTotals {
    const sum = (pick: (r: NonNullable<NonNullable<PublicAccount["status"]>["resources"]>) => number | null) => {
        const figures = accounts.flatMap(a => { const r = a.status?.resources; const v = r ? pick(r) : null; return v === null || v === undefined ? [] : [v] })
        return figures.length ? figures.reduce((total, v) => total + v, 0) : null
    }
    return { coins: sum(r => r.cash), rubies: sum(r => r.gold) }
}

export const twinKey = (account: Pick<PublicAccount, "serverId" | "name">) => `${account.serverId}:${account.name.toLowerCase()}`

export type AccountCardModel = {
    running: boolean
    /** Plugins switched on, whether or not the bot is running. */
    pluginsOn: number
    /** The game's own count of attacks sent today; null until the bot has reported one. */
    attacksToday: number | null
    lastSeen: Date | null
    /** Over the plan limit: shown as a tag instead of a status, and can't be started. */
    overPlan: boolean
    attention: boolean
    canStart: boolean
    /** An event twin can be added once per name and server, and never for an account that is already an event twin. */
    canTwin: boolean
}

/** What one roster card shows and offers. `twinned` holds the `twinKey` of every account that already has a twin. */
export function accountCardModel(account: PublicAccount, twinned: ReadonlySet<string>): AccountCardModel {
    const running = account.desiredState === "running"
    return {
        running,
        pluginsOn: Object.values(account.plugins).filter(plugin => plugin.enabled).length,
        attacksToday: account.status?.resources?.attackDailyCount ?? null,
        lastSeen: account.status?.heartbeatAt ?? null,
        overPlan: !account.entitled,
        attention: needsAttention(account),
        canStart: account.entitled,
        canTwin: !account.externalEvent && !twinned.has(twinKey(account)),
    }
}

export type Figures = { running: number; attacks: number }

export function figuresOf(accounts: readonly PublicAccount[]): Figures {
    return {
        running: accounts.filter(a => a.status?.actualState === "running").length,
        attacks: accounts.reduce((total, a) => total + (a.status?.resources?.attackDailyCount ?? 0), 0),
    }
}
