import { and, eq, inArray, ne } from "drizzle-orm"
import { gameLoginHash, trialGameAccounts, type Db, type GameLogin } from "@gge/db"

/**
 * Marks these game accounts as run on the user's trial, leaving any that already are as they were.
 * Returns false when one of them was run on another user's trial.
 */
export async function claimTrialAccounts(tx: Pick<Db, "select" | "insert">, userId: string, accounts: GameLogin[]) {
    const hashes = [...new Set(accounts.map(gameLoginHash))]
    if (!hashes.length)
        return true
    await tx.insert(trialGameAccounts).values(hashes.map(accountHash => ({ accountHash, userId }))).onConflictDoNothing()
    const [taken] = await tx.select({ hash: trialGameAccounts.accountHash }).from(trialGameAccounts)
        .where(and(inArray(trialGameAccounts.accountHash, hashes), ne(trialGameAccounts.userId, userId))).limit(1)
    return !taken
}

/** Takes back the user's claim on a game account their trial never ran, so a mistyped name doesn't use up someone else's trial. */
export async function releaseTrialAccount(tx: Pick<Db, "delete">, userId: string, accountHash: string) {
    await tx.delete(trialGameAccounts).where(and(eq(trialGameAccounts.userId, userId), eq(trialGameAccounts.accountHash, accountHash)))
}
