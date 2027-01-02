import * as z from "zod"
import { LOCALE_CODES } from "@gge/i18n"
import { Cover } from "./licences.ts"
import { GamePreset } from "./army.ts"
import { ACTIONS_KEPT, FeedAction } from "./action-feed.ts"
import { AutoStationStatus } from "./auto-station.ts"
import { BladeCoastStatus } from "./blade-coast.ts"
import { OverseersStatus } from "./overseers.ts"
import { AccountCastle, PluginStates } from "./plugin-checks.ts"
import { AttackPluginCap, PluginSettings } from "./plugins.ts"
import { ReadBack, SessionGains } from "./read-back.ts"
import { RiftStatus } from "./rift.ts"
import { Schedule } from "./schedule.ts"
import { StoreBalances } from "./store.ts"

export const Role = z.enum(["user", "admin"])
export const UserStatus = z.enum(["active", "disabled"])
export const DesiredState = z.enum(["running", "stopped"])
export const ActualState = z.enum(["starting", "running", "stopped", "auth_failed", "banned", "error", "crash_loop"])

export const Username = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_.-]+$/, "letters, digits, _ . - only")
export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254))
export const NewPassword = z.string().min(10, "at least 10 characters").max(200)
export const LoginPassword = z.string().min(1).max(200)

/** `login` is a username or an email; usernames can't contain "@", so the two never collide. */
export const Credentials = z.object({ login: z.string().trim().min(1).max(254), password: LoginPassword })
/** `termsVersion` is the one the form showed. Optional, so an app opened before it existed is told to reload rather than that its input is wrong. */
export const Signup = z.object({ username: Username, email: Email, password: NewPassword, turnstileToken: z.string().max(2048).optional(), termsVersion: z.string().max(20).optional() })

/** Authenticator codes are often typed or pasted as "123 456". */
export const TotpCode = z.string().max(32).transform(s => s.replace(/\s/g, "")).pipe(z.string().regex(/^\d{6}$/, "Enter the 6-digit code"))
/** Either a current authenticator code or one of the one-time recovery codes. */
export const SecondFactor = z.union([z.object({ code: TotpCode }), z.object({ recoveryCode: z.string().trim().min(1).max(64) })])
/** What an admin owes after the password: a code, or first setting up an authenticator. */
export const AdminLoginStep = z.object({ step: z.enum(["totp", "enroll"]) })

export const LocaleCode = z.enum(LOCALE_CODES)
export type LocaleCode = z.infer<typeof LocaleCode>

/** `locale` is the language the user picked; null is Automatic. */
/** `termsAccepted` is whether they accepted LEGAL_VERSION. */
/** `accountLimit` is how many game accounts the user may have now: users.max_bots while billing is off, MAX_ACCOUNTS once it is live. */
export const PublicUser = z.object({ id: z.uuid(), username: z.string(), role: Role, email: z.string().nullable(), emailVerified: z.boolean(), accountLimit: z.number().int(), locale: LocaleCode.nullable(), termsAccepted: z.boolean() })
export type PublicUser = z.infer<typeof PublicUser>

/**
 * What the bot last read from the game for the account. A figure is null while the game hasn't reported it:
 * the worker leaves out a figure that is 0, so null can mean zero as well as unknown.
 * Food, mead and aquamarine are the Storm Islands castle's.
 */
export const AccountResources = z.object({
    food: z.number().nullable(),
    mead: z.number().nullable(),
    cash: z.number().nullable(),
    gold: z.number().nullable(),
    aquamarine: z.number().nullable(),
    /** Attacks sent today, the game's own daily counter. */
    attackDailyCount: z.number().nullable(),
    /** When the runner stored this report; null for one stored before the runner stamped them. */
    reportedAt: z.date().nullable(),
})
export type AccountResources = z.infer<typeof AccountResources>

