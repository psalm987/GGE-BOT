import * as z from "zod"
import type { Translate } from "@gge/i18n"
import { PluginFinishReason } from "./worker-messages.ts"

export type { Translate }

/** A date that may have travelled as JSON, where it is an ISO string. */
export const WireDate = z.union([z.date(), z.iso.datetime().pipe(z.coerce.date())])

/** Why a bot stopped in a way only its owner can undo, news about the owner's plan, or what Auto Station saw and did. */
export const NotificationKind = z.enum([
    "banned", "auth_failed", "crash_loop", "shutoff", "trial_started", "plan_expiring", "plan_expired", "purchase_completed", "incoming_attack", "station_result",
    "plugin_finished", "commander_conflict", "troops_short",
])
export type NotificationKind = z.infer<typeof NotificationKind>
export const NOTIFICATION_KINDS = NotificationKind.options

/** Copied from the account when it stopped, so the notification still reads right once the account is renamed or removed. */
const snapshot = z.object({ accountName: z.string(), serverLabel: z.string() })

/** About one account, so it carries that account's snapshot. */
const aboutAccount = <K extends NotificationKind, D extends z.ZodRawShape>(kind: K, data: D) =>
    z.object({ kind: z.literal(kind), data: snapshot.extend(data) })
/** About the player's plan. No account is part of it, so the snapshot is optional. */
const aboutPlan = <K extends NotificationKind, D extends z.ZodRawShape>(kind: K, data: D) =>
    z.object({ kind: z.literal(kind), data: snapshot.partial().extend(data) })

/** A name from the game, such as a castle's or a player's. */
const gameName = z.string().max(100)
/**
 * What Auto Station did about an attack: moved all the troops to an alliance castle or only part of them, opened the
 * gates, sent an order to open them that the game didn't confirm, left them shut over the ruby limit or for want of
 * rubies, or none of these.
 */
export const StationOutcome = z.enum(["stationed", "partial", "gates_opened", "gates_unsure", "gates_over_cap", "gates_no_rubies", "unprotected"])

/**
 * What likely sends the commanders a bot uses: one of the game's advisors, going by the march's target, something
 * else (the player in the game, another tool), or unknown, when the game only kept refusing them as busy.
 */
export const CommanderConflictSource = z.enum(["baron", "nomad", "samurai", "berimond", "other", "refused"])

/** An attack plugin, by its key, that sends nothing from a castle for want of troops or tools. `missing` names what its wave plan lacks. */
const troopShortage = { plugin: z.string().max(64), castle: gameName, missing: z.array(gameName).max(20) }

/** The details of each kind a running bot raises itself. The runner adds the account snapshot. */
const botNoticeData = {
    /** A player is attacking one of the account's castles; `arrival` is when it lands. */
    incoming_attack: { attacker: gameName, castle: gameName, arrival: z.iso.datetime() },
    /**
     * `destination` is where the troops went, `rubies` what opening the gates cost or would cost, and `left` how many sets of troops
     * stayed home. Rows from before any of them existed read without them.
     */
    station_result: { castle: gameName, outcome: StationOutcome, destination: gameName.nullish(), rubies: z.number().int().nullish(), left: z.number().int().nullish() },
    /**
     * Something other than the bot sends commanders the bot uses. `commanders` are their numbers as the game shows them,
     * `plugins` the keys of the plugins on that use commanders, and `skipping` whether the bot leaves such commanders alone.
     */
    commander_conflict: {
        source: CommanderConflictSource, commanders: z.array(z.number().int().min(1).max(500)).max(500),
        plugins: z.array(z.string().max(64)).max(100), skipping: z.boolean(),
    },
    /**
     * An attack plugin has sent nothing from a castle for 30 minutes for want of troops or tools. `missing` is in the
     * game's English, and empty for a plugin that fills its own waves. `more` are the others short at the same time;
     * rows from before it existed read without it. `lasting` marks the notice of a shortage that has gone on for 3 days,
     * the only one that is emailed.
     */
    troops_short: { ...troopShortage, more: z.array(z.object(troopShortage)).max(50).nullish(), lasting: z.boolean().nullish() },
}

const AccountEnds = z.array(z.object({ name: z.string(), endsAt: z.iso.datetime() })).optional()

