import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { LEGAL_VERSION } from "@gge/contracts"
import { legalAcceptances, users } from "@gge/db"
import { PASSWORD, startApi, type Api } from "./harness.ts"

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())

const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { data?: { code?: string } }) => e.data?.code)
const idOf = async (username: string) => (await api.db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]?.id
const rowsOf = (userId: string) => api.db.select().from(legalAcceptances).where(eq(legalAcceptances.userId, userId))
const signup = (username: string, termsVersion?: string) =>
    api.client().api.auth.signup({ username, email: `${username}@example.test`, password: PASSWORD, termsVersion })

/** A player from before the terms existed: signed in, with nothing accepted. */
async function earlierPlayer(username: string) {
    const player = await api.player(username)
    const id = (await idOf(username))!
    await api.db.delete(legalAcceptances).where(eq(legalAcceptances.userId, id))
    return { ...player, id }
}

describe("signing up", () => {
    test.each([["no version", undefined], ["an old version", "2020-01-01"]])("is refused with %s, and no account is made", async (_, version) => {
        expect(await refusal(signup("latecomer", version))).toBe("TERMS_VERSION_OLD")
        expect(await idOf("latecomer")).toBeUndefined()
    })

    test("with the current version stores what was accepted", async () => {
        expect(await signup("agreeable", LEGAL_VERSION)).toMatchObject({ termsAccepted: true })
        expect(await rowsOf((await idOf("agreeable"))!)).toMatchObject([{ version: LEGAL_VERSION, acceptedAt: expect.any(Date) }])
    })
})

describe("accepting later", () => {
    test("a player from before the terms is asked until they accept", async () => {
        const player = await earlierPlayer("veteran")
        expect(await player.api.auth.me()).toMatchObject({ termsAccepted: false })
        await player.api.account.acceptTerms({ version: LEGAL_VERSION })
        expect(await player.api.auth.me()).toMatchObject({ termsAccepted: true })
    })

    test("having accepted an older version doesn't count, and its proof is kept", async () => {
        const player = await earlierPlayer("oldhand")
        await api.db.insert(legalAcceptances).values({ userId: player.id, version: "2020-01-01" })
        expect(await player.api.auth.me()).toMatchObject({ termsAccepted: false })
        await player.api.account.acceptTerms({ version: LEGAL_VERSION })
        expect((await rowsOf(player.id)).map(row => row.version).sort()).toEqual(["2020-01-01", LEGAL_VERSION])
    })

    test("a version that is no longer current is refused", async () => {
        const player = await earlierPlayer("slowpoke")
        expect(await refusal(player.api.account.acceptTerms({ version: "2020-01-01" }))).toBe("TERMS_VERSION_OLD")
        expect(await rowsOf(player.id)).toEqual([])
    })

    test("accepting twice keeps the first time", async () => {
        const player = await earlierPlayer("keen")
        await player.api.account.acceptTerms({ version: LEGAL_VERSION })
        const [first] = await rowsOf(player.id)
        await player.api.account.acceptTerms({ version: LEGAL_VERSION })
        expect(await rowsOf(player.id)).toEqual([first])
    })

    test("needs a signed-in player", async () => {
        expect(await refusal(api.client().api.account.acceptTerms({ version: LEGAL_VERSION }))).toBe("SIGN_IN_REQUIRED")
    })
})

test("the export lists what the player accepted", async () => {
    const player = await api.player("archivist")
    expect((await player.api.account.exportData()).termsAccepted).toEqual([{ version: LEGAL_VERSION, acceptedAt: expect.any(Date) }])
})

test("deleting the account deletes its acceptances", async () => {
    const player = await api.player("leaver")
    const id = (await idOf("leaver"))!
    await player.api.account.deleteMe({ password: PASSWORD, confirmUsername: "leaver" })
    expect(await api.db.select().from(legalAcceptances).where(eq(legalAcceptances.userId, id))).toEqual([])
})