export const BotStatus = z.object({
    actualState: ActualState,
    heartbeatAt: z.date().nullable(),
    lastError: z.string().nullable(),
    bannedUntil: z.date().nullable(),
    /** What each plugin last said it is doing during the current run. Missing from a runner older than this field. */
    pluginStates: PluginStates.default({}),
    /** The castles the bot last found on the account; empty until it has run. */
    castles: z.array(AccountCastle).default([]),
    /** How many commanders the bot last counted on the account; null until it has run. */
    commanders: z.number().int().min(0).nullable().default(null),
    /** The in-game presets the bot last saw the game list; empty until it has read them. */
    gamePresets: z.array(GamePreset).default([]),
    /** The figures in the worker's last report; null until it has made one. */
    resources: AccountResources.nullable().default(null),
    /** The Store's currency balances from the worker's last report; empty until it has made one. */
    storeBalances: StoreBalances.default({}),
    /** Castle stores, marches and session gains from the worker's last report; null until it has made one that carries them. */
    readBack: ReadBack.nullable().default(null),
    /** The current session's gains, or the last one's once the player stopped the bot; null until the bot has run since sessions were kept. */
    session: SessionGains.nullable().default(null),
    /** The Blade Coast camp from the worker's last report; null while the Blade Coast plugin isn't running in the event. */
    bladeCoast: BladeCoastStatus.nullable().default(null),
    /** The Overseers module from the worker's last report; null while the plugin isn't running. */
    overseers: OverseersStatus.nullable().default(null),
    /** The Rift Raid boss from the worker's last report; null until the bot has seen a boss in the event, and again once the event ends. A boss that is down keeps its card. */
    rift: RiftStatus.nullable().default(null),
    /** Auto Station's plan for each castle under player attack, from the worker's last report; null while the plugin isn't running. */
    autoStation: AutoStationStatus.nullable().default(null),
    /** What the bot did lately, newest first, for the live map's feed; kept after the bot stops. Empty for a runner older than the feed. */
    actions: z.array(FeedAction).max(ACTIONS_KEPT).default([]),
})

export const PublicAccount = z.object({
    id: z.uuid(),
    name: z.string(),
    serverId: z.number().int(),
    desiredState: DesiredState,
    externalEvent: z.boolean(),
    plugins: PluginSettings,
    status: BotStatus.nullable(),
    createdAt: z.date(),
    /** An event account paired with a main of the same name and server: it doesn't count toward maxBots. */
    isTwin: z.boolean(),
    /** False when the account can't run: it has no time, or while billing is off it is past the owner's limit. */
    entitled: z.boolean(),
    /** Its time; null with none, and always while billing is off. */
    licence: Cover.nullable(),
    /** When the account may run; null for whenever it is wanted. */
    schedule: Schedule.nullable(),
    /** Set while the account is wanted but outside its schedule: when it next starts. */
    sleepingUntil: z.date().nullable(),
})
export type PublicAccount = z.infer<typeof PublicAccount>

/** `licenceReturned`: the licence that waited on the account is unused again, because it couldn't follow the change. */
export const LicenceReturned = z.object({ licenceReturned: z.boolean() })

const AccountName = z.string().trim().min(1).max(64)
const GamePassword = z.string().min(1).max(200)

export const CreateAccount = z.object({
    name: AccountName,
    serverId: z.number().int(),
    password: GamePassword,
    externalEvent: z.boolean().default(false),
    plugins: PluginSettings.default({}),
    schedule: Schedule.nullable().default(null),
})

/** password is write-only: omit it to keep the stored one. Omit schedule to keep it; null removes it. */
export const UpdateAccount = z.object({
    id: z.uuid(),
    name: AccountName.optional(),
    serverId: z.number().int().optional(),
    password: GamePassword.optional(),
    externalEvent: z.boolean().optional(),
    plugins: PluginSettings.optional(),
    schedule: Schedule.nullable().optional(),
})

export const Ids = z.object({ ids: z.array(z.uuid()).min(1).max(200) })
export const Id = z.object({ id: z.uuid() })

export const Server = z.object({ id: z.number().int(), label: z.string() })

/** One page of a server-side list. */
export const Page = z.object({ limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) })
export const Search = z.string().trim().max(64).optional()

export const AdminUser = PublicUser.omit({ locale: true, accountLimit: true, termsAccepted: true }).extend({
    /** users.max_bots, the limit while billing is off or doesn't cover the user. */
    maxBots: z.number().int(),
    /** Whether billing covers this user while it is live. */
    billed: z.boolean(),
    status: UserStatus,
    /** How many game logins have time or wait for it, whether one is on a trial now, and when the first runs out; null for none. */
    licensed: z.object({ accounts: z.number().int(), onTrial: z.boolean(), nextEnd: z.date().nullable() }).nullable(),
    /** null: the user follows the global default. */
    attackPluginCap: AttackPluginCap.nullable(),
    createdAt: z.date(),
    accountCount: z.number().int(),
    /** True once the user has set up an authenticator for admin sign-in. */
    totpEnabled: z.boolean(),
})

export const AdminUserDetail = AdminUser.extend({
    /** The latest `auth.login.*` audit entry by this user. */
    lastLoginAt: z.date().nullable(),
    /** Unexpired sessions, per app. */
    sessions: z.object({ client: z.number().int(), admin: z.number().int() }),
})

