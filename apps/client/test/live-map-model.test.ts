import { describe, expect, test } from "vitest"
import type { AccountCastle, AutoStationStatus, PluginSettings, PluginStates, ReadBackMovement, StationThreat } from "@gge/contracts"
import {
    MARCH_LAYERS, firstKingdom, kingdomMap, leadTime, mapKingdoms, marchAt, marchClock, marchStyle, moduleCards, castleLabels, panView, planSentence, threatPlans, whyOf, zoomView,
} from "../src/live-map-model.ts"
import type { MapCastle } from "../src/live-map-model.ts"

const AT = 1_800_000_000_000
const S = 1000

const march = (id: number, over: Partial<ReadBackMovement> = {}): ReadBackMovement => ({
    id, side: "own", kind: "attack", byGame: false, kingdom: 0, from: { type: 1, x: 100, y: 200, name: "Keep" }, to: { type: 2, x: 300, y: 400, name: null },
    sender: null, troops: null, totalSeconds: 600, arrivesAt: AT + 300 * S, stationedUntil: null, ...over,
})
const incoming = (id: number, to: AccountCastle, arrivesIn: number) =>
    march(id, { side: "incoming", from: { type: 1, x: 900, y: 900, name: "Raider's Hold" }, to: { type: to.type, x: to.x, y: to.y, name: to.name }, kingdom: to.kingdom, arrivesAt: AT + arrivesIn })

const KEEP: AccountCastle = { kingdom: 0, id: 1001, name: "Ada's Keep", x: 100, y: 200, type: 1 }
const OUTPOST: AccountCastle = { kingdom: 0, id: 2001, name: "Ada's Outpost", x: 150, y: 250, type: 4 }
const SANDS: AccountCastle = { kingdom: 1, id: 3001, name: "Sand Keep", x: 40, y: 60, type: 12 }

const threat = (over: Partial<StationThreat> = {}): StationThreat => ({
    kingdom: 0, castleId: KEEP.id, name: KEEP.name, x: KEEP.x, y: KEEP.y, phase: "threatened",
    attacks: 1, landsAt: AT + 600 * S, leavesAt: AT + 540 * S, recallAt: null, troopsLeftHome: false, ...over,
})

describe("a march on the map", () => {
    test.each([
        ["an attack out", march(1), "attack"],
        ["troops sent to stand in a castle", march(2, { kind: "station" }), "station"],
        ["an army coming home or called back", march(3, { kind: "return" }), "return"],
        ["troops moved between castles", march(4, { kind: "transfer" }), "transfer"],
        ["a market cart", march(5, { kind: "market" }), "transfer"],
        ["an attack on the account", march(6, { side: "incoming" }), "incoming"],
        ["friendly troops coming", march(7, { side: "support", kind: "station" }), "support"],
        ["another player's march", march(8, { side: "other" }), "other"],
        ["an attack the game sent", march(9, { side: "incoming", byGame: true }), "raid"],
        ["a march of the account's own of a kind the bot doesn't know", march(10, { kind: "other" }), "ownOther"],
        ["the account's spies", march(11, { kind: "spy" }), "spy"],
        ["spies coming at the account", march(12, { side: "other", kind: "spy" }), "spy"],
        ["an attack on an ally", march(13, { side: "allyAttacked" }), "allyAttacked"],
    ])("is drawn as %s", (_, shown, style) => expect(marchStyle(shown)).toBe(style))

    test("draws attacks on the account above every other march", () => {
        expect(MARCH_LAYERS.at(-1)).toBe("incoming")
    })

    test("moves along its line from where it left to where it goes, by the time it has left", () => {
        const shown = march(1)
        expect(marchAt(shown, AT - 300 * S)).toEqual({ x: 100, y: 200 })
        expect(marchAt(shown, AT)).toEqual({ x: 200, y: 300 })
        expect(marchAt(shown, AT + 150 * S)).toEqual({ x: 250, y: 350 })
        expect(marchAt(shown, AT + 900 * S)).toEqual({ x: 300, y: 400 })
    })

    test("stands at its target while its army stays there", () => {
        const stay = march(1, { kind: "station", arrivesAt: AT - 60 * S, stationedUntil: AT + 3600 * S })
        expect(marchAt(stay, AT)).toEqual({ x: 300, y: 400 })
    })

    test("counts down to its landing, then to when a stationed army leaves", () => {
        expect(marchClock(march(1), AT)).toEqual({ until: "landsIn", time: "5:00" })
        expect(marchClock(march(1), AT + 299_500)).toEqual({ until: "landsIn", time: "0:01" })
        const stay = march(2, { kind: "station", arrivesAt: AT - 60 * S, stationedUntil: AT + 3723 * S })
        expect(marchClock(stay, AT)).toEqual({ until: "leavesIn", time: "1:02:03" })
    })
})

