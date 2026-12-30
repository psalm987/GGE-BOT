import { and, eq, sql } from "drizzle-orm"
import { LEGAL_VERSION } from "@gge/contracts"
import { legalAcceptances, users, type Db } from "@gge/db"
import { fail } from "../errors.ts"

/** For a query that joins `users`: whether that user accepted the current terms. */
export const termsAcceptedColumn = sql<boolean>`exists (select 1 from ${legalAcceptances} where ${legalAcceptances.userId} = ${users.id} and ${legalAcceptances.version} = ${LEGAL_VERSION})`

export async function hasAcceptedTerms(db: Pick<Db, "select">, userId: string) {
    const rows = await db.select({ version: legalAcceptances.version }).from(legalAcceptances)
        .where(and(eq(legalAcceptances.userId, userId), eq(legalAcceptances.version, LEGAL_VERSION)))
    return rows.length > 0
}

/** `seen` is the version the player's screen showed. An app opened before the text changed shows an old one, or none. */
export function requireCurrentTerms(seen: string | undefined) {
    if (seen !== LEGAL_VERSION)
        throw fail("CONFLICT", "TERMS_VERSION_OLD")
}

/** Accepting again keeps the first time. */
export async function recordAcceptance(db: Pick<Db, "insert">, userId: string) {
    await db.insert(legalAcceptances).values({ userId, version: LEGAL_VERSION }).onConflictDoNothing()
}