export const AdminAccount = PublicAccount.omit({ plugins: true }).extend({
    ownerId: z.uuid(),
    owner: z.string(),
    /** The proxy this account is assigned to; null for none. An event twin has none of its own and uses its main's. */
    proxyId: z.uuid().nullable(),
    proxyLabel: z.string().nullable(),
})

export const AuditEntry = z.object({
    id: z.number().int(),
    actor: z.string().nullable(),
    action: z.string(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    meta: z.unknown(),
    ts: z.date(),
})

/** One part of a log line: a translation key or plain text, a number, or a key whose {{placeholders}} take `params`. */
export const LogPart = z.union([z.string(), z.number(), z.object({ key: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])) })])
export type LogPart = z.infer<typeof LogPart>

export const LogLine = z.object({
    id: z.number().int(),
    ts: z.date(),
    level: z.number().int(),
    message: z.string(),
    /** Raw translation keys and values, for rendering in the viewer's language. */
    parts: z.array(LogPart).nullable(),
    /** The plugin key or core script name that wrote the line, when its parts say. Defaults to null so lines from a runner older than this field still parse. */
    plugin: z.string().nullable().default(null),
})

/** A line in the global feed, which mixes accounts. */
export const FeedLine = LogLine.extend({ accountId: z.uuid() })
export type FeedLine = z.infer<typeof FeedLine>

/** 0 info, 1 warning, 2 error, 3 the game said "not now": a refusal that is only the state of the game and passes by itself. */
export const LogLevel = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])

export const FeedInput = z.object({
    accountIds: z.array(z.uuid()).max(50).optional(),
    levels: z.array(LogLevel).optional(),
    plugins: z.array(z.string()).max(64).optional(),
    before: z.number().int().optional(),
    /** Only lines written at or after this time, and at or before `to`. */
    from: z.date().optional(),
    to: z.date().optional(),
    limit: z.number().int().min(1).max(500).default(200),
})

/** What the owner's retained lines hold, so a filter bar offers only choices that match something. */
export const FeedFacets = z.object({
    total: z.number().int(),
    accounts: z.array(z.object({ id: z.uuid(), name: z.string(), serverLabel: z.string(), count: z.number().int() })),
    plugins: z.array(z.object({ key: z.string(), count: z.number().int() })),
    levels: z.array(z.object({ level: z.number().int(), count: z.number().int() })),
})

/**
 * How long the runner keeps an account's log lines: those of the last `hours`, and the newest `perAccount` when that is
 * more, but none older than `days`. A player sees only the newest `perAccount`; admins and Grafana see every kept line.
 */
export const LOG_RETENTION = { perAccount: 500, hours: 48, days: 7 } as const

/** The windows `LogActivity` counts over. The error window is the whole retention, so a window can only fall short by the lines a player sees. */
export const ACTIVITY_WINDOW = { attackHours: 24, errorDays: LOG_RETENTION.days } as const

/**
 * What each of the caller's accounts did lately, counted from the log lines the runner kept: attacks the bot logged as
 * hitting a target, and error lines (level 2, not the "not now" refusals). An account with no lines is left out.
 * `complete` is false when the cap on kept lines may have dropped some inside the window, so the count is a floor.
 */
export const LogActivity = z.object({
    accounts: z.array(z.object({
        accountId: z.uuid(),
        attacks: z.number().int(),
        attacksComplete: z.boolean(),
        errors: z.number().int(),
        errorsComplete: z.boolean(),
    })),
})
export type LogActivity = z.infer<typeof LogActivity>

export const Run = z.object({
    id: z.number().int(),
    startedAt: z.date(),
    endedAt: z.date().nullable(),
    endReason: z.string().nullable(),
    error: z.string().nullable(),
})

export const RunsInput = Id.extend({ limit: z.number().int().min(1).max(100).default(10) })

/** The most problems the runner keeps per account; the ones seen longest ago go first. */
export const PROBLEMS_KEPT = 100

/**
 * The game refusing one plugin's request with one error, however often it did. `command` is the game command the
 * plugin sent and `error` the game's error name, which the app puts in plain words.
 */
export const AccountProblem = z.object({
    plugin: z.string(),
    command: z.string(),
    error: z.string(),
    count: z.number().int().min(1),
    firstAt: z.date(),
    lastAt: z.date(),
})
export type AccountProblem = z.infer<typeof AccountProblem>

export const Overview = z.object({
    users: z.number().int(),
    accounts: z.number().int(),
    bots: z.record(ActualState, z.number().int()),
    runner: z.object({ beatAt: z.date(), startedAt: z.date(), version: z.string(), running: z.number().int() }).nullable(),
    last24h: z.object({ runs: z.number().int(), crashes: z.number().int() }),
})