describe("the kingdoms on the map", () => {
    test("are those with a castle or a march, in the game's order", () => {
        expect(mapKingdoms([SANDS, KEEP], [march(1, { kingdom: 10 })])).toEqual([0, 1, 10])
    })

    test("open on the kingdom of the attack that lands first, else the first kingdom", () => {
        expect(firstKingdom([0, 1], [incoming(1, KEEP, 900 * S), incoming(2, SANDS, 60 * S)])).toBe(1)
        expect(firstKingdom([0, 1], [march(1)])).toBe(0)
        expect(firstKingdom([], [])).toBeUndefined()
    })
})

describe("one kingdom's map", () => {
    const castles = [KEEP, OUTPOST, SANDS]
    const marches = [march(1), incoming(2, OUTPOST, 60 * S), march(3, { kingdom: 1 })]

    test("holds only that kingdom's castles and marches", () => {
        const map = kingdomMap(0, castles, marches)
        expect(map.castles.map(c => c.id)).toEqual([KEEP.id, OUTPOST.id])
        expect(map.marches.map(m => m.id)).toEqual([1, 2])
        expect(kingdomMap(1, castles, marches).castles.map(c => c.id)).toEqual([SANDS.id])
    })

    test("marks a castle an attack is aimed at", () => {
        expect(kingdomMap(0, castles, marches).castles.map(c => [c.id, c.attacked])).toEqual([[KEEP.id, false], [OUTPOST.id, true]])
    })

    test("draws attacks on the account last, so they sit on top", () => {
        expect(kingdomMap(0, castles, [incoming(2, OUTPOST, 60 * S), march(1)]).marches.map(m => m.style)).toEqual(["attack", "incoming"])
    })

    test("has each target once, whether a march or the bot's own search found it, and never a castle of the account", () => {
        const seen = [{ kingdom: 0, type: 2, x: 300, y: 400 }, { kingdom: 0, type: 27, x: 310, y: 405 }, { kingdom: 1, type: 2, x: 9, y: 9 }]
        expect(kingdomMap(0, castles, marches, seen).places.map(p => [p.type, p.x, p.y])).toEqual([[2, 300, 400], [27, 310, 405], [1, 900, 900]])
    })

    test("frames every castle and both ends of every march, with room around them, in the map's shape", () => {
        const { frame } = kingdomMap(0, castles, marches)
        for (const { x, y } of [KEEP, OUTPOST, { x: 300, y: 400 }, { x: 900, y: 900 }]) {
            expect(x).toBeGreaterThan(frame.x)
            expect(x).toBeLessThan(frame.x + frame.w)
            expect(y).toBeGreaterThan(frame.y)
            expect(y).toBeLessThan(frame.y + frame.h)
        }
        expect(frame.w / frame.h).toBeCloseTo(4 / 3)
    })

    test("opens on the castles and marches, and can be moved to every place the bot has seen", () => {
        const camp = { kingdom: 0, type: 27, x: KEEP.x + 55, y: KEEP.y - 50 }
        const { frame, bounds } = kingdomMap(0, [KEEP], [], [camp])
        expect(frame).toEqual(kingdomMap(0, [KEEP], []).frame)
        const moved = panView(frame, 1000, -1000, bounds)
        expect(moved.x).toBeLessThan(camp.x)
        expect(moved.x + moved.w).toBeGreaterThan(camp.x)
        expect(moved.y).toBeLessThan(camp.y)
        expect(moved.y + moved.h).toBeGreaterThan(camp.y)
        expect(bounds.w / bounds.h).toBeCloseTo(4 / 3)
        expect(panView(frame, 0, 0, bounds), "the opening view lies inside the bounds").toEqual(frame)
    })

    test("frames a lone castle with room to see around it", () => {
        const { frame } = kingdomMap(0, [KEEP], [])
        expect(frame.w).toBeGreaterThanOrEqual(80)
        expect(frame.x + frame.w / 2).toBeCloseTo(KEEP.x)
        expect(frame.y + frame.h / 2).toBeCloseTo(KEEP.y)
    })
})

describe("zoom and pan", () => {
    const frame = { x: 0, y: 0, w: 400, h: 300 }

    test("zooming in keeps the point under the pointer in place", () => {
        const view = zoomView(frame, 2, { x: 100, y: 75 }, frame)
        expect(view).toEqual({ x: 50, y: 37.5, w: 200, h: 150 })
    })

    test("never zooms out past the whole kingdom, nor in past a sixteenth of it", () => {
        expect(zoomView(frame, 0.5, { x: 200, y: 150 }, frame)).toEqual(frame)
        expect(zoomView(frame, 1000, { x: 200, y: 150 }, frame).w).toBe(25)
    })

    test("pans within the kingdom and stops at its edge", () => {
        const view = { x: 100, y: 100, w: 200, h: 150 }
        expect(panView(view, 50, -20, frame)).toEqual({ x: 150, y: 80, w: 200, h: 150 })
        expect(panView(view, 500, 500, frame)).toEqual({ x: 200, y: 150, w: 200, h: 150 })
        expect(panView(view, -500, -500, frame)).toEqual({ x: 0, y: 0, w: 200, h: 150 })
    })
})

