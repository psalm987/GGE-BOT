import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { MAX_VIRTUAL_PRESETS, MAX_WAVES, emptyPlan, type ManualPlan } from "@gge/contracts"
import { pluginCatalog, users, virtualPresets } from "@gge/db"
import { PASSWORD, startApi, type Api } from "./harness.ts"

let api: Api
type Player = Awaited<ReturnType<Api["player"]>>
beforeAll(async () => {
    api = await startApi()
    await api.db.insert(pluginCatalog).values({ key: "attackWaves", force: false, hidden: false, category: "attack", options: [{ type: "Waves", key: "waves" }, { type: "Checkbox", key: "loud", default: false }] })
})
afterAll(() => api.close())

const errorOf = (promise: Promise<unknown>) => promise.then(() => null, (e: { code: string; message: string; data?: { code: string; params: unknown } }) => e)
const codeOf = async (promise: Promise<unknown>) => (await errorOf(promise))?.data?.code ?? (await errorOf(promise))?.code ?? "ok"
const newAccount = (name: string) => ({ name, serverId: 26, password: "pw", externalEvent: false, plugins: {} })
const planWith = (preset: number): ManualPlan => ({ ...emptyPlan(), waves: emptyPlan().waves.map((wave, i) => i === 0 ? { kind: "preset" as const, preset } : wave) })
const wavesFor = (presetId: string) => ({ attackWaves: { enabled: true, options: { waves: { kind: "virtual" as const, presetId } } } })
const ownerIdOf = async (username: string) => (await api.db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id

async function playerWithAccount(username: string) {
    const player = await api.player(username)
    await api.db.update(users).set({ maxBots: 5 }).where(eq(users.username, username))
    const account = await player.api.accounts.create(newAccount(`${username}-keep`))
    return { player, account }
}

describe("virtual presets", () => {
    test("a player lists, creates, renames and removes their presets", async () => {
        const { player } = await playerWithAccount("ada")
        expect(await player.api.virtualPresets.list()).toEqual([])

        const made = await player.api.virtualPresets.create({ name: "  Main push ", plan: planWith(3) })
        expect(made).toMatchObject({ name: "Main push", plan: planWith(3) })
        expect(await player.api.virtualPresets.list()).toEqual([made])

        const edited = await player.api.virtualPresets.update({ id: made.id, name: "Main PUSH", plan: planWith(4) })
        expect(edited).toMatchObject({ id: made.id, name: "Main PUSH", plan: planWith(4) })
        expect(edited.updatedAt.getTime()).toBeGreaterThan(made.updatedAt.getTime())

        await player.api.virtualPresets.remove({ id: made.id })
        expect(await player.api.virtualPresets.list()).toEqual([])
    })

    test("another player never sees a preset, and their edit or delete of it answers exactly like one that does not exist", async () => {
        const owner = await playerWithAccount("bea")
        const stranger = await playerWithAccount("cyril")
        const preset = await owner.player.api.virtualPresets.create({ name: "Mine", plan: planWith(1) })
        const nowhere = crypto.randomUUID()

        const refused = async (call: (target: string) => Promise<unknown>) => {
            const [real, none] = [await errorOf(call(preset.id)), await errorOf(call(nowhere))]
            expect(real).not.toBeNull()
            expect({ ...real, stack: undefined }).toEqual({ ...none, stack: undefined })
            return real!.data!.code
        }
        expect(await stranger.player.api.virtualPresets.list()).toEqual([])
        expect(await refused(id => stranger.player.api.virtualPresets.update({ id, name: "Stolen", plan: planWith(2) }))).toBe("VIRTUAL_PRESET_NOT_FOUND")
        expect(await refused(id => stranger.player.api.virtualPresets.remove({ id }))).toBe("VIRTUAL_PRESET_NOT_FOUND")

        expect(await owner.player.api.virtualPresets.list()).toEqual([preset])
    })

    test("a player keeps at most MAX_VIRTUAL_PRESETS across all their accounts, and a delete makes room", async () => {
        const { player } = await playerWithAccount("dina")
        await player.api.accounts.create(newAccount("dina-second"))
        const made = []
        for (let i = 0; i < MAX_VIRTUAL_PRESETS; i++)
            made.push(await player.api.virtualPresets.create({ name: `plan ${i}`, plan: emptyPlan() }))
        const refused = await errorOf(player.api.virtualPresets.create({ name: "one too many", plan: emptyPlan() }))
        expect(refused).toMatchObject({ code: "FORBIDDEN", data: { code: "VIRTUAL_PRESET_LIMIT", params: { max: MAX_VIRTUAL_PRESETS } } })
        expect(refused!.message).toBe(`You can keep up to ${MAX_VIRTUAL_PRESETS} presets across your accounts. Delete one to add another.`)

        const other = await playerWithAccount("dina-other")
        expect(await codeOf(other.player.api.virtualPresets.create({ name: "plan 0", plan: emptyPlan() }))).toBe("ok")

        await player.api.virtualPresets.remove({ id: made[0]!.id })
        expect(await codeOf(player.api.virtualPresets.create({ name: "one too many", plan: emptyPlan() }))).toBe("ok")
    })

    test("a player already past the limit keeps every preset and adds none until under it", async () => {
        const { player } = await playerWithAccount("elle")
        const ownerId = await ownerIdOf("elle")
        const kept = await api.db.insert(virtualPresets)
            .values(Array.from({ length: MAX_VIRTUAL_PRESETS + 2 }, (_, i) => ({ ownerId, name: `moved ${i}`, plan: emptyPlan() }))).returning()
        expect(await player.api.virtualPresets.list()).toHaveLength(MAX_VIRTUAL_PRESETS + 2)

        for (const preset of kept.slice(0, 2)) {
            await player.api.virtualPresets.remove({ id: preset.id })
            expect(await codeOf(player.api.virtualPresets.create({ name: "new", plan: emptyPlan() }))).toBe("VIRTUAL_PRESET_LIMIT")
        }
        expect(await codeOf(player.api.virtualPresets.update({ id: kept[2]!.id, name: "renamed", plan: planWith(1) }))).toBe("ok")
        await player.api.virtualPresets.remove({ id: kept[2]!.id })
        expect(await codeOf(player.api.virtualPresets.create({ name: "new", plan: emptyPlan() }))).toBe("ok")
    })

    test("two creates racing at the limit let only one through", async () => {
        const { player } = await playerWithAccount("ezra")
        for (let i = 0; i < MAX_VIRTUAL_PRESETS - 1; i++)
            await player.api.virtualPresets.create({ name: `plan ${i}`, plan: emptyPlan() })
        const results = await Promise.all(["a", "b", "c"].map(name => codeOf(player.api.virtualPresets.create({ name, plan: emptyPlan() }))))
        expect(results.filter(r => r === "ok")).toHaveLength(1)
        expect((await player.api.virtualPresets.list())).toHaveLength(MAX_VIRTUAL_PRESETS)
    })

    test("a name is unique per player whatever its case, on create and on rename", async () => {
        const { player } = await playerWithAccount("fay")
        const other = await playerWithAccount("fay-other")
        const first = await player.api.virtualPresets.create({ name: "Wall", plan: emptyPlan() })
        const second = await player.api.virtualPresets.create({ name: "Gate", plan: emptyPlan() })

        expect(await errorOf(player.api.virtualPresets.create({ name: "wALL", plan: emptyPlan() })))
            .toMatchObject({ code: "CONFLICT", data: { code: "VIRTUAL_PRESET_DUPLICATE" }, message: "You already have a preset with that name" })
        expect(await errorOf(player.api.virtualPresets.update({ id: second.id, name: "WALL", plan: emptyPlan() })))
            .toMatchObject({ code: "CONFLICT", data: { code: "VIRTUAL_PRESET_DUPLICATE" } })
        expect(await codeOf(player.api.virtualPresets.update({ id: first.id, name: "WALL", plan: planWith(5) }))).toBe("ok")
        expect(await codeOf(other.player.api.virtualPresets.create({ name: "Wall", plan: emptyPlan() }))).toBe("ok")
    })

    test("a plan that is not a plan, and a name that is not a name, are refused", async () => {
        const { player } = await playerWithAccount("gus")
        const good = emptyPlan()
        const bad: unknown[] = [
            { ...good, waves: [] },
            { ...good, waves: Array.from({ length: MAX_WAVES + 1 }, () => good.waves[0]) },
            { ...good, waves: [{ kind: "preset", preset: 31 }, ...good.waves.slice(1)] },
            { ...good, rw: [] },
            { kind: "virtual", presetId: crypto.randomUUID() },
        ]
        for (const plan of bad)
            expect(await codeOf(player.api.virtualPresets.create({ name: "x", plan: plan as ManualPlan })), JSON.stringify(plan).slice(0, 60)).toBe("BAD_REQUEST")
        expect(await codeOf(player.api.virtualPresets.create({ name: "   ", plan: good }))).toBe("BAD_REQUEST")
        expect(await codeOf(player.api.virtualPresets.create({ name: "x".repeat(61), plan: good }))).toBe("BAD_REQUEST")
        expect(await player.api.virtualPresets.list()).toEqual([])
    })

    test("a stored plan that no longer parses is never handed out", async () => {
        const { player } = await playerWithAccount("hal")
        await api.db.insert(virtualPresets).values({ ownerId: await ownerIdOf("hal"), name: "rotten", plan: { kind: "manual", waves: "nope" } })
        expect(await errorOf(player.api.virtualPresets.list())).not.toBeNull()
    })

    test("the routes need a verified player", async () => {
        const unverified = await api.signup()
        expect(await codeOf(unverified.api.virtualPresets.list())).toBe("EMAIL_VERIFY_REQUIRED")
        expect(await codeOf(api.client().api.virtualPresets.list())).toBe("SIGN_IN_REQUIRED")
    })
})

describe("a Waves option that names a virtual preset", () => {
    const savedWaves = async (player: Player, accountId: string) =>
        (await player.api.accounts.list()).find(a => a.id === accountId)!.plugins.attackWaves?.options.waves

    test("is saved on every account of the preset's player, including one being created", async () => {
        const { player, account } = await playerWithAccount("ivy")
        const second = await player.api.accounts.create(newAccount("ivy-second"))
        const preset = await player.api.virtualPresets.create({ name: "Mine", plan: planWith(2) })
        await player.api.accounts.update({ id: account.id, plugins: wavesFor(preset.id) })
        await player.api.accounts.update({ id: second.id, plugins: wavesFor(preset.id) })
        const third = await player.api.accounts.create({ ...newAccount("ivy-third"), plugins: wavesFor(preset.id) })
        for (const id of [account.id, second.id, third.id])
            expect(await savedWaves(player, id)).toEqual({ kind: "virtual", presetId: preset.id })
    })

    test("keeps the preset from being deleted while a module on any of the player's accounts names it, and says which account and module", async () => {
        const { player, account } = await playerWithAccount("nell")
        const second = await player.api.accounts.create(newAccount("nell-second"))
        const preset = await player.api.virtualPresets.create({ name: "Sent", plan: planWith(2) })
        await player.api.accounts.update({ id: second.id, plugins: wavesFor(preset.id) })
        const refused = await errorOf(player.api.virtualPresets.remove({ id: preset.id }))
        expect(refused).toMatchObject({ code: "CONFLICT", data: { code: "VIRTUAL_PRESET_IN_USE", params: { account: "nell-second", plugin: "attackWaves" } } })
        expect(refused!.message).toBe("nell-second still sends this preset with attackWaves. Pick another plan there first.")
        expect(await player.api.virtualPresets.list()).toHaveLength(1)

        await player.api.accounts.update({ id: second.id, plugins: { attackWaves: { enabled: true, options: { waves: planWith(1) } } } })
        await player.api.accounts.update({ id: account.id, plugins: { attackWaves: { enabled: false, options: { waves: { kind: "virtual", presetId: preset.id } } } } })
        expect(await codeOf(player.api.virtualPresets.remove({ id: preset.id })), "a module turned off still names it").toBe("VIRTUAL_PRESET_IN_USE")

        await player.api.accounts.update({ id: account.id, plugins: { attackWaves: { enabled: false, options: { waves: planWith(1) } } } })
        await player.api.virtualPresets.remove({ id: preset.id })
        expect(await player.api.virtualPresets.list()).toEqual([])
    })

    test("is refused for another player's preset and for a preset that does not exist", async () => {
        const mine = await playerWithAccount("joan")
        const theirs = await playerWithAccount("kit")
        const strangers = await theirs.player.api.virtualPresets.create({ name: "Theirs", plan: planWith(2) })

        for (const presetId of [strangers.id, crypto.randomUUID()])
            expect(await errorOf(mine.player.api.accounts.update({ id: mine.account.id, plugins: wavesFor(presetId) })), presetId)
                .toMatchObject({ code: "BAD_REQUEST", data: { code: "PLUGIN_OPTION_ARMY", params: { where: "attackWaves.waves" } } })
        expect(await errorOf(mine.player.api.accounts.create({ ...newAccount("joan-third"), plugins: wavesFor(strangers.id) })))
            .toMatchObject({ data: { code: "PLUGIN_OPTION_ARMY", params: { where: "attackWaves.waves" } } })
        expect(await savedWaves(mine.player, mine.account.id)).toBeUndefined()
    })

    test("a written plan is saved without any preset", async () => {
        const { player, account } = await playerWithAccount("lou")
        await player.api.accounts.update({ id: account.id, plugins: { attackWaves: { enabled: true, options: { waves: planWith(6) } } } })
        expect(await savedWaves(player, account.id)).toEqual(planWith(6))
    })
})

describe("what a player's data takes with it", () => {
    test("the export lists the player's presets", async () => {
        const { player } = await playerWithAccount("moe")
        const preset = await player.api.virtualPresets.create({ name: "Exported", plan: planWith(7) })
        const other = await playerWithAccount("nia")
        await other.player.api.virtualPresets.create({ name: "Not moe's", plan: emptyPlan() })
        const data = await player.api.account.exportData()
        expect(data.virtualPresets).toEqual([preset])
    })

    test("removing an account keeps the player's presets", async () => {
        const { player, account } = await playerWithAccount("ozzy")
        const preset = await player.api.virtualPresets.create({ name: "Stays", plan: emptyPlan() })
        await player.api.accounts.update({ id: account.id, plugins: wavesFor(preset.id) })
        await player.api.accounts.remove({ ids: [account.id] })
        expect(await player.api.virtualPresets.list()).toEqual([preset])
    })

    test("deleting a player deletes their presets", async () => {
        const { player } = await playerWithAccount("prue")
        const preset = await player.api.virtualPresets.create({ name: "Gone", plan: emptyPlan() })
        await player.api.account.deleteMe({ password: PASSWORD, confirmUsername: "prue" })
        expect(await api.db.select().from(virtualPresets).where(eq(virtualPresets.id, preset.id))).toEqual([])
    })
})
