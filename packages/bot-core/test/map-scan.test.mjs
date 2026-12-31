import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

const CAMP = 27
const BOX = 13
const instantLimiter = { RateLimiter: class { removeTokens = async () => 1 } }

/**
 * The real getAreaInfo and map scan against a game that answers every `gaa`
 * with the map objects inside the asked rectangle, which may be none.
 */
function game(objects, { mapGrid = false } = {}) {
    const bot = fakeBot()
    bot.botConfig.ggeConfig = { humanize: { map_grid: mapGrid } }
    const requests = []
    const sentAt = []
    bot.sendXT = async (cmd, params) => {
        const req = JSON.parse(params)
        if (cmd != "gaa")
            return
        requests.push(req)
        sentAt.push(Date.now())
        const AI = objects.filter(([, x, y]) => x >= req.AX1 && x <= req.AX2 && y >= req.AY1 && y <= req.AY2)
        setImmediate(() => bot.xtHandler.emit("gaa", { KID: req.KID, AI }, 0))
    }
    const { getAreaInfo } = loadModule("protocols.js", { bot, extra: { limiter: instantLimiter } }).mod.ClientCommands
    const scan = loadModule("mapScan.js", { bot }).mod
    return { bot, getAreaInfo, requests, sentAt, ...scan }
}

const castle = { x: 600, y: 600 }
const isCamp = ai => ai.type == CAMP
const at = areas => areas.map(a => [a.x, a.y])
/** One camp on every 7th tile in both directions: 34,000 across the map, far more than any scan needs. */
const dense = () => {
    const camps = []
    for (let x = 3; x <= 1286; x += 7)
        for (let y = 3; y <= 1286; y += 7)
            camps.push([CAMP, x, y])
    return camps
}
const near = [[CAMP, 601, 602], [CAMP, 590, 610], [CAMP, 630, 575], [CAMP, 566, 566]]
/** Inside the 101×101 rectangle (550 to 650) but outside the 7×7 boxes (559 to 649). */
const beyondTheGrid = [CAMP, 555, 600]
const other = [1, 600, 601]

describe("with map_grid off", () => {
    test("a scan around the castle is one request for the 101×101 tiles around it", async () => {
        const { getAreaInfo, requests, areasAround } = game([...near, beyondTheGrid, other])
        const found = await areasAround(getAreaInfo, 0, castle, isCamp)

        expect(requests).toEqual([{ KID: 0, AX1: 550, AY1: 550, AX2: 650, AY2: 650 }])
        expect(at(found)).toEqual(at([...near, beyondTheGrid].map(([, x, y]) => ({ x, y }))))
    })

    test("a whole-map scan from off the map centre is 196 requests, 14 blocks each way", async () => {
        const { getAreaInfo, requests, wholeMapRects } = game(dense())
        for (const rect of wholeMapRects(castle.x, castle.y))
            await getAreaInfo(0, rect.x, rect.y, rect.w, rect.h)

        expect(requests).toHaveLength(196)
        expect(requests[0]).toEqual({ KID: 0, AX1: 550, AY1: 550, AX2: 650, AY2: 650 })
    })

    test.each([
        ["the centre", 643, 643],
        ["off centre", 600, 600],
        ["the top-left corner", 0, 0],
        ["the bottom-right corner", 1286, 1286],
        ["near the bottom-left corner", 100, 1200],
        ["the top-right corner", 1286, 0],
        ["the left edge", 0, 643],
    ])("the whole-map walk from %s reads every tile of the map", (_, cx, cy) => {
        const { wholeMapRects } = game([])
        const size = 1287
        const rects = [...wholeMapRects(cx, cy)]
        const read = new Uint8Array(size * size)
        for (const { x, y, w, h } of rects) {
            expect(0 <= x && x < w && w < size && 0 <= y && y < h && h < size, `${x},${y} to ${w},${h} lies on the map`).toBe(true)
            for (let row = y; row <= h; row++)
                read.fill(1, row * size + x, row * size + w + 1)
        }
        const unread = read.indexOf(0)

        expect(unread, `tile ${unread % size},${Math.floor(unread / size)} is never read`).toBe(-1)
        const onMap = v => Math.min(1286, Math.max(0, v))
        expect(rects[0]).toEqual({ x: onMap(cx - 50), y: onMap(cy - 50), w: onMap(cx + 50), h: onMap(cy + 50) })
    })
})