/** Each time is an ISO string. */
const contents = [
    /** `bannedUntil` is null when the game didn't say. */
    aboutAccount("banned", { bannedUntil: z.iso.datetime().nullable() }),
    aboutAccount("auth_failed", { lastError: z.string().nullable() }),
    aboutAccount("crash_loop", { failures: z.number().int(), lastError: z.string() }),
    aboutAccount("shutoff", {}),
    aboutPlan("trial_started", { endsAt: z.iso.datetime() }),
    /** `accounts` are the game accounts whose time ends, soonest first, and `endsAt` the first end. A row from before licences has no accounts. */
    aboutPlan("plan_expiring", { endsAt: z.iso.datetime(), daysLeft: z.number().int(), accounts: AccountEnds }),
    aboutPlan("plan_expired", { endedAt: z.iso.datetime(), accounts: AccountEnds }),
    /** `seats` is how many licences it gave. A row from before licences also has the `packageId` and how many `codes`. */
    aboutPlan("purchase_completed", { seats: z.number().int(), points: z.number().int(), packageId: z.string().optional(), codes: z.number().int().optional() }),
    aboutAccount("incoming_attack", botNoticeData.incoming_attack),
    aboutAccount("station_result", botNoticeData.station_result),
    /** An event plugin switched itself off in the account's settings; `plugin` is its key. */
    aboutAccount("plugin_finished", { plugin: z.string().max(64), reason: PluginFinishReason }),
    aboutAccount("commander_conflict", botNoticeData.commander_conflict),
    aboutAccount("troops_short", botNoticeData.troops_short),
] as const

/** What happened, as stored in notifications.kind and notifications.data. */
export const NotificationContent = z.discriminatedUnion("kind", contents)
export type NotificationContent = z.infer<typeof NotificationContent>

const delivery = {
    id: z.number().int(),
    /** null for a plan notification, and once the account has been removed; `data` still says which one it was. */
    accountId: z.uuid().nullable(),
    createdAt: WireDate,
    readAt: WireDate.nullable(),
}
const [banned, authFailed, crashLoop, shutoff, trialStarted, planExpiring, planExpired, purchaseCompleted, incomingAttack, stationResult, pluginFinished, commanderConflict, troopsShort] = contents
export const Notification = z.discriminatedUnion("kind", [
    banned.extend(delivery), authFailed.extend(delivery), crashLoop.extend(delivery), shutoff.extend(delivery),
    trialStarted.extend(delivery), planExpiring.extend(delivery), planExpired.extend(delivery), purchaseCompleted.extend(delivery),
    incomingAttack.extend(delivery), stationResult.extend(delivery), pluginFinished.extend(delivery), commanderConflict.extend(delivery),
    troopsShort.extend(delivery),
])
export type Notification = z.infer<typeof Notification>

/**
 * A notification a running bot asks for through its Notify action. `key` names the one event it is about, so the
 * runner records each event once.
 */
export const BotNotice = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("incoming_attack"), key: z.string().min(1).max(100), data: z.object(botNoticeData.incoming_attack) }),
    z.object({ kind: z.literal("station_result"), key: z.string().min(1).max(100), data: z.object(botNoticeData.station_result) }),
    z.object({ kind: z.literal("commander_conflict"), key: z.string().min(1).max(100), data: z.object(botNoticeData.commander_conflict) }),
    z.object({ kind: z.literal("troops_short"), key: z.string().min(1).max(100), data: z.object(botNoticeData.troops_short) }),
])
export type BotNotice = z.infer<typeof BotNotice>

export const EmailState = z.enum(["pending", "sent", "skipped", "failed"])
export type EmailState = z.infer<typeof EmailState>

/** Which kinds are also emailed. */
export const NotificationPrefs = z.object({
    banned: z.boolean(), auth_failed: z.boolean(), crash_loop: z.boolean(), shutoff: z.boolean(),
    trial_started: z.boolean(), plan_expiring: z.boolean(), plan_expired: z.boolean(), purchase_completed: z.boolean(),
    incoming_attack: z.boolean(), station_result: z.boolean(), plugin_finished: z.boolean(), commander_conflict: z.boolean(),
    troops_short: z.boolean(),
})
export type NotificationPrefs = z.infer<typeof NotificationPrefs>
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
    banned: true, auth_failed: true, crash_loop: true, shutoff: false,
    trial_started: true, plan_expiring: true, plan_expired: true, purchase_completed: true,
    // Attacks can come many times a day, so these stay under the bell unless the player asks.
    incoming_attack: false, station_result: false,
    plugin_finished: false, commander_conflict: false,
    // Emailed only once a shortage has lasted 3 days.
    troops_short: true,
}

/** The stored preferences with the default for every kind the player never chose. */
export const notificationPrefs = (stored: unknown): NotificationPrefs =>
    ({ ...DEFAULT_NOTIFICATION_PREFS, ...NotificationPrefs.partial().catch({}).parse(stored) })

