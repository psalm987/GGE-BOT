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

const cras = bot => bot.sent.filter(([cmd]) => cmd == "cra").map(([, cra]) => [cra.TX, cra.TY])
const FIVE_DAYS = 5 * 24 * 3600
/** A runner answer with these fortresses, as gge-tracker lists them. */
const listing = (...fortresses) => () => ({ ok: true, kind: "fortresses", server: "IN1", fetchedAt: Date.now(), withName: false, fortresses })
/** 300 tiles from the castle at 600:600, past a Search radius of 100. */
const far = { x: 900, y: 900 }
const HOUR = 3600

test("with the timetable the plugin asks for its kingdom's list, attacks from it, and does not scan the map", async () => {
    const { bot, log } = fortressBot({ fortresses: [{ x: 620, y: 590 }, far], timetable: listing({ ...far, availableAt: Date.now() - 60_000 }) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toContain(`ask ${JSON.stringify({ kind: "fortresses", kingdom: 1 })}`)
    expect(log).not.toContain("scan 50")
    expect(cras(bot)).toEqual([[far.x, far.y]])
})

test("each timetable fortress is looked at in the game before its attack", async () => {
    const { log } = fortressBot({ fortresses: [far], timetable: listing({ ...far, availableAt: Date.now() - 60_000 }) })
    await vi.advanceTimersByTimeAsync(60_000)
    const look = log.indexOf(`look ${far.x}:${far.y}`)
    expect(look).toBeGreaterThanOrEqual(0)
    expect(look).toBeLessThan(log.indexOf("send cra"))
})

test("a fortress the timetable gives a later time is left alone until then", async () => {
    const { bot, log } = fortressBot({ fortresses: [far], timetable: listing({ ...far, availableAt: Date.now() + 20 * 60_000 }) })
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(log).not.toContain(`look ${far.x}:${far.y}`)
    expect(cras(bot)).toEqual([])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(cras(bot)).toEqual([[far.x, far.y]])
})

test("when the game shows a timetable fortress still cooling down it is not attacked", async () => {
    const { bot, log } = fortressBot({ fortresses: [{ ...far, wait: 3600 }], timetable: listing({ ...far, availableAt: Date.now() - 60_000 }) })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(log).toContain(`look ${far.x}:${far.y}`)
    expect(cras(bot)).toEqual([])
})

test("the player's own cooldown still holds a fortress the timetable keeps listing as free", async () => {
    const { bot, marchHome } = fortressBot({
        items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] },
        fortresses: [far], timetable: listing({ ...far, availableAt: Date.now() - 60_000 }),
    })
    await vi.advanceTimersByTimeAsync(60_000)
    marchHome(0)
    await vi.advanceTimersByTimeAsync(6 * 3600_000)
    expect(cras(bot)).toEqual([[far.x, far.y]])
})

test.each([["off"], ["unavailable"], ["noServer"], ["noAnswer"]])("with no timetable (%s) the plugin scans the map around the castle as before", async error => {
    const { bot, log } = fortressBot({ fortresses: [{ x: 620, y: 590 }, far], timetable: () => ({ ok: false, error }) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toContain("scan 1300")
    expect(cras(bot)).toEqual([[620, 590]])
})

test("when the timetable stops answering later, the plugin goes back to the map", async () => {
    let answer = listing({ ...far, availableAt: Date.now() - 60_000 })
    const { bot, log, marchHome } = fortressBot({
        items: { bossdungeons: [{ kID: "1", playerCooldownDelay: String(FIVE_DAYS) }] },
        fortresses: [{ x: 620, y: 590 }, far], timetable: request => answer(request),
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(bot)).toEqual([[far.x, far.y]])
    answer = () => ({ ok: false, error: "unavailable" })
    marchHome(0)
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    expect(log).toContain("scan 1300")
    expect(cras(bot)).toContainEqual([620, 590])
})

test("the map scan covers the whole kingdom by default, so a free fortress 300 tiles out is attacked while the near ones cool", async () => {
    const { bot, log } = fortressBot({ fortresses: [{ x: 620, y: 590, wait: 8 * HOUR }, far], timetable: () => ({ ok: false, error: "off" }) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toContain("scan 1300")
    expect(cras(bot)).toEqual([[far.x, far.y]])
})

test("Search radius narrows the map scan", async () => {
    const { bot, log } = fortressBot({ options: { searchRadius: 50 }, fortresses: [{ x: 620, y: 590, wait: 8 * HOUR }, { x: 690, y: 600 }] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toContain("scan 50")
    expect(cras(bot)).toEqual([])
})

test("with every fortress in range cooling down, the status says when the next one opens and points to the timetable", async () => {
    const { bot, statuses } = fortressBot({ fortresses: [{ x: 620, y: 590, wait: 2 * HOUR + 13 * 60 }, { x: 650, y: 650, wait: 9 * HOUR }] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cras(bot)).toEqual([])
    expect(statuses.at(-1)).toEqual({ plugin: "attackFortressesBurningSands", state: "waiting", reasonKey: "statusFortressesCooling", params: { radius: 1300, hours: 2, minutes: 13 } })
})

test("with no fortress within the radius, the status says so and points to the timetable", async () => {
    const { statuses } = fortressBot({ options: { searchRadius: 100 }, fortresses: [far] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses.at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusFortressesNoneFound", params: { radius: 100 } })
})

test("with the timetable on and every listed fortress cooling down, the status says when the next one opens", async () => {
    const { statuses } = fortressBot({ timetable: listing({ ...far, availableAt: Date.now() + 45 * 60_000 }) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses.at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusFortressesCoolingTimetable", params: { hours: 0, minutes: 45 } })
})

test("once a fortress is hit the status goes back to running", async () => {
    const { bot, statuses, map } = fortressBot({ fortresses: [{ x: 620, y: 590, wait: 20 * 60 }] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses.at(-1)).toMatchObject({ reasonKey: "statusFortressesCooling" })
    map[0].extraData[2] = 0
    await vi.advanceTimersByTimeAsync(25 * 60_000)
    expect(cras(bot)).toEqual([[620, 590]])
    expect(statuses.at(-1)).toMatchObject({ state: "running" })
})