describe("with map_grid on", () => {
    test("a scan asks for at most 49 boxes of 13×13 tiles on the grid, nearest first", async () => {
        const { getAreaInfo, requests, scanGrid } = game([...near, beyondTheGrid, other], { mapGrid: true })
        await scanGrid(getAreaInfo, 0, castle, isCamp)

        expect(requests).toHaveLength(49)
        for (const req of requests) {
            expect([req.AX1 % 13, req.AY1 % 13]).toEqual([0, 0])
            expect([req.AX2 - req.AX1, req.AY2 - req.AY1]).toEqual([12, 12])
        }
        expect(requests[0]).toEqual({ KID: 0, AX1: 598, AY1: 598, AX2: 610, AY2: 610 })
        expect(Math.min(...requests.map(r => r.AX1))).toBe(598 - 3 * 13)
        expect(Math.max(...requests.map(r => r.AX2))).toBe(610 + 3 * 13)
        expect(new Set(requests.map(r => `${r.AX1}_${r.AY1}`)).size).toBe(49)
    })

    test("the scan finds every target inside its radius and none outside, though most boxes are empty", async () => {
        const { getAreaInfo, scanGrid } = game([...near, beyondTheGrid, other], { mapGrid: true })
        const found = await scanGrid(getAreaInfo, 0, castle, isCamp)

        expect(at(found).toSorted()).toEqual(near.map(([, x, y]) => [x, y]).toSorted())
    })

    test("the scan stops only at the end of a ring of boxes, once it has 30 targets", async () => {
        const { getAreaInfo, requests, scanGrid, SCAN_TARGETS } = game(dense(), { mapGrid: true })
        const found = await scanGrid(getAreaInfo, 0, castle, isCamp)

        expect(SCAN_TARGETS).toBe(30)
        expect(found.length).toBeGreaterThanOrEqual(30)
        expect([9, 25, 49]).toContain(requests.length)
    })

    test("a ring that holds boxes off the map still ends the scan once, by its index in the spiral", async () => {
        const { getAreaInfo, requests, scanGrid } = game(dense(), { mapGrid: true })
        await scanGrid(getAreaInfo, 0, { x: 5, y: 5 }, isCamp, { stopAfter: 5 })

        // The corner box holds 4 camps, so the scan goes on into the ring around it, whose 8 boxes include 5 off the map.
        expect(requests).toHaveLength(4)
    })

    test("with a radius it covers every box, however many targets it has", async () => {
        const { getAreaInfo, requests, areasAround } = game(dense(), { mapGrid: true })
        const found = await areasAround(getAreaInfo, 0, castle, isCamp, { radius: 39 })

        expect(requests).toHaveLength(49)
        expect(found.every(area => Math.abs(area.x - 600) <= 39 && Math.abs(area.y - 600) <= 39)).toBe(true)
        expect(found.length).toBeGreaterThan(30)
    })

    test("in a dense map the targets north and west of the castle are found as well as south and east", async () => {
        const { getAreaInfo, scanGrid } = game(dense(), { mapGrid: true })
        const found = await scanGrid(getAreaInfo, 0, castle, isCamp)

        expect(found.some(area => area.y < castle.y - BOX)).toBe(true)
        expect(found.some(area => area.x < castle.x - BOX)).toBe(true)
        expect(found.some(area => area.y > castle.y + BOX)).toBe(true)
        expect(found.some(area => area.x > castle.x + BOX)).toBe(true)
    })

    test("a second scan of the same boxes within a minute is answered from the cache", async () => {
        const { getAreaInfo, requests, scanGrid } = game(near, { mapGrid: true })
        const first = await scanGrid(getAreaInfo, 0, castle, isCamp)
        const second = await scanGrid(getAreaInfo, 0, castle, isCamp)

        expect(requests).toHaveLength(49)
        expect(at(second)).toEqual(at(first))
    })

    test("two scans at once share every box instead of asking twice", async () => {
        const { getAreaInfo, requests, scanGrid } = game(near, { mapGrid: true })
        const [a, b] = await Promise.all([scanGrid(getAreaInfo, 0, castle, isCamp), scanGrid(getAreaInfo, 0, castle, ai => ai.type == 1)])

        expect(requests).toHaveLength(49)
        expect(a).toHaveLength(near.length)
        expect(b).toHaveLength(0)
    })

    test("boxes off the map are skipped and boxes on its edge are cut to it", async () => {
        const { getAreaInfo, requests, scanGrid } = game([], { mapGrid: true })
        await scanGrid(getAreaInfo, 0, { x: 1286, y: 0 }, isCamp)

        expect(requests).toHaveLength(16)
        expect(Math.max(...requests.map(r => r.AX2))).toBe(1286)
        expect(Math.min(...requests.map(r => r.AY1))).toBe(0)
    })

    test("areasAround returns what the grid found", async () => {
        const { getAreaInfo, requests, areasAround } = game([...near, beyondTheGrid], { mapGrid: true })
        const found = await areasAround(getAreaInfo, 0, castle, isCamp)

        expect(requests).toHaveLength(49)
        expect(found).toHaveLength(near.length)
    })

    test("when the grid finds nothing, areasAround falls back to the one wide request", async () => {
        const { getAreaInfo, requests, areasAround } = game([beyondTheGrid], { mapGrid: true })
        const found = await areasAround(getAreaInfo, 0, castle, isCamp)

        expect(requests).toHaveLength(50)
        expect(requests.at(-1)).toEqual({ KID: 0, AX1: 550, AY1: 550, AX2: 650, AY2: 650 })
        expect(at(found)).toEqual([[555, 600]])
    })
})