/** One notification in words, for the bell and the email. `t` is any translator, so the caller picks the language; texts live in the `notifications` namespace. */
export function notificationText(translate: Translate, { kind, data }: NotificationContent): { title: string; body: string } {
    const t = (key: string, options?: Record<string, unknown>) => translate(key, { ns: "notifications", ...options })
    const accountTimes = (accounts: { name: string; endsAt: string }[] = []) => accounts.map(({ name, endsAt }) => t("plan_time.account", { accountName: name, endsAt }))
    switch (kind) {
        case "banned": return {
            title: t("banned.title", { accountName: data.accountName }),
            body: data.bannedUntil ? t("banned.body", { until: data.bannedUntil }) : t("banned.bodyUnknownEnd"),
        }
        case "auth_failed": return { title: t("auth_failed.title", { accountName: data.accountName }), body: t("auth_failed.body") }
        case "crash_loop": return {
            title: t("crash_loop.title", { accountName: data.accountName }),
            body: t("crash_loop.body", { count: data.failures, lastError: data.lastError }),
        }
        case "shutoff": return { title: t("shutoff.title", { accountName: data.accountName }), body: t("shutoff.body") }
        case "trial_started": return { title: t("trial_started.title"), body: t("trial_started.body", { endsAt: data.endsAt }) }
        case "plan_expiring": return {
            title: t("plan_expiring.title", { count: data.daysLeft }),
            body: [...accountTimes(data.accounts), t("plan_expiring.body")].join(" "),
        }
        case "plan_expired": return { title: t("plan_expired.title"), body: [...accountTimes(data.accounts), t("plan_expired.body")].join(" ") }
        case "purchase_completed": return {
            title: t("purchase_completed.title"),
            body: [
                t("purchase_completed.licences", { count: data.seats }),
                data.points ? t("purchase_completed.points", { count: data.points }) : "",
            ].filter(Boolean).join(" "),
        }
        case "incoming_attack": return {
            title: t("incoming_attack.title", { attacker: data.attacker, castle: data.castle, accountName: data.accountName }),
            body: t("incoming_attack.body", { arrival: data.arrival }),
        }
        case "plugin_finished": return {
            title: t("plugin_finished.title", { plugin: translate(data.plugin, { ns: "bot", defaultValue: data.plugin }), accountName: data.accountName }),
            body: t(`plugin_finished.body.${data.reason}`),
        }
        case "commander_conflict": return {
            title: t("commander_conflict.title", { accountName: data.accountName }),
            body: [
                t(`commander_conflict.source.${data.source}`),
                t("commander_conflict.commanders", { list: data.commanders.join(", ") }),
                t("commander_conflict.plugins", { list: data.plugins.map(plugin => translate(plugin, { ns: "bot", defaultValue: plugin })).join(", ") }),
                t(data.skipping ? "commander_conflict.skipping" : "commander_conflict.notSkipping"),
            ].join(" "),
        }
        case "troops_short": {
            const nameOf = (plugin: string) => translate(plugin, { ns: "bot", defaultValue: plugin })
            if (data.more?.length) {
                const list = [data, ...data.more].map(({ plugin, castle, missing }) =>
                    `${nameOf(plugin)} (${castle})${missing.length ? `: ${missing.join(", ")}` : ""}`).join("; ")
                return {
                    title: t("troops_short.several.title", { accountName: data.accountName }),
                    body: `${t(data.lasting ? "troops_short.several.bodyLasting" : "troops_short.several.body", { list })} ${t("troops_short.several.advice")}`,
                }
            }
            return {
                title: t("troops_short.title", { plugin: nameOf(data.plugin), accountName: data.accountName }),
                body: [
                    t(data.lasting ? "troops_short.bodyLasting" : "troops_short.body", { castle: data.castle }),
                    data.missing.length ? t("troops_short.missing", { list: data.missing.join(", ") }) : "",
                    t("troops_short.advice"),
                ].filter(Boolean).join(" "),
            }
        }
        case "station_result": {
            const where = { castle: data.castle, accountName: data.accountName }
            switch (data.outcome) {
                case "stationed": return {
                    title: t("station_result.stationed.title", where),
                    body: data.destination ? t("station_result.stationed.body", { destination: data.destination }) : t("station_result.stationed.bodyNoDestination"),
                }
                case "partial": return {
                    title: t("station_result.partial.title", where),
                    body: t("station_result.partial.body", { destination: data.destination ?? "?", left: data.left ?? "?" }),
                }
                case "gates_opened": return { title: t("station_result.gates_opened.title", where), body: t("station_result.gates_opened.body", { rubies: data.rubies ?? "?" }) }
                case "gates_unsure":
                case "gates_over_cap":
                case "gates_no_rubies":
                    return { title: t(`station_result.${data.outcome}.title`, where), body: t(`station_result.${data.outcome}.body`, { rubies: data.rubies ?? "?" }) }
                case "unprotected": return { title: t("station_result.unprotected.title", where), body: t("station_result.unprotected.body") }
            }
        }
    }
}
