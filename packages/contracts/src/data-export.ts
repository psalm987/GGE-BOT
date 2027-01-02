import * as z from "zod"
import { VirtualPreset } from "./army.ts"
import { BanSnapshot } from "./ban-reports.ts"
import { PointsEntry, Purchase } from "./billing.ts"
import { Licence } from "./licences.ts"
import { DiscordEventAlerts } from "./discord-events.ts"
import { Notification, NotificationPrefs } from "./notifications.ts"
import { AccountProblem, BotStatus, DesiredState, LocaleCode, Role, Run } from "./schemas.ts"
import { Wheel, WheelPrizeKind } from "./worker-messages.ts"

/** What a report tells its player. The proxy and the runner's own settings are left out. */
const AccountReport = BanSnapshot.pick({ reason: true, plugins: true, offPlugins: true, schedule: true, externalEvent: true, runs: true, problems: true }).extend({
    accountId: z.uuid(),
    /** The account's name when the report was saved; it may be removed by now. */
    accountName: z.string(),
    detectedAt: z.date(),
    lastPlayedAt: z.date().nullable(),
    bannedUntil: z.date().nullable(),
    logs: z.array(BanSnapshot.shape.logs.element.pick({ ts: true, level: true, message: true })),
})

/**
 * Everything the app holds about one player, for them to download. Game passwords, the panel password hash,
 * admins' notes and payment provider references are not part of it; the schema strips any field it doesn't name.
 */
export const DataExport = z.object({
    exportedAt: z.date(),
    profile: z.object({
        username: z.string(),
        email: z.string().nullable(),
        emailVerified: z.boolean(),
        role: Role,
        maxBots: z.number().int(),
        createdAt: z.date(),
        notificationPrefs: NotificationPrefs,
        locale: LocaleCode.nullable(),
        detectedLocale: LocaleCode.nullable(),
        discordStatusChannel: z.string().nullable(),
        discordEventAlerts: DiscordEventAlerts,
    }),
    /** Each version of the terms and policies the player accepted. */
    termsAccepted: z.array(z.object({ version: z.string(), acceptedAt: z.date() })),
    accounts: z.array(z.object({
        id: z.uuid(),
        name: z.string(),
        server: z.string(),
        externalEvent: z.boolean(),
        desiredState: DesiredState,
        schedule: z.unknown(),
        createdAt: z.date(),
        status: BotStatus.nullable(),
    })),
    /** These three name their account by `accountId`. */
    pluginSettings: z.array(z.object({ accountId: z.uuid(), pluginKey: z.string(), enabled: z.boolean(), options: z.unknown() })),
    /** The Discord channels the player proved they control, or that were trusted when verification began. */
    verifiedDiscordChannels: z.array(z.object({ channelId: z.string(), source: z.enum(["code", "migration"]), verifiedAt: z.date() })),
    /** The last run of each event, on each server, the player was alerted to in Discord. */
    eventAlertsSent: z.array(z.object({ server: z.string(), eventId: z.number().int(), endsAt: z.date(), sentAt: z.date() })),
    runs: z.array(Run.extend({ accountId: z.uuid() })),
    /** The newest lines of each account, as many as the app shows. */
    logs: z.array(z.object({ accountId: z.uuid(), ts: z.date(), level: z.number().int(), message: z.string() })),
    /** What the accounts' plugins keep across runs, such as the event levels they have finished. */
    pluginMemory: z.array(z.object({ accountId: z.uuid(), plugin: z.string(), data: z.unknown(), updatedAt: z.date() })),
    /** The game's refusals the runner keeps per account. */
    problems: z.array(AccountProblem.extend({ accountId: z.uuid() })),
    /** What the wheels won, per account, wheel, UTC day (`YYYY-MM-DD`) and prize. */
    wheelPrizes: z.array(z.object({
        accountId: z.uuid(), wheel: Wheel, day: z.string(), prize: z.string(), kind: WheelPrizeKind, name: z.string(),
        wins: z.number().int(), amount: z.number().int(), tickets: z.number().int(), lastAt: z.date(),
    })),
    /** What each account's bot was doing before a ban. */
    banReports: z.array(AccountReport),
    /** The same of the accounts the player removed in the last 14 days. */
    removedAccounts: z.array(AccountReport),
    /** The wave plans every account above can send. */
    virtualPresets: z.array(VirtualPreset),
    notifications: z.array(Notification),
    /** What the player did, as the audit log recorded it. */
    audit: z.array(z.object({ action: z.string(), targetType: z.string().nullable(), targetId: z.string().nullable(), meta: z.unknown(), ts: z.date() })),
    /** Every licence the player held, used or bought, newest first. */
    licences: z.array(Licence),
    purchases: z.array(Purchase),
    /** Every points change, oldest first. */
    points: z.array(PointsEntry),
})
export type DataExport = z.infer<typeof DataExport>