describe("whole-kingdom scans", () => {
    afterEach(() => vi.useRealTimers())

    const corners = [[CAMP, 0, 0], [CAMP, 1286, 0], [CAMP, 0, 1286], [CAMP, 1286, 1286], [CAMP, 644, 645]]
    // getAreaInfo waits past an empty reply unless told to accept one, so every block holds something.
    const filler = []
    for (let x = 10; x <= 1286; x += 50)
        for (let y = 10; y <= 1286; y += 50)
            filler.push([1, x, y])
    // From the middle of the map the walk's 13×13 blocks reach every edge.
    const middle = { x: 643, y: 643 }
    const shortestGap = sentAt => Math.min(...sentAt.slice(1).map((t, i) => t - sentAt[i]))

    test("three at once, like the three fortress plugins, read no faster than one block per 1.5 s and each finds every target", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
        const { getAreaInfo, requests, sentAt, areasAround } = game([...corners, ...filler])
        let done = false
        const scans = Promise.all([1, 2, 3].map(kingdomID => areasAround(getAreaInfo, kingdomID, middle, isCamp, { radius: 1300 })))
            .finally(() => { done = true })
        while (!done) {
            await new Promise(resolve => setImmediate(resolve))
            await vi.advanceTimersToNextTimerAsync()
        }
        const found = await scans

        expect(requests).toHaveLength(3 * 169)
        expect(shortestGap(sentAt), "the shortest gap between two map reads").toBeGreaterThanOrEqual(1500)
        for (const areas of found)
            expect(at(areas).toSorted()).toEqual(corners.map(([, x, y]) => [x, y]).toSorted())
    }, 20_000)

    test("a whole-map walk tells onFound of each block's targets as it reads it, nearest block first", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
        const { getAreaInfo, requests, areasAround } = game([...corners, ...filler])
        const heard = []
        let done = false
        const scan = areasAround(getAreaInfo, 1, middle, isCamp, { radius: 1300, onFound: found => heard.push({ requests: requests.length, at: at(found) }) })
            .finally(() => { done = true })
        while (!done) {
            await new Promise(resolve => setImmediate(resolve))
            await vi.advanceTimersToNextTimerAsync()
        }
        const found = await scan
        expect(heard[0]).toEqual({ requests: 1, at: [[644, 645]] })
        expect(heard.flatMap(block => block.at).toSorted()).toEqual(at(found).toSorted())
    }, 20_000)

    /**
     * Fortresses in rings 0 and 1 of a walk from the middle, as on India 1, where all 83 lay within 148 tiles of it.
     * (600, 700) is on the edge two blocks share.
     */
    const cluster = [[CAMP, 643, 643], [CAMP, 565, 565], [CAMP, 730, 720], [CAMP, 700, 560], [CAMP, 600, 700]]
    async function walk(scan) {
        let done = false
        const found = scan.finally(() => { done = true })
        while (!done) {
            await new Promise(resolve => setImmediate(resolve))
            await vi.advanceTimersToNextTimerAsync()
        }
        return found
    }

    test("with stopAtEmptyRing a walk from the middle stops after the first ring with nothing past the fortresses", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
        const { getAreaInfo, requests, areasAround } = game([...cluster, ...filler])
        const found = await walk(areasAround(getAreaInfo, 1, middle, isCamp, { radius: 1300, stopAtEmptyRing: true }))
        expect(at(found).toSorted()).toEqual(at(cluster.map(([type, x, y]) => ({ type, x, y }))).toSorted())
        expect(requests, "rings 0 to 2: 1 + 8 + 16 blocks").toHaveLength(25)
    }, 20_000)

    test("with stopAtEmptyRing a walk from a corner crosses the empty rings before the first fortress and finds them all", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
        const { getAreaInfo, requests, areasAround } = game([...cluster, ...filler])
        const found = await walk(areasAround(getAreaInfo, 1, { x: 50, y: 50 }, isCamp, { radius: 1300, stopAtEmptyRing: true }))
        expect(at(found).toSorted()).toEqual(at(cluster.map(([type, x, y]) => ({ type, x, y }))).toSorted())
        expect(requests, "rings 0 to 8 of the corner's 169").toHaveLength(81)
    }, 20_000)

    test("the Storm forts walk and a fortress scan at once read no faster than one block per 1.5 s between them", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
        const STORM_ISLANDS = 4
        const { bot, getAreaInfo, requests, sentAt, ...scan } = game([...corners, ...filler])
        const stormCastle = Object.assign(new EventEmitter(), {
            kingdomID: STORM_ISLANDS, areaInfo: { type: 12, ...castle }, aqua: 0, getProductionData: { maxAmountAqua: 1_000_000 },
        })
        const never = () => new Promise(() => {})
        loadModule("plugins/attack/attackStormForts.js", {
            bot,
            extra: {
                // The plugins of one bot share one map scan module, and with it the queue its reads wait in.
                "mapScan.js": scan,
                "protocols.js": {
                    KingdomID: { stormIslands: STORM_ISLANDS }, AreaType: { stormTower: 25, externalKingdom: 12 },
                    castles: [stormCastle], movements: [], movementEvents: new EventEmitter(), shopTurn: task => task(),
                    ClientCommands: { getAreaInfo },
                },
                "./attack.js": { waitToAttack: never, getAttackInfo() {} },
                "commander.js": { waitForCommanderAvailable: never, freeCommander() {}, commanderRefused() {} },
            },
        })
        // No Storm fort is on the map, so the plugin walks all of it.
        const stormBlocks = [...scan.wholeMapRects(castle.x, castle.y)].length
        const stormReads = () => requests.filter(req => req.KID == STORM_ISLANDS).length
        let fortressDone = false
        const fortresses = scan.areasAround(getAreaInfo, 1, middle, isCamp, { radius: 1300 }).finally(() => { fortressDone = true })
        bot.events.emit("load")
        while (!fortressDone || stormReads() < stormBlocks) {
            await new Promise(resolve => setImmediate(resolve))
            await vi.advanceTimersToNextTimerAsync()
        }

        expect(stormReads()).toBe(stormBlocks)
        expect(at(await fortresses).toSorted()).toEqual(corners.map(([, x, y]) => [x, y]).toSorted())
        expect(shortestGap(sentAt), "the shortest gap between two map reads").toBeGreaterThanOrEqual(1500)
    }, 20_000)
})

