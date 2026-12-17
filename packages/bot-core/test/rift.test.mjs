import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"
import { RiftStatus } from "@gge/contracts"

const require = createRequire(import.meta.url)
const rift = require("../rift.js")
const tables = require("./fixtures/rift-items.json")

describe("reading the boss", () => {
    const down = rift.NO_BOSS
    const up = { active: true, id: 2, levelId: 22, stage: 3, health: 71.5 }

    test("a boss in the event's data comes up, with its level, stage and health", () => {
        expect(rift.readBoss(down, { BID: 2, BLID: 22, BS: 3, HP: 71.5 })).toEqual({ boss: up, up: true, down: false })
    })

    test("a push for a boss already up changes its health and says nothing came up", () => {
        const read = rift.readBoss(up, { BID: 2, BLID: 22, BS: 4, HP: 66 })
        expect(read).toEqual({ boss: { ...up, stage: 4, health: 66 }, up: false, down: false })
    })

    test("a push with neither a boss nor a level takes the boss down and keeps its id", () => {
        expect(rift.readBoss(up, {})).toEqual({ boss: { ...up, active: false }, up: false, down: true })
        expect(rift.readBoss(down, {})).toEqual({ boss: down, up: false, down: false })
    })

    test("a push for the next level of the same boss keeps the boss's id when it names only the level", () => {
        expect(rift.readBoss(up, { BLID: 23, HP: 100 }).boss).toMatchObject({ id: 2, levelId: 23, health: 100, stage: 3 })
    })

    test.each([[undefined], [null], ["boss"]])("a read of %j leaves the boss as it was", bse => {
        expect(rift.readBoss(up, bse)).toEqual({ boss: up, up: false, down: false })
    })

    test("a new boss after one went down comes up again", () => {
        const gone = rift.readBoss(up, {}).boss
        expect(rift.readBoss(gone, { BID: 3, BLID: 41, HP: 100 })).toMatchObject({ up: true, boss: { id: 3, levelId: 41 } })
    })
})

describe("a boss's reward ladder", () => {
    test("lists its levels lowest first, with what each level's rewards hold", () => {
        expect(rift.bossLevels(tables, 1)).toEqual([
            { levelId: 1, level: 1, minPoints: 5, riftCoins: 0, troops: 12_000, lootBox: true },
            { levelId: 2, level: 2, minPoints: 15, riftCoins: 0, troops: 60_000, lootBox: true },
            { levelId: 3, level: 3, minPoints: 60, riftCoins: 100, troops: 68_000, lootBox: true },
            { levelId: 4, level: 4, minPoints: 140, riftCoins: 630, troops: 100_000, lootBox: true },
            { levelId: 9, level: 9, minPoints: 850, riftCoins: 9000, troops: 0, lootBox: true },
        ])
    })

    test("holds only the asked boss's levels", () => {
        expect(rift.bossLevels(tables, 3).map(level => level.levelId)).toHaveLength(3)
        expect(rift.bossLevels(tables, 99)).toEqual([])
    })

    test("sums a level's rewards when it names several", () => {
        const two = { raidBossLevels: [{ raidBossLevelID: "5", raidBossID: "1", level: "1", minPointsForBossRewards: "5", rewardIDs: "1,2" }],
            rewards: [{ rewardID: "1", addRiftCoin: "10", units: "1+5#2+5" }, { rewardID: "2", addRiftCoin: "20", lootBox: "35+1" }] }
        expect(rift.bossLevels(two, 1)).toEqual([{ levelId: 5, level: 1, minPoints: 5, riftCoins: 30, troops: 10, lootBox: true }])
    })

    test("a level whose reward row is missing is listed with nothing in it", () => {
        const lone = { raidBossLevels: [{ raidBossLevelID: "5", raidBossID: "1", level: "1", minPointsForBossRewards: "5", rewardIDs: "404" }], rewards: [] }
        expect(rift.bossLevels(lone, 1)).toEqual([{ levelId: 5, level: 1, minPoints: 5, riftCoins: 0, troops: 0, lootBox: false }])
    })
})

describe("the points a level's rewards need", () => {
    const covered = over => rift.levelRewardsCovered({ points: 50, needed: 60, onTheWay: 0, lastGain: 5, ...over })

    test("are not covered below the line", () => {
        expect(covered()).toBe(false)
    })

    test("are covered at the line and above it", () => {
        expect(covered({ points: 60 })).toBe(true)
        expect(covered({ points: 61 })).toBe(true)
    })

    test("count the attacks on their way as worth the last landing's gain", () => {
        expect(covered({ onTheWay: 1 })).toBe(false)
        expect(covered({ onTheWay: 2 })).toBe(true)
    })

    test("are never covered while the level's needs are unknown", () => {
        expect(covered({ needed: NaN })).toBe(false)
        expect(covered({ needed: undefined, points: 1e9 })).toBe(false)
    })
})

