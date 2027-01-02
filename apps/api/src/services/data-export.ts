import { asc, eq, inArray } from "drizzle-orm"
import { LOG_RETENTION, discordEventAlerts, notificationPrefs, type DataExport, type ReportKind } from "@gge/contracts"
import {
    auditLog, banReports, botProblems, botRuns, botStatus, discordEventAlertsSent, discordVerifiedChannels, gameAccounts, legalAcceptances, notifications, pluginMemory, pluginSettings, pointsLedger, publicStatus, purchases, servers,
    toNotification, users, virtualPresets, wheelPrizes,
} from "@gge/db"
import type { Ctx } from "../context.ts"
import { listLicences } from "./licences.ts"
import { playerLines } from "./logs.ts"
import { toVirtualPreset } from "./virtual-presets.ts"
import { purchaseColumns } from "./purchases.ts"
import { fail } from "../errors.ts"

/** Everything stored about the user. Each query names its columns, so a sealed password or a password hash is never read. */
export async function exportData(ctx: Pick<Ctx, "db" | "limits">, userId: string): Promise<DataExport> {
    if (!ctx.limits.dataExport.hit(userId))
        throw fail("TOO_MANY_REQUESTS", "EXPORT_RATE_LIMITED")
    const { db } = ctx
    const [profile] = await db.select({
        username: users.username, email: users.email, emailVerifiedAt: users.emailVerifiedAt, role: users.role,
        maxBots: users.maxBots, createdAt: users.createdAt, notificationPrefs: users.notificationPrefs,
        locale: users.locale, detectedLocale: users.detectedLocale, discordStatusChannel: users.discordStatusChannel,
        discordEventAlerts: users.discordEventAlerts,
    }).from(users).where(eq(users.id, userId))
    if (!profile)
        throw fail("UNAUTHORIZED", "SIGN_IN_REQUIRED")

    const accounts = await db.select({
        id: gameAccounts.id, name: gameAccounts.name, server: servers.label, externalEvent: gameAccounts.externalEvent,
        desiredState: gameAccounts.desiredState, schedule: gameAccounts.schedule, createdAt: gameAccounts.createdAt,
        status: botStatus,
    }).from(gameAccounts)
        .innerJoin(servers, eq(servers.id, gameAccounts.serverId))
        .leftJoin(botStatus, eq(botStatus.accountId, gameAccounts.id))
        .where(eq(gameAccounts.ownerId, userId)).orderBy(asc(gameAccounts.createdAt))
    const ids = accounts.map(account => account.id)
    const ofAccounts = <T>(query: () => Promise<T[]>) => ids.length ? query() : Promise.resolve([])

    const [settings, memory, problems, presets, runs, logs, notified, audit, held, bought, points, channels, eventAlertsSent, bans, wheel, termsAccepted] = await Promise.all([
        ofAccounts(() => db.select().from(pluginSettings).where(inArray(pluginSettings.accountId, ids)).orderBy(asc(pluginSettings.accountId), asc(pluginSettings.pluginKey))),
        ofAccounts(() => db.select().from(pluginMemory).where(inArray(pluginMemory.accountId, ids)).orderBy(asc(pluginMemory.accountId), asc(pluginMemory.plugin))),
        ofAccounts(() => db.select({ accountId: botProblems.accountId, plugin: botProblems.plugin, command: botProblems.command, error: botProblems.error, count: botProblems.count, firstAt: botProblems.firstAt, lastAt: botProblems.lastAt })
            .from(botProblems).where(inArray(botProblems.accountId, ids)).orderBy(asc(botProblems.accountId), asc(botProblems.id))),
        db.select().from(virtualPresets).where(eq(virtualPresets.ownerId, userId)).orderBy(asc(virtualPresets.createdAt), asc(virtualPresets.id)),
        ofAccounts(() => db.select({ id: botRuns.id, accountId: botRuns.accountId, startedAt: botRuns.startedAt, endedAt: botRuns.endedAt, endReason: botRuns.endReason, error: botRuns.error })
            .from(botRuns).where(inArray(botRuns.accountId, ids)).orderBy(asc(botRuns.id))),
        playerLines(db, userId),
        db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(asc(notifications.id)),
        db.select({ action: auditLog.action, targetType: auditLog.targetType, targetId: auditLog.targetId, meta: auditLog.meta, ts: auditLog.ts })
            .from(auditLog).where(eq(auditLog.actorId, userId)).orderBy(asc(auditLog.id)),
        listLicences(db, userId),
        db.select(purchaseColumns).from(purchases)
            .where(eq(purchases.buyerId, userId)).orderBy(asc(purchases.createdAt), asc(purchases.id)),
        db.select({ id: pointsLedger.id, delta: pointsLedger.delta, reason: pointsLedger.reason, createdAt: pointsLedger.createdAt })
            .from(pointsLedger).where(eq(pointsLedger.userId, userId)).orderBy(asc(pointsLedger.id)),
        db.select({ channelId: discordVerifiedChannels.channelId, source: discordVerifiedChannels.source, verifiedAt: discordVerifiedChannels.verifiedAt })
            .from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, userId)).orderBy(asc(discordVerifiedChannels.verifiedAt), asc(discordVerifiedChannels.channelId)),
        db.select({ server: servers.label, eventId: discordEventAlertsSent.eventId, endsAt: discordEventAlertsSent.endsAt, sentAt: discordEventAlertsSent.sentAt })
            .from(discordEventAlertsSent).innerJoin(servers, eq(servers.id, discordEventAlertsSent.serverId))
            .where(eq(discordEventAlertsSent.userId, userId)).orderBy(asc(discordEventAlertsSent.sentAt), asc(discordEventAlertsSent.serverId), asc(discordEventAlertsSent.eventId)),
        // By player, not by account: a report outlives a removed account.
        db.select({ kind: banReports.kind, accountId: banReports.accountId, accountName: banReports.accountName, detectedAt: banReports.detectedAt, lastPlayedAt: banReports.lastPlayedAt, bannedUntil: banReports.bannedUntil, snapshot: banReports.snapshot })
            .from(banReports).where(eq(banReports.ownerId, userId)).orderBy(asc(banReports.detectedAt)),
        ofAccounts(() => db.select().from(wheelPrizes).where(inArray(wheelPrizes.accountId, ids))
            .orderBy(asc(wheelPrizes.accountId), asc(wheelPrizes.day), asc(wheelPrizes.wheel), asc(wheelPrizes.prize))),
        db.select({ version: legalAcceptances.version, acceptedAt: legalAcceptances.acceptedAt })
            .from(legalAcceptances).where(eq(legalAcceptances.userId, userId)).orderBy(asc(legalAcceptances.acceptedAt)),
    ])
    // As in the app, at most the newest lines of each report.
    const reported = (wanted: ReportKind) => bans.filter(({ kind }) => kind === wanted)
        .map(({ kind: _, snapshot: { reason, plugins, offPlugins, schedule, externalEvent, runs: before, problems: refused, logs: lines }, ...report }) => ({
            ...report, reason, plugins, offPlugins, schedule, externalEvent, runs: before, problems: refused,
            logs: lines.slice(-LOG_RETENTION.perAccount).map(({ ts, level, message }) => ({ ts, level, message })),
        }))
    return {
        exportedAt: new Date(),
        profile: { ...profile, emailVerified: profile.emailVerifiedAt !== null, notificationPrefs: notificationPrefs(profile.notificationPrefs), discordEventAlerts: discordEventAlerts(profile.discordEventAlerts) },
        termsAccepted,
        accounts: accounts.map(({ status, ...account }) => ({ ...account, status: status ? publicStatus(status) : null })),
        pluginSettings: settings,
        verifiedDiscordChannels: channels,
        eventAlertsSent,
        pluginMemory: memory,
        problems,
        wheelPrizes: wheel,
        banReports: reported("banned"),
        removedAccounts: reported("removed"),
        virtualPresets: presets.map(toVirtualPreset),
        runs,
        logs,
        notifications: notified.map(toNotification),
        audit,
        licences: held,
        purchases: bought,
        points,
    }
}
