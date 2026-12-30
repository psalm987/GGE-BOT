import { createHash } from "node:crypto"
import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm"
import { MAX_ACCOUNTS, coverOf, entitledAccountIds, nextLicenceChange, twinMainIds, type Cover } from "@gge/contracts"
import { insertNotification } from "./notifications.ts"
import { appSettings, gameAccounts, gameSignIns, licences, users } from "./schema.ts"
import type { Db } from "./index.ts"

type Reader = Pick<Db, "select">
type Tx = Pick<Db, "select" | "insert" | "update">

/** The go-live switch. While it is off, licences restrict nobody. */
export async function isBillingLive(db: Reader) {
    const [settings] = await db.select({ billingLive: appSettings.billingLive }).from(appSettings)
    return settings?.billingLive ?? false
}

/** One login to the game: an account name, in any case, on a game server. An account's row and its event twin's share it. */
export type GameLogin = { serverId: number; name: string }

/** Hex SHA-256 of `<server id>:<lower(game name)>`. A main and its event twin are one game account, so they share it. */
export const gameLoginHash = ({ serverId, name }: GameLogin) =>
    createHash("sha256").update(`${serverId}:${name.toLowerCase()}`).digest("hex")

/** Whether billing covers a user while it is live: what an admin chose, or players yes and admins no. */
export const billedColumn = sql<boolean>`coalesce(${users.billing}, ${users.role} = 'user')`

/** Whether this user's game accounts need licences now: billing is live and covers them. */
export async function isBilled(db: Reader, userId: string) {
    if (!await isBillingLive(db))
        return false
    const [user] = await db.select({ billed: billedColumn }).from(users).where(eq(users.id, userId))
    return user?.billed ?? false
}

/** The users columns loadStanding reads. */
export const ownerColumns = { id: users.id, role: users.role, maxBots: users.maxBots, billed: billedColumn }
export type OwnerRow = { id: string; role: "user" | "admin"; maxBots: number; billed: boolean }

/** How many game accounts this user may have. An event twin of a main isn't counted. */
export const loadAccountLimit = async (db: Reader, owner: Pick<OwnerRow, "maxBots" | "billed">) => owner.billed && await isBillingLive(db) ? MAX_ACCOUNTS : owner.maxBots

const accountColumns = {
    ownerId: gameAccounts.ownerId, id: gameAccounts.id, serverId: gameAccounts.serverId, name: gameAccounts.name,
    externalEvent: gameAccounts.externalEvent, createdAt: gameAccounts.createdAt, desiredState: gameAccounts.desiredState, proxyId: gameAccounts.proxyId,
}

/**
 * Where these owners' accounts stand at `now`: the one check every screen, the API and the runner share. For an owner
 * billing doesn't cover, or while it is off, users.max_bots decides and no licence is read.
 */
export async function loadStanding(db: Reader, owners: OwnerRow[], now = new Date()) {
    const billed = new Set(await isBillingLive(db) ? owners.filter(owner => owner.billed).map(owner => owner.id) : [])
    const standing = {
        /** Ids of the owners whose accounts need licences. */
        billed,
        /** Ids of the accounts that may run. */
        entitled: new Set<string>(),
        /** Each event twin's id with its main's. */
        mainOf: new Map<string, string>(),
        /** By account id, the time it has. An account with none is left out. */
        cover: new Map<string, Cover>(),
        /** By owner id, the next moment one of their accounts' licences starts or ends. */
        nextChange: new Map<string, Date>(),
    }
    if (!owners.length)
        return { ...standing, accounts: [] }
    const ids = owners.map(owner => owner.id)
    const [accounts, used] = await Promise.all([
        db.select(accountColumns).from(gameAccounts).where(inArray(gameAccounts.ownerId, ids)),
        billed.size
            ? db.select().from(licences).where(and(
                inArray(licences.usedBy, [...billed]), isNotNull(licences.usedAt), isNull(licences.revokedAt), or(isNull(licences.endsAt), gt(licences.endsAt, now))))
            : [],
    ])
    const accountsOf = Map.groupBy(accounts, account => account.ownerId)
    const licencesOn = Map.groupBy(used, licence => `${licence.usedBy}:${licence.accountHash}`)
    for (const owner of owners) {
        const mine = accountsOf.get(owner.id) ?? []
        for (const account of mine) {
            const held = licencesOn.get(`${owner.id}:${gameLoginHash(account)}`) ?? []
            const cover = coverOf(held, now)
            if (cover)
                standing.cover.set(account.id, cover)
            const change = nextLicenceChange(held, now)
            const soonest = standing.nextChange.get(owner.id)
            if (change && (!soonest || change < soonest))
                standing.nextChange.set(owner.id, change)
        }
        const covered = billed.has(owner.id) ? new Set(mine.filter(account => standing.cover.has(account.id)).map(account => account.id)) : null
        for (const id of entitledAccountIds({ ...owner, covered }, mine))
            standing.entitled.add(id)
        for (const [twin, main] of twinMainIds(mine))
            standing.mainOf.set(twin, main)
    }
    return { ...standing, accounts }
}
export type Standing = Awaited<ReturnType<typeof loadStanding>>

/** Tells a player that their trial's time has started. Once: a player has one trial. */
export const tellTrialStarted = (tx: Tx, userId: string, endsAt: Date) =>
    insertNotification(tx, { userId, kind: "trial_started", data: { endsAt: endsAt.toISOString() }, dedupKey: "trial_started" })

/**
 * The game let the bot in to this login. Remembers it, and while billing covers them starts the time of a licence that
 * waited for it. Repeating it changes nothing. The player's row is locked first, as for every write to their licences.
 */
export async function recordSignIn(tx: Tx, userId: string, login: GameLogin, now = new Date()) {
    const accountHash = gameLoginHash(login)
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
    await tx.insert(gameSignIns).values({ userId, accountHash, firstAt: now }).onConflictDoNothing()
    if (!await isBilled(tx, userId))
        return undefined
    const [started] = await tx.update(licences)
        .set({ startsAt: now, endsAt: sql`${now.toISOString()}::timestamptz + make_interval(hours => ${licences.days} * 24)` })
        .where(and(eq(licences.usedBy, userId), eq(licences.accountHash, accountHash), isNotNull(licences.usedAt), isNull(licences.startsAt), isNull(licences.revokedAt)))
        .returning()
    if (started?.source === "trial")
        await tellTrialStarted(tx, userId, started.endsAt!)
    return started
}
