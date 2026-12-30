import * as z from "zod"

/** How long a licence that was bought, or swapped for points, runs one game account. */
export const LICENCE_DAYS = 28
export const MAX_LICENCES_PER_PURCHASE = 50
/** Game accounts one login may hold while billing is live, with a licence or without. An event twin of a main isn't counted. */
export const MAX_ACCOUNTS = 50

export const LICENCE_SOURCES = ["purchase", "points", "trial", "admin"] as const
export type LicenceSource = typeof LICENCE_SOURCES[number]
export const LICENCE_STATES = ["unused", "waiting", "queued", "running", "ended", "cancelled"] as const
export type LicenceState = typeof LICENCE_STATES[number]

/** A free trial used on a game account that another user's trial already ran. */
export const TRIAL_GAME_ACCOUNT_USED = "TRIAL_GAME_ACCOUNT_USED"
/** A player started a game account that has no time. */
export const NO_LICENCE = "NO_LICENCE"
/** A second licence for a game account whose first still waits for the bot to sign in. */
export const LICENCE_WAITING = "LICENCE_WAITING"
export const LICENCE_USED = "LICENCE_USED"
export const LICENCE_CANCELLED = "LICENCE_CANCELLED"
/** The server or name of a game account with time left can't change: its licence would lose its account. */
export const ACCOUNT_LICENSED = "ACCOUNT_LICENSED"
export const ACCOUNT_LIMIT = "ACCOUNT_LIMIT"

export type LicenceTimes = { source: LicenceSource; usedAt: Date | null; startsAt: Date | null; endsAt: Date | null; revokedAt: Date | null }

/** `waiting` is used but not started: its time starts when the bot first signs in. A licence covers startsAt up to but not including endsAt. */
export function licenceState({ usedAt, startsAt, endsAt, revokedAt }: LicenceTimes, now: Date): LicenceState {
    if (revokedAt)
        return "cancelled"
    if (!usedAt)
        return "unused"
    if (!startsAt || !endsAt)
        return "waiting"
    if (startsAt > now)
        return "queued"
    return endsAt > now ? "running" : "ended"
}

/** The time a game account has: until when, with the licences queued behind the running one, or waiting for the first sign-in. */
export const Cover = z.discriminatedUnion("waiting", [
    z.object({ waiting: z.literal(true) }),
    z.object({ waiting: z.literal(false), endsAt: z.date(), isTrial: z.boolean() }),
])
export type Cover = z.infer<typeof Cover>

/** The time that these licences, all of one player on one game login, give at `now`; null for none. */
export function coverOf(licences: LicenceTimes[], now: Date): Cover | null {
    const inState = (state: LicenceState) => licences.filter(licence => licenceState(licence, now) === state)
    const [running] = inState("running")
    if (!running)
        return inState("waiting").length ? { waiting: true } : null
    let end = running.endsAt!
    for (const next of inState("queued").sort((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime()))
        if (next.startsAt! <= end && next.endsAt! > end)
            end = next.endsAt!
    return { waiting: false, endsAt: end, isTrial: running.source === "trial" }
}

/** The next moment after `now` at which one of these licences starts or ends; null when none does. */
export function nextLicenceChange(licences: LicenceTimes[], now: Date): Date | null {
    const edges = licences.filter(licence => !licence.revokedAt).flatMap(({ startsAt, endsAt }) => [startsAt, endsAt])
        .flatMap(at => at && at > now ? [at.getTime()] : [])
    return edges.length ? new Date(Math.min(...edges)) : null
}

/** A licence as a player who holds, used or bought it sees it. */
export const Licence = z.object({
    id: z.uuid(),
    source: z.enum(LICENCE_SOURCES),
    state: z.enum(LICENCE_STATES),
    days: z.number().int(),
    /** Whether the caller may use it: it is unused and theirs. */
    usable: z.boolean(),
    /** What gives it to someone else. Only for its buyer, until it is used. */
    code: z.string().nullable(),
    /** The game account it is on; null when unused, on someone else's account, or once the caller has removed the account. */
    accountId: z.uuid().nullable(),
    /** The username of someone else who has it by its code; null when nobody does, or that player is gone. */
    givenTo: z.string().nullable(),
    startsAt: z.date().nullable(),
    endsAt: z.date().nullable(),
    createdAt: z.date(),
})
export type Licence = z.infer<typeof Licence>
