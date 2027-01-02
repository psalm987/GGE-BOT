import * as z from "zod"
import { PluginName, ServerId } from "./admin-problems.ts"
import { BanSnapshot, ReportKind } from "./ban-reports.ts"
import { Page, Search } from "./schemas.ts"

/** Fewer reports than this say nothing about what bans share. */
export const BAN_SHARE_MIN = 5

export const BansInput = Page.extend({
    /** Bans, or the accounts players removed in the last 14 days. */
    kind: ReportKind.default("banned"),
    /** Matches an account name or its owner's username. */
    search: Search, serverId: ServerId.optional(), accountId: z.uuid().optional(),
    /** These two match only bans that have a report. */
    plugin: PluginName.optional(), proxyId: z.uuid().optional(),
})

/** Attacks logged in the hour before the bot last played. `atLeast` when the kept lines don't reach back that far. */
export const BanAttacks = z.object({ count: z.number().int(), atLeast: z.boolean() })
export type BanAttacks = z.infer<typeof BanAttacks>

const Ban = z.object({
    accountId: z.uuid(),
    account: z.string(),
    /** The player removed the game account since. Its reports stay. */
    accountRemoved: z.boolean(),
    ownerId: z.uuid(),
    owner: z.string(),
    serverLabel: z.string(),
    detectedAt: z.date(),
    bannedUntil: z.date().nullable(),
    /** Null when no run is known to have got past login. */
    lastPlayedAt: z.date().nullable(),
})

export const BanRow = Ban.extend({
    /** Unique in the list: a report's id, or `run-<id>` for a ban without one. */
    key: z.string(),
    /** Null for a ban without a report. So are the three below. */
    reportId: z.uuid().nullable(),
    proxyLabel: z.string().nullable(),
    pluginCount: z.number().int().nullable(),
    attacks: BanAttacks.nullable(),
    /** Later logins the same ban refused, each of which saved a report too. */
    repeats: z.number().int(),
})
export type BanRow = z.infer<typeof BanRow>

/** How many of the bans, and of the accounts wanted running now, have one plugin or proxy. */
const Share = z.object({ bans: z.number().int(), running: z.number().int() })
export const BanShares = z.object({
    /** Bans counted. An account and its event twin banned within a day of each other are one. */
    bans: z.number().int(),
    running: z.number().int(),
    plugins: z.array(Share.extend({ key: z.string() })),
    proxies: z.array(Share.extend({ id: z.uuid(), label: z.string() })),
})
export type BanShares = z.infer<typeof BanShares>

export const BansPage = z.object({
    items: z.array(BanRow),
    total: z.number().int(),
    /** For the bans the filters match; null below BAN_SHARE_MIN of them, and for removed accounts. */
    shares: BanShares.nullable(),
    /** Every plugin in any report, for the filter. */
    plugins: z.array(z.string()),
})

export const BAN_NOTE_MAX = 2000
export const BanReport = Ban.extend({
    id: z.uuid(),
    kind: ReportKind,
    note: z.string().nullable(),
    attacks: BanAttacks.nullable(),
    snapshot: BanSnapshot,
    /** When the same ban refused a login again. */
    repeatedAt: z.array(z.date()),
    /** When the player changed the account after the bot last played, so the saved settings may not be the ones it played with. */
    editedAt: z.array(z.date()),
})
export type BanReport = z.infer<typeof BanReport>
export const BanNote = z.object({ id: z.uuid(), note: z.string().trim().max(BAN_NOTE_MAX) })