describe("what Auto Station plans for each threatened castle", () => {
    const status = (threats: StationThreat[], dryRun = false): AutoStationStatus => ({ dryRun, threats })

    test("pairs each threatened castle with the attacks on it, soonest first", () => {
        const plans = threatPlans([incoming(2, KEEP, 700 * S), incoming(1, KEEP, 600 * S)], status([threat()]), "on", [KEEP], AT)
        expect(plans).toHaveLength(1)
        expect(plans[0]!.castle).toEqual({ kingdom: 0, name: KEEP.name, x: KEEP.x, y: KEEP.y })
        expect(plans[0]!.attacks.map(a => a.id)).toEqual([1, 2])
        expect(plans[0]!.plan).toEqual({ kind: "station", threat: threat() })
    })

    test("lists the castle that is attacked first at the top", () => {
        const later = threat({ castleId: OUTPOST.id, name: OUTPOST.name, x: OUTPOST.x, y: OUTPOST.y, landsAt: AT + 900 * S })
        const plans = threatPlans([incoming(1, KEEP, 600 * S), incoming(2, OUTPOST, 900 * S)], status([later, threat()]), "on", [KEEP, OUTPOST], AT)
        expect(plans.map(p => p.castle.name)).toEqual([KEEP.name, OUTPOST.name])
    })

    test("keeps a castle whose troops are away after the attacks landed", () => {
        const away = threat({ phase: "stationed", attacks: 0, landsAt: null, recallAt: AT + 60 * S })
        expect(threatPlans([], status([away]), "on", [KEEP], AT).map(p => [p.castle.name, p.attacks.length])).toEqual([[KEEP.name, 0]])
    })

    test("says Auto Station is off for an attack while it is switched off", () => {
        const plans = threatPlans([incoming(1, OUTPOST, 60 * S)], null, "off", [KEEP, OUTPOST], AT)
        expect(plans.map(p => [p.castle.name, p.plan.kind])).toEqual([[OUTPOST.name, "off"]])
    })

    test("says it has no plan for an attacked castle it doesn't list", () => {
        const plans = threatPlans([incoming(1, OUTPOST, 60 * S)], status([]), "on", [KEEP, OUTPOST], AT)
        expect(plans.map(p => [p.castle.name, p.plan.kind])).toEqual([[OUTPOST.name, "noPlan"]])
    })

    test("shows no plan from a stopped bot's last run, and says Auto Station isn't running", () => {
        const plans = threatPlans([incoming(1, KEEP, 600 * S)], status([threat()]), "stopped", [KEEP], AT)
        expect(plans.map(p => [p.castle.name, p.plan.kind])).toEqual([[KEEP.name, "stopped"]])
        expect(threatPlans([], status([threat({ phase: "stationed", attacks: 0 })]), "stopped", [KEEP], AT)).toEqual([])
    })

    test("leaves out an attack that has landed", () => {
        expect(threatPlans([incoming(1, OUTPOST, -1 * S)], status([]), "on", [OUTPOST], AT)).toEqual([])
    })

    test.each([
        ["troops due to leave", threat(), { key: "statusStationThreat", params: { castle: KEEP.name, at: new Date(AT + 540 * S).toISOString() } }],
        ["troops leaving", threat({ phase: "evacuating" }), { key: "statusStationEvacuating", params: { castle: KEEP.name } }],
        ["troops away until the attacks land", threat({ phase: "stationed" }), { key: "statusStationed", params: { castle: KEEP.name } }],
        ["troops away and called home", threat({ phase: "stationed", recallAt: AT + 60 * S }),
            { key: "statusStationRecalling", params: { castle: KEEP.name, at: new Date(AT + 60 * S).toISOString() } }],
        ["troops from an earlier run", threat({ phase: "restored" }), { key: "statusStationed", params: { castle: KEEP.name } }],
        ["open gates", threat({ phase: "gated" }), { key: "statusStationGated", params: { castle: KEEP.name } }],
        ["nothing protecting the troops", threat({ phase: "unprotected" }), { key: "statusStationUnprotected", params: { castle: KEEP.name } }],
        ["no troops to move", threat({ phase: "empty" }), { key: "statusStationEmpty", params: { castle: KEEP.name } }],
    ])("says in the status line's words what it does with %s", (_, shown, said) => expect(planSentence(shown)).toEqual(said))

    test.each([
        ["troops due to leave", threat(), "threatened"],
        ["troops leaving", threat({ phase: "evacuating" }), "evacuating"],
        ["troops away while attacks are on their way", threat({ phase: "stationed" }), "stationedWaiting"],
        ["troops away after the attacks", threat({ phase: "stationed", attacks: 0, recallAt: AT + 60 * S }), "stationedRecall"],
        ["troops called home", threat({ phase: "recalling" }), "recalling"],
        ["open gates", threat({ phase: "gated" }), "gated"],
        ["nothing protecting the troops", threat({ phase: "unprotected" }), "unprotected"],
        ["no troops to move", threat({ phase: "empty" }), "empty"],
    ])("says why for %s", (_, shown, why) => expect(whyOf(shown)).toBe(why))

    test.each([
        [60 * S, { value: 60, unit: "second" }],
        [119 * S, { value: 119, unit: "second" }],
        [10 * 60 * S, { value: 10, unit: "minute" }],
        [3 * 3600 * S, { value: 3, unit: "hour" }],
    ])("says a lead of %d ms in one unit", (ms, said) => expect(leadTime(ms)).toEqual(said))
})

