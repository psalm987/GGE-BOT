import { createRequire } from "node:module"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { fortressBot } = require("./harness/fortress-bot.cjs")

beforeEach(() => {
    vi.useFakeTimers()
    for (const level of ["warn", "info", "log", "debug"])
        vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const cras = bot => bot.sent.filter(([cmd]) => cmd == "cra").map(([, cra]) => cra)
const FIVE_DAYS = 5 * 24 * 3600

test("after its own hit a fortress is left alone for the player's cooldown, though the map shows it ready", async () => {
    const { bot, marchHome } = fortressBot({ items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(bot)).toHaveLength(1)
    marchHome(0)
    await vi.advanceTimersByTimeAsync(6 * 3600_000)
    expect(cras(bot)).toHaveLength(1)
})

test("the player's cooldown outlives a restart", async () => {
    const items = { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] }
    const first = fortressBot({ items })
    await vi.advanceTimersByTimeAsync(60_000)
    const [, cooldowns] = first.memoryWrites.findLast(([key]) => key == "cooldowns")
    expect(cooldowns).toEqual([[620, 590, expect.any(Number)]])

    const again = fortressBot({ items, memory: { cooldowns } })
    await vi.advanceTimersByTimeAsync(6 * 3600_000)
    expect(cras(again.bot)).toHaveLength(0)

    const over = fortressBot({ items, memory: { cooldowns: [[620, 590, Date.now() - 1000]] } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(over.bot)).toHaveLength(1)
})

test("without the player's cooldown in the game data a fortress the map shows ready is hit again", async () => {
    const { bot, marchHome } = fortressBot()
    await vi.advanceTimersByTimeAsync(60_000)
    marchHome(0)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(cras(bot).length).toBeGreaterThan(1)
})

test("a fortress's level comes from its map data (extraData[1]), and the plugin's level is only the fallback", async () => {
    const { bot } = fortressBot({ fortresses: [{ x: 620, y: 590, level: 44 }] })
    await vi.advanceTimersByTimeAsync(60_000)
    // 20% of 5 x 44 + 8 attackers on the left flank, not 20% of 5 x 60 + 8
    expect(cras(bot)[0].A[0].L.U[0]).toEqual([9, 46])
})

test("the commander's bonuses for a fortress widen the flank", async () => {
    const { bot } = fortressBot({ effects: { attackUnitAmountFlank: 50 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(bot)[0].A[0].L.U[0]).toEqual([9, Math.ceil(0.2 * 260 * 1.5)])
})

test("fortresses are looked for across the whole kingdom unless the player narrows Search radius", async () => {
    const { log } = fortressBot()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toContain("scan 1300")
})

test("a refused attack screen holds that fortress for 5 minutes, the plugin goes on with another and does not stop", async () => {
    const near = { x: 610, y: 600 }, far = { x: 640, y: 640 }
    const { bot, log, marchHome } = fortressBot({ fortresses: [near, far], screenRefusal: fortress => fortress.x == near.x ? 95 : undefined })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(cras(bot).map(cra => [cra.TX, cra.TY])).toEqual([[far.x, far.y]])
    marchHome(0)
    await vi.advanceTimersByTimeAsync(60_000)
    const nearScreens = () => bot.sent.filter(([cmd, p]) => cmd == "abi" && p.TX == near.x).length
    const before = nearScreens()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(nearScreens(), "the held fortress gets no screen within its 5 minutes").toBe(before)
    expect(log.filter(line => line.startsWith("plugin stopped"))).toEqual([])
})

test("out of troops with no army out, the plugin looks again after 5 minutes instead of waiting for ever", async () => {
    const { bot, castle } = fortressBot({ troops: 0 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(bot)).toHaveLength(0)
    castle.unitInventory[0].amount = 5000
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(cras(bot)).toHaveLength(1)
})

test("a fortress is hit within about a second of its cooldown ending, not five seconds later", async () => {
    const COOLDOWN_S = 600
    const { bot, map, log } = fortressBot({ fortresses: [{ x: 620, y: 590, wait: COOLDOWN_S }] })
    await vi.advanceTimersByTimeAsync(1000)
    expect(log).toContain("look 620:590")
    const opensAt = map[0].timeSinceRequest + COOLDOWN_S * 1000
    setTimeout(() => { map[0].extraData[2] = 0 }, opensAt - Date.now())
    await vi.advanceTimersByTimeAsync(COOLDOWN_S * 1000 + 30_000)
    const [hit] = bot.sent.filter(([cmd]) => cmd == "cra")
    expect(hit[2] - opensAt).toBeGreaterThanOrEqual(0)
    expect(hit[2] - opensAt).toBeLessThan(1500)
})

const kept = (spots, more = {}) => ({ fortresses: { from: "600:600", radius: 1300, spots, ...more } })
const hitAt = bot => cras(bot).map(cra => `${cra.TX}:${cra.TY}`)

test("a start with the list the last scan kept hits at once and scans no map", async () => {
    const { bot, log } = fortressBot({ memory: kept([[620, 590]]), scanTailMs: 10 * 60_000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(hitAt(bot)).toEqual(["620:590"])
    expect(log.some(line => line.startsWith("scan"))).toBe(false)
})

test("a first start hits the first fortress the scan finds long before the scan ends, and keeps the list once it does", async () => {
    const { bot, log, memoryWrites } = fortressBot({ fortresses: [{ x: 620, y: 590 }, { x: 700, y: 700 }], scanBlockMs: 2000, scanTailMs: 10 * 60_000 })
    await vi.advanceTimersByTimeAsync(5000)
    expect(hitAt(bot)).toEqual(["620:590"])
    expect(log).not.toContain("scan done")
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(log).toContain("scan done")
    expect(memoryWrites).toContainEqual(["fortresses", { from: "600:600", radius: 1300, spots: [[620, 590], [700, 700]], savedAt: expect.any(Number) }])
})

test("a kept spot that no longer holds a fortress is dropped, the list forgotten, and the map scanned again", async () => {
    const { bot, log, memoryWrites, marchHome } = fortressBot({ memory: kept([[605, 605], [620, 590]], { fullAt: Date.now() }), items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hitAt(bot)).toEqual(["620:590"])
    expect(log).toContain("look 605:605")
    expect(memoryWrites).toContainEqual(["fortresses", null])
    expect(log.some(line => line.startsWith("scan"))).toBe(false)
    marchHome(0)
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(log).toContain("scan 1300")
})

test.each([["another castle", { from: "1:1" }], ["another radius", { radius: 500 }]])("a list kept from %s is not used", async (_, other) => {
    const { log } = fortressBot({ memory: kept([[650, 650]], other) })
    await vi.advanceTimersByTimeAsync(1000)
    expect(log).toContain("scan 1300")
    expect(log).not.toContain("look 650:650")
})

const DAY = 24 * 60 * 60_000

test("after a first scan stops at an empty ring, the next refresh walks every block and keeps when it did", async () => {
    const { log, memoryWrites, marchHome } = fortressBot({ items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(log.filter(line => line.includes("scan 1300"))).toEqual(["scan 1300"])
    marchHome(0)
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(log).toContain("full scan 1300")
    expect(memoryWrites.findLast(([key]) => key == "fortresses")).toEqual(["fortresses", { from: "600:600", radius: 1300, spots: [[620, 590]], savedAt: expect.any(Number), fullAt: expect.any(Number) }])
})

test("a kept list a full scan found within the week is hit from with no scan at all", async () => {
    const { log } = fortressBot({ memory: kept([[620, 590]], { fullAt: Date.now() - DAY }) })
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    expect(log.some(line => line.includes("scan"))).toBe(false)
})

test("a kept list older than a week is hit from at once while a full scan adds the fortresses it lacked", async () => {
    const { bot, log, marchHome } = fortressBot({
        fortresses: [{ x: 620, y: 590 }, { x: 640, y: 640 }], memory: kept([[620, 590]], { fullAt: Date.now() - 8 * DAY }),
        items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] }, scanBlockMs: 2000, scanTailMs: 30 * 60_000,
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(hitAt(bot)).toEqual(["620:590"])
    expect(log).toContain("full scan 1300")
    expect(log).not.toContain("scan done")
    marchHome(0)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(hitAt(bot), "by the next idle recheck").toEqual(["620:590", "640:640"])
    expect(log).not.toContain("scan done")
})

const looks = log => log.filter(line => line.startsWith("look")).length
const lastKept = (memoryWrites, wanted = "fortresses") => memoryWrites.findLast(([key]) => key == wanted)?.[1]
const manyCooling = (count, wait) => Array.from({ length: count }, (_, i) => ({ x: 610 + i % 40, y: 610 + Math.floor(i / 40), wait }))
/** The map as just read: each fortress's wait counts from now. */
const seenNow = ({ map }) => map.forEach(area => { area.timeSinceRequest = Date.now() })

test("a restart looks at no fortress the last run knew to be cooling down, and hits one once it opens", async () => {
    const fortresses = manyCooling(300, 3600)
    const first = fortressBot({ fortresses })
    seenNow(first)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(looks(first.log)).toBe(0)

    const again = fortressBot({ fortresses, memory: { fortresses: { ...lastKept(first.memoryWrites), fullAt: Date.now() } } })
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(looks(again.log)).toBe(0)
    again.map.forEach(area => { area.extraData[2] = 0 })
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(looks(again.log)).toBe(1)
    expect(cras(again.bot)).toHaveLength(1)
})

test("a kept list without opening times is looked at a few at a time, and keeps the times it learns", async () => {
    const fortresses = manyCooling(40, 40_000)
    const { log, memoryWrites } = fortressBot({ fortresses, memory: kept(fortresses.map(({ x, y }) => [x, y]), { fullAt: Date.now() }) })
    let before = 0
    for (let second = 0; second < 60; second++) {
        await vi.advanceTimersByTimeAsync(1000)
        expect(looks(log) - before).toBeLessThanOrEqual(5)
        before = looks(log)
    }
    expect(before).toBe(40)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(looks(log)).toBe(40)
    expect(lastKept(memoryWrites).spots.every(([, , seconds]) => seconds > 39_000)).toBe(true)
})

test("the player's own cooldowns are kept when the list with opening times leaves them no room", async () => {
    const fortresses = manyCooling(670, 80_000)
    const list = fortresses.map(({ x, y, wait }) => [x + 390, y + 390, wait])
    const cooldowns = Array.from({ length: 160 }, (_, i) => [1200 + i % 40, 1200 + Math.floor(i / 40), Date.now() + 4 * DAY])
    const memory = { ...kept([[620, 590], ...list], { fullAt: Date.now(), savedAt: Date.now() }), cooldowns }
    // Fill what is left, so the next cooldown can't fit beside the opening times.
    while (Buffer.byteLength(JSON.stringify(memory)) < 16 * 1024 - 20)
        cooldowns.push([1300, 1300 + cooldowns.length, Date.now() + 4 * DAY])
    while (Buffer.byteLength(JSON.stringify(memory)) > 16 * 1024)
        cooldowns.pop()
    const { memoryWrites } = fortressBot({ memory, items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] } })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(lastKept(memoryWrites, "cooldowns")).toContainEqual([620, 590, expect.any(Number)])
    expect(lastKept(memoryWrites).spots).toHaveLength(671)
    expect(lastKept(memoryWrites).spots.every(spot => spot.length == 2)).toBe(true)
})
