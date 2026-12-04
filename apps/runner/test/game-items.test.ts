import { fileURLToPath } from "node:url"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { createDb, gameItems, type Db } from "@gge/db"
import { publishGameItems, readGameItems, latestVersionsOf, variantsOf, type Entry } from "../src/game-items.ts"

const dataDir = fileURLToPath(new URL("./fixtures/game-data", import.meta.url))

test("reads troops, support tools, banners and tools, and skips every other shape", async () => {
    const items = await readGameItems(dataDir)
    expect(items.map(i => [i.id, i.kind])).toEqual([
        [652, "troop"], [700, "troop"], [359, "supportTool"], [660, "banner"], [77, "banner"], [611, "tool"], [308, "troop"], [701, "troop"], [666, "tool"],
        [614, "tool"], [1298, "tool"], [1299, "tool"], [1300, "tool"], [644, "tool"], [179, "tool"], [106, "tool"], [563, "tool"], [141, "tool"], [560, "tool"],
        [40, "troop"], [662, "troop"], [403, "supportTool"], [709, "supportTool"], [696, "tool"], [697, "tool"], [450, "tool"], [694, "tool"], [695, "tool"], [535, "troop"], [75, "troop"], [472, "troop"],
    ])
})

test("finds a name whose key differs from the type only in case, as the dragon troops' do", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i]))
    expect(byId.get(535)).toMatchObject({ nameKey: "ScaleboundGuardian_name", name: "Scalebound Guardian", blocked: { make: null, buy: "notSold" } })
})

test("names an item from the first language key that exists, else by its type", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i]))
    expect(byId.get(660)).toMatchObject({ nameKey: "royalBanner_name", name: "Royal banner", level: 2, fameBonus: 15 })
    expect(byId.get(700)).toMatchObject({ nameKey: "speerman_name", name: "Spearman" })
    expect(byId.get(77)).toMatchObject({ nameKey: "flag_name", name: "Banner" })
    expect(byId.get(611)).toMatchObject({ nameKey: "Ram_name", name: "Battering ram" })
    expect(byId.get(359)).toMatchObject({ nameKey: "SceatSuppKillMeleeDef_name", name: "SceatSuppKillMeleeDef", level: 1, fameBonus: null })
})

test("items sharing a kind, name and level get a variant, and the rest get none", async () => {
    const variants = new Map((await readGameItems(dataDir)).map(i => [i.id, i.variant]))
    expect(variants.get(1299)).toEqual({ kind: "jade", tier: 2 })
    expect(variants.get(614), "the plain ladder beside the Jade ones").toBeNull()
    expect(variants.get(179)).toEqual({ kind: "battleground" })
    expect(variants.get(644), "the plain mat beside the battleground one").toBeNull()
    expect(variants.get(563)).toEqual({ kind: "bonus", bonus: "ragePointBonus", value: 2 })
    expect(variants.get(141)).toEqual({ kind: "bonus", bonus: "khanTabletBooster", value: 5 })
    expect(variants.get(662)).toEqual({ kind: "bonus", bonus: "meleeAttack", value: 109 })
    expect(variants.get(660), "no other item shares its name").toBeNull()
})

test("of the true versions sharing a name and level, only the highest is shown, and the earlier ones name it", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i]))
    expect([403, 709].map(id => byId.get(id)!.supersededBy)).toEqual([709, null])
    expect([696, 697].map(id => byId.get(id)!.supersededBy)).toEqual([697, null])
    expect([694, 450, 695].map(id => byId.get(id)!.supersededBy), "450 is the first of three, 695 the last").toEqual([695, 695, null])
    expect([403, 709, 696, 697, 694, 450, 695].map(id => byId.get(id)!.variant), "the version shown needs no label").toEqual(Array(7).fill(null))
})

test("no item is labelled a version", async () => {
    expect((await readGameItems(dataDir)).filter(i => (i.variant?.kind as string) === "version")).toEqual([])
})

const entry = (id: number, unit: Record<string, unknown> = {}, level: number | null = 3): Entry => ({
    unit: { wodID: id, type: "Ram", ...unit },
    item: { id, kind: "tool", nameKey: "Ram_name", name: "Ram", names: {}, level, fameBonus: null, blocked: { make: null, buy: null }, image: null, variant: null, supersededBy: null, attackTargets: null },
})

const versioned = (entries: Entry[]) => {
    const latest = latestVersionsOf(entries)
    return entries.map(e => ({ ...e, item: { ...e.item, supersededBy: latest.get(e.item.id) ?? null } }))
}