describe("the tools a boss lets through", () => {
    const effects = rift.bossEffectsOf(tables.effects)
    const tool = wod => tables.units.find(unit => unit.wodID == wod)
    const usable = (unitInfo, boss) => rift.usableAgainstBoss(unitInfo, boss, effects)

    test("a tool with no boss effect works against every boss", () => {
        expect(usable({ effects: "1&10,2&5" }, 1)).toBe(true)
        expect(usable({}, 3)).toBe(true)
    })

    test.each([[579, 1], [964, 2], [789, 3]])("tool %i, made for boss %i, works only against it", (wod, own) => {
        for (const boss of [1, 2, 3])
            expect(usable(tool(wod), boss), `boss ${boss}`).toBe(boss == own)
    })

    test("a tool with effects for every boss works against all of them", () => {
        const all = { effects: `${tool(579).effects},${tool(964).effects},${tool(789).effects}` }
        expect([1, 2, 3].map(boss => usable(all, boss))).toEqual([true, true, true])
    })

    test("a tool with effects for two of the bosses works against those two", () => {
        const two = { effects: `${tool(579).effects},${tool(964).effects}` }
        expect([1, 2, 3].map(boss => usable(two, boss))).toEqual([true, true, false])
    })

    test("only the effects that name a boss are told apart from the rest", () => {
        expect([...effects.values()].every(boss => [1, 2, 3].includes(boss))).toBe(true)
        expect(effects.has("1")).toBe(false)
    })
})

describe("a wave plan against one boss", () => {
    const slot = (item, amount) => ({ item, amount })
    const custom = (leftTools, rightTools) => ({
        kind: "custom", left: { tools: leftTools, units: [slot(601, 40), null] },
        front: { tools: [slot(579, 1), null, null], units: [null, null, null, null, null, null] }, right: { tools: rightTools, units: [null, null] },
    })
    const preset = { kind: "preset", preset: 3 }
    const plan = { kind: "manual", waves: [custom([slot(579, 5), slot(964, 5)], [null, slot(964, 2)]), preset], ast: [964, null, 579], rw: [slot(601, 10), null, null, null, null, null, null, null] }
    const blockedFor = boss => wod => ({ 579: 1, 964: 2 })[wod] !== boss

    test("loses the tools another boss made, in every slot of every side and in the support slots", () => {
        const kept = rift.withoutBlockedTools(plan, blockedFor(1))
        expect(kept.waves[0].left.tools).toEqual([slot(579, 5), null])
        expect(kept.waves[0].right.tools).toEqual([null, null])
        expect(kept.waves[0].front.tools).toEqual([slot(579, 1), null, null])
        expect(kept.ast).toEqual([null, null, 579])
    })

    test("keeps the soldiers, the courtyard and the waves that name an in-game preset", () => {
        const kept = rift.withoutBlockedTools(plan, blockedFor(2))
        expect(kept.waves[0].left.units).toEqual(plan.waves[0].left.units)
        expect(kept.waves[1]).toBe(plan.waves[1])
        expect(kept.rw).toBe(plan.rw)
        expect(kept.waves[0].left.tools).toEqual([null, slot(964, 5)])
    })

    test("leaves the plan it was given as it was", () => {
        const before = structuredClone(plan)
        rift.withoutBlockedTools(plan, blockedFor(1))
        expect(plan).toEqual(before)
    })
})

describe("the wait for a clear landing", () => {
    const GAP = 4000
    const NOW = 1_000_000
    const delay = (arrivals, travel = 50_000) => rift.landingDelay(arrivals, NOW, travel, GAP)

    test("is none with no attack heading in", () => {
        expect(delay([])).toBe(0)
    })

    test("is none when every other landing is a gap or more away", () => {
        expect(delay([NOW + 50_000 - GAP, NOW + 50_000 + GAP])).toBe(0)
    })

    test("moves a landing that falls inside another's gap to just after it", () => {
        expect(delay([NOW + 50_000 + 1000])).toBe(1000 + GAP)
        expect(delay([NOW + 50_000 - 1000])).toBe(-1000 + GAP)
    })

    test("moves past a run of landings one gap apart minus a second", () => {
        const arrivals = [NOW + 50_000, NOW + 50_000 + 3000, NOW + 50_000 + 6000]
        expect(delay(arrivals)).toBe(6000 + GAP)
    })

    test("does not depend on the order the landings are listed in", () => {
        const arrivals = [NOW + 50_000 + 6000, NOW + 50_000, NOW + 50_000 + 3000]
        expect(delay(arrivals)).toBe(6000 + GAP)
    })

    test("a longer travel lands it past the same attack", () => {
        expect(delay([NOW + 50_000], 60_000)).toBe(0)
    })
})

describe("the status card", () => {
    const levels = rift.bossLevels(tables, 1)
    const boss = { active: true, id: 1, levelId: 3, stage: 2, health: 42.26 }

    test("names the boss, its level, health, the points and what the level needs, and is a status the dashboard reads", () => {
        const card = rift.riftStatus({ boss, levels, points: 20, onlyLevelRewards: true })
        expect(card).toMatchObject({ bossId: 1, active: true, level: 3, health: 42.3, points: 20, needed: 60, onlyLevelRewards: true })
        expect(card.levels).toHaveLength(5)
        expect(RiftStatus.safeParse(card).success).toBe(true)
    })

    test("is none until the game names a boss", () => {
        expect(rift.riftStatus({ boss: rift.NO_BOSS, levels: [], points: 0, onlyLevelRewards: false })).toBeNull()
    })

    test("keeps the boss's card, not active, after it went down", () => {
        expect(rift.riftStatus({ boss: { ...boss, active: false }, levels, points: 20, onlyLevelRewards: false })).toMatchObject({ bossId: 1, active: false })
    })

    test("leaves the level and need out for a level the tables lack", () => {
        expect(rift.riftStatus({ boss: { ...boss, levelId: 999 }, levels, points: 0, onlyLevelRewards: false })).toMatchObject({ level: null, needed: null })
    })
})