describe("the attack plugins", () => {
    afterEach(() => vi.useRealTimers())

    const FORTRESS = 11, BARRON = 2
    const never = () => new Promise(() => {})

    /** A plugin with every commander free and nothing ready to hit, so only its scan talks to the game. */
    function loadPlugin(file, objects, mapGrid) {
        // The plugins' idle wait must not fire, or it would loop for the rest of the test run.
        vi.useFakeTimers({ toFake: ["setTimeout"] })
        const bot = fakeBot()
        bot.botConfig.ggeConfig = { humanize: { map_grid: mapGrid } }
        const requests = []
        const protocols = {
            KingdomID: {}, AreaType: { fortress: FORTRESS, barron: BARRON, externalKingdom: 12, mainCastle: 1 },
            castles: [{ kingdomID: 1, areaInfo: { type: 12, ...castle } }], movements: [], movementEvents: new EventEmitter(), resources: {},
            ClientCommands: {
                preSpyInfo: async () => {},
                getAreaInfo: async (kingdomID, x1, y1, x2, y2) => {
                    requests.push([x1, y1, x2, y2])
                    const now = Date.now()
                    return {
                        areaInfo: objects.filter(([, x, y]) => x >= x1 && x <= x2 && y >= y1 && y <= y2)
                            .map(([type, x, y]) => ({ type, x, y, extraData: [0, 0, 600], timeSinceRequest: now })),
                    }
                },
            },
        }
        const { mod } = loadModule(file, {
            bot,
            extra: {
                "protocols": protocols,
                "./attack": { waitToAttack: job => job(), refuseLockedCastle() {}, getAttackInfo() {}, accountLimits: () => ({ used: 0, limit: 4000, resting: false }) },
                "./attack.js": { waitToAttack: job => job(), refuseLockedCastle() {}, getAttackInfo() {}, accountLimits: () => ({ used: 0, limit: 4000, resting: false }) },
                "../commander": { waitForCommanderAvailable: async () => ({ lordID: 1, getEffects: () => ({}) }), freeCommander() {}, commanderRefused() {} },
                "../skips.js": { spendSkip() {}, haveEnoughSkips: () => false },
                // The whole-map walk's gaps between reads would hold it past settle().
                "/pacing.js": { ...require("../pacing.js"), sleep: async () => {} },
            },
        })
        return { run: mod, requests }
    }
    const settle = () => new Promise(resolve => setImmediate(resolve)).then(() => new Promise(resolve => setImmediate(resolve)))
    const wide = ([x1, , x2]) => x2 - x1 == 100
    const fortresses = [[FORTRESS, 620, 590], [FORTRESS, 900, 100]]
    /** With none near the castle the walk crosses its empty rings: it stops at an empty ring only after it found one. */
    const farOnly = [[FORTRESS, 900, 100]]

    test("by default the fortress scan walks the kingdom in 101-tile blocks, map_grid on or off, across empty rings to a fortress 500 tiles away", async () => {
        for (const mapGrid of [false, true]) {
            const { run, requests } = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", farOnly, mapGrid)
            run(1, 60, {}, "/plugins/attackFortressesBurningSands.js")
            await settle()

            expect(requests.length, String(mapGrid)).toBeGreaterThan(100)
            expect(requests.length, String(mapGrid)).toBeLessThanOrEqual(196)
            expect(requests.every(([x1, y1, x2, y2]) => x2 - x1 <= 100 && y2 - y1 <= 100), String(mapGrid)).toBe(true)
            expect(requests.some(([x1, y1, x2, y2]) => x1 <= 900 && 900 <= x2 && y1 <= 100 && 100 <= y2), String(mapGrid)).toBe(true)
            expect(requests[0], "the walk starts at the castle").toEqual([550, 550, 650, 650])
        }
    })

    test("the fortress scan stops after the first ring of blocks with no fortress past the ones it found", async () => {
        const { run, requests } = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", fortresses, false)
        run(1, 60, {}, "/plugins/attackFortressesBurningSands.js")
        await settle()

        expect(requests, "the castle's block and the empty ring around it").toHaveLength(9)
    })

    test("a Search radius above 100 reads only the blocks that reach within it", async () => {
        // Nothing within 400 tiles, so no empty ring ends the walk before the radius does.
        const { run, requests } = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", farOnly, true)
        run(1, 60, { searchRadius: 400 }, "/plugins/attackFortressesBurningSands.js")
        await settle()

        expect(requests.some(([x1, y1]) => x1 <= 300 || y1 <= 300), "it reads past 100 tiles").toBe(true)
        expect(requests.every(([x1, y1, x2, y2]) => x2 >= 200 && x1 <= 1000 && y2 >= 200 && y1 <= 1000)).toBe(true)
        expect(requests.some(([x1, y1, x2, y2]) => x1 <= 900 && 900 <= x2 && y1 <= 100 && 100 <= y2), "500 tiles north is out of reach").toBe(false)
    })

    test("the fortress scan with Search radius at 100 is four quarter requests with map_grid off", async () => {
        const { run, requests } = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", fortresses, false)
        run(1, 60, { searchRadius: 100 }, "/plugins/attackFortressesBurningSands.js")
        await settle()

        expect(requests).toEqual([[500, 500, 600, 600], [500, 601, 600, 700], [601, 500, 700, 600], [601, 601, 700, 700]])
    })

    test("the fortress scan asks for 225 grid boxes with map_grid on and Search radius at 100, and 49 at 50", async () => {
        const wide = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", fortresses, true)
        wide.run(1, 60, { searchRadius: 100 }, "/plugins/attackFortressesBurningSands.js")
        await settle()
        expect(wide.requests).toHaveLength(225)
        expect(wide.requests.every(([x1, y1, x2, y2]) => x2 - x1 == 12 && y2 - y1 == 12)).toBe(true)

        const near = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", fortresses, true)
        near.run(1, 60, { searchRadius: 50 }, "/plugins/attackFortressesBurningSands.js")
        await settle()
        expect(near.requests).toHaveLength(49)
    })

    test("a fortress grid scan within 100 tiles that finds nothing never asks for the whole map", async () => {
        const { run, requests } = loadPlugin("plugins/attack/sharedFortressAttackLogic.js", [fortresses[1]], true)
        run(1, 60, { searchRadius: 100 }, "/plugins/attackFortressesBurningSands.js")
        await settle()

        expect(requests.length).toBeLessThanOrEqual(225 + 4)
        expect(requests.every(([x1, y1, x2, y2]) => x1 >= 500 - BOX && y1 >= 500 - BOX && x2 <= 700 + BOX && y2 <= 700 + BOX)).toBe(true)
    })

    test("the robber baron scan is one wide request with map_grid off and 49 boxes with it on", async () => {
        const barons = [[BARRON, 605, 596], [BARRON, 640, 640]]
        const off = loadPlugin("plugins/attack/sharedBarronAttackLogic.js", barons, false)
        off.run(BARRON, 1, 10, "/plugins/attackBarronsBurningSands.js")
        await settle()
        expect(off.requests).toEqual([[550, 550, 650, 650]])

        const on = loadPlugin("plugins/attack/sharedBarronAttackLogic.js", barons, true)
        on.run(BARRON, 1, 10, "/plugins/attackBarronsBurningSands.js")
        await settle()
        expect(on.requests).toHaveLength(49)
        expect(on.requests.some(wide)).toBe(false)
    })
})