describe("what each module is doing now", () => {
    const states: PluginStates = {
        autoStation: { state: "running", reasonKey: "statusStationWatching", params: { count: 3 } },
        attackBarronsGreatEmpire: { state: "waiting", reasonKey: null, params: {} },
        attackBarronsFirePeaks: { state: "running", reasonKey: null, params: {} },
        feast: { state: "running", reasonKey: null, params: {} },
        commander: { state: "running", reasonKey: null, params: {} },
    }
    const on = (keys: string[]): PluginSettings => Object.fromEntries(keys.map(key => [key, { enabled: true, options: {} }]))

    test("is a card for each module with a plugin that is on and reporting, in the sidebar's order", () => {
        const cards = moduleCards(states, on(["autoStation", "attackBarronsGreatEmpire", "attackBarronsFirePeaks", "feast", "commander"]))
        expect(cards.map(card => [card.module.id, card.plugins.map(p => p.key)])).toEqual([
            ["towers", ["attackBarronsGreatEmpire", "attackBarronsFirePeaks"]],
            ["feast-equipment", ["feast"]],
            ["alert-autostation", ["autoStation"]],
        ])
    })

    test("leaves out a plugin the player has switched off since it last reported", () => {
        expect(moduleCards(states, on(["autoStation"])).map(card => card.module.id)).toEqual(["alert-autostation"])
    })
})

describe("where each castle's name goes", () => {
    const at = (id: number, x: number, y: number, over: Partial<MapCastle> = {}): MapCastle => ({ ...KEEP, id, name: `Castle ${id}`, x, y, attacked: false, ...over })
    const boxes = (castles: MapCastle[], upp: number) => {
        const placed = castleLabels(castles, upp, 8)
        return castles.flatMap(c => {
            const dy = placed.get(c.id)
            if (dy === undefined) return []
            const w = c.name.length * 7
            return [{ id: c.id, left: c.x / upp - w / 2, right: c.x / upp + w / 2, top: c.y / upp + dy - 11, bottom: c.y / upp + dy + 3 }]
        })
    }
    const overlap = (a: ReturnType<typeof boxes>[number], b: ReturnType<typeof boxes>[number]) =>
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

    test("keeps every name when the castles are far apart", () => {
        const placed = castleLabels([at(1, 0, 0), at(2, 1000, 1000)], 1, 8)
        expect([...placed.values()]).toEqual([20, 20])
    })

    test("moves a name out of the way of a close castle's, and never draws two over each other", () => {
        const castles = [at(1, 100, 100), at(2, 105, 100), at(3, 110, 100)]
        const shown = boxes(castles, 1)
        expect(shown.length).toBeGreaterThanOrEqual(2)
        for (const a of shown) for (const b of shown) if (a.id < b.id) expect(overlap(a, b)).toBe(false)
    })

    test("hides the lower-priority name, keeping the attacked castle's", () => {
        const castles = [at(1, 100, 100), at(2, 100, 100), at(3, 100, 100), at(4, 100, 100, { attacked: true })]
        const placed = castleLabels(castles, 1, 8)
        expect(placed.has(4)).toBe(true)
        expect(placed.size).toBeLessThan(castles.length)
    })

    test("shows more names as the map zooms in and the castles move apart on screen", () => {
        const castles = [at(1, 100, 100), at(2, 105, 100), at(3, 110, 100), at(4, 115, 100)]
        const hidden = (upp: number) => castles.length - castleLabels(castles, upp, 8).size
        expect(hidden(1)).toBeGreaterThan(0)
        expect(hidden(0.05)).toBe(0)
    })
})