test("level 0 and no level are the same level when grouping", () => {
    expect([...variantsOf([entry(1, { ragePointBonus: "1" }, null), entry(2, { ragePointBonus: "2" }, 0), entry(3, { ragePointBonus: "3" }, 5)]).keys()]).toEqual([1, 2])
    expect(latestVersionsOf([entry(1, {}, null), entry(2, { downgradeWodID: 1 }, 0)])).toEqual(new Map([[1, 2]]))
})

test("Jade, battleground and bonus variants keep their labels while the versions beside them collapse", () => {
    const entries = [
        entry(1), entry(2, { downgradeWodID: 1 }), entry(3, { downgradeWodID: 2 }),
        entry(4, { comment1: "Jade", comment2: "tier 2", downgradeWodID: 3 }),
        entry(5, { comment1: "Battleground" }),
    ]
    expect(latestVersionsOf(entries), "the Jade tool is another item, not a fourth version").toEqual(new Map([[1, 3], [2, 3]]))
    expect(Object.fromEntries(variantsOf(versioned(entries))), "the earlier versions get no label").toEqual({ 4: { kind: "jade", tier: 2 }, 5: { kind: "battleground" } })
    const stats = [entry(6, { meleeAttack: "10" }), entry(7, { meleeAttack: "12" }), entry(8, { meleeAttack: "12", downgradeWodID: 7 })]
    expect(Object.fromEntries(variantsOf(versioned(stats))), "the stat variants keep their bonus, and 7 is a version of 8").toEqual({
        6: { kind: "bonus", bonus: "meleeAttack", value: 10 }, 8: { kind: "bonus", bonus: "meleeAttack", value: 12 },
    })
})

test("items not on one chain are not versions, and a fork or a loop hides nothing", () => {
    expect(latestVersionsOf([entry(1), entry(2)]), "same name and level, no chain").toEqual(new Map())
    expect(latestVersionsOf([entry(1), entry(2, { downgradeWodID: 1 }), entry(3, { downgradeWodID: 1 })]), "two upgrades of 1").toEqual(new Map())
    expect(latestVersionsOf([entry(1, { downgradeWodID: 2 }), entry(2, { downgradeWodID: 1 })])).toEqual(new Map())
    expect(latestVersionsOf([entry(1), entry(2, { downgradeWodID: 1 }, 4)]), "an upgrade at another level is that level's item").toEqual(new Map())
})

test("every item says why a plugin can't make it or buy it from the armourer", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i.blocked]))
    expect(byId.get(308)).toEqual({ make: null, buy: "notSold" })
    expect(byId.get(611), "the armourer sells rams for coins").toEqual({ make: null, buy: null })
    expect(byId.get(701)).toEqual({ make: "rubies", buy: "notSold" })
    expect(byId.get(652)).toEqual({ make: "rewardOnly", buy: "notSold" })
    expect(byId.get(660), "sold only for rubies").toEqual({ make: "rewardOnly", buy: "notSold" })
    expect(byId.get(75), "no barracks level lists it and nothing enables it").toEqual({ make: "otherBuilding", buy: "notSold" })
    expect(byId.get(472), "no building level and no recruitment time").toEqual({ make: "otherBuilding", buy: "notSold" })
    expect(byId.get(709)?.make, "nothing enables 709, but a Sceat skill enables 403, the version before it").toBeNull()
})

test("names an item in each app locale the game has a language file for, from the English key", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i]))
    expect(byId.get(611)!.names).toEqual({ en: "Battering ram", it: "Ariete", nb: "Rambukk" })
    expect(byId.get(660)!.names).toEqual({ en: "Royal banner", it: "Stendardo reale" })
    expect(byId.get(308)!.names, "no language has it").toEqual({})
})

test("an item gets its CDN image when the asset list has one", async () => {
    const byId = new Map((await readGameItems(dataDir)).map(i => [i.id, i]))
    expect(byId.get(652)!.image).toMatch(/^itemassets\/.*Keep_Unit_Peasant/)
    expect(byId.get(660)!.image).toBeNull()
})

let db: Db
beforeAll(() => { db = createDb(inject("databaseUrl")) })
afterAll(() => db.$pool.end())

test("publishing replaces the table's contents with the items given", async () => {
    const items = await readGameItems(dataDir)
    await publishGameItems(db, items)
    expect((await db.select().from(gameItems).where(eq(gameItems.id, 1299)))[0]!.variant, "stored as given").toEqual({ kind: "jade", tier: 2 })
    expect((await db.select().from(gameItems).where(eq(gameItems.id, 450)))[0]!.supersededBy).toBe(695)
    await publishGameItems(db, items.filter(i => i.kind === "banner"))
    expect((await db.select().from(gameItems)).map(i => i.id).sort((a, b) => a - b)).toEqual([77, 660])
})
