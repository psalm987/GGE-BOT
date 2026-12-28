import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { berimondGame, CAMP, MAIN } = require("./harness/berimond-kingdom-game.cjs")
const { PluginFinished, PluginMemory, PluginStatus } = require("../actions.json")
const fixture = require("./fixtures/protocol/berimond-kingdom.json")

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const SECOND = 1000, MINUTE = 60 * SECOND
async function runFor(ms) {
    for (let t = 0; t < ms; t += 5 * SECOND)
        await vi.advanceTimersByTimeAsync(5 * SECOND)
}
const started = async options => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const world = berimondGame(options)
    world.startEvent(options?.eventSeconds, options?.advisor)
    return world
}
/** What the plugin sends: the bot's own periodic reads (castle list, defence, presets) are left out. */
const PLUGIN_COMMANDS = new Set(["ssi", "fnt", "aci", "cra", "fuc", "fsc", "kut", "msk", "pep"])
const ours = bot => bot.sent.filter(([cmd]) => PLUGIN_COMMANDS.has(cmd))
const sent = (bot, cmd) => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
const statuses = messages => messages.filter(([type]) => type == PluginStatus).map(([, s]) => s).filter(s => s.plugin == "berimondKingdom")
const lastStatus = messages => statuses(messages).at(-1)
const finished = messages => messages.filter(([type]) => type == PluginFinished).map(([, p]) => p)
const memoryWrites = (messages, key) => messages.filter(([type, p]) => type == PluginMemory && p.key == key).map(([, p]) => p.value)

describe("the Berimond Kingdom plugin", () => {
    test("looks at the first tower, opens the attack screen from the camp and attacks it with a full first wave", async () => {
        const { bot, game, messages } = await started({ freeSpace: 0 })

        await runFor(2 * MINUTE)

        const [look] = sent(bot, "ssi")
        expect(look).toEqual({ TX: 1409, TY: 110, KID: 10 })
        expect(sent(bot, "aci")[0]).toEqual({ SX: CAMP.x, SY: CAMP.y, TX: 1409, TY: 110, KID: 10 })
        const [cra] = game.attacks
        expect(Object.keys(cra).sort()).toEqual(Object.keys(fixture.cra_1.payload).sort())
        expect(cra).toMatchObject({ SX: CAMP.x, SY: CAMP.y, TX: 1409, TY: 110, KID: 10, LID: 3, AV: 1, AST: [-1, -1, -1] })
        expect(cra.RW).toEqual(Array.from({ length: 8 }, () => [-1, 0]))
        expect(cra.A).toHaveLength(1)
        const [wave] = cra.A
        expect([wave.L.U, wave.R.U, wave.M.U[0]]).toEqual([[[546, 52], [-1, 0]], [[546, 52], [-1, 0]], [546, 156]])
        expect(wave.L.T).toEqual([[614, 15], [651, 15]])
        expect(wave.M.T).toEqual([[614, 14], [649, 13], [651, 13]])
        expect(statuses(messages).find(s => s.reasonKey == "statusBerimondAttacking")).toMatchObject({ state: "running", params: { tower: "1409:110", attacks: 1, points: 2446751 } })
    })

    test("a tower that isn't ready waits at the back of the list, the next tower is attacked, and it is looked at again later", async () => {
        const { bot, game, messages } = await started({ freeSpace: 0, refuse: (cmd, p) => cmd == "aci" && p.TX == 1409 ? "COOLING_DOWN" : undefined })

        await runFor(3 * MINUTE)

        expect(game.attacks.map(a => `${a.TX}:${a.TY}`)[0]).toBe("1420:123")
        expect(memoryWrites(messages, "dropped").flat()).not.toContain("1409:110")
        expect(statuses(messages).map(s => s.reasonKey)).not.toContain("statusBerimondTwoRefusals")

        await runFor(6 * MINUTE)
        expect(sent(bot, "ssi").filter(p => p.TX == 1409).length).toBeGreaterThan(1)
    })

    test("a destroyed tower is dropped without counting as a refusal", async () => {
        const { game, messages } = await started({ freeSpace: 0, options: { berimondTower3: "1430:130" }, towers: { "1409:110": "gone", "1420:123": 55, "1430:130": 55 },
            refuse: (cmd, p) => cmd == "aci" && p.TX == 1420 ? "COOLING_DOWN" : undefined })

        await runFor(3 * MINUTE)

        expect(game.attacks.map(a => `${a.TX}:${a.TY}`)[0]).toBe("1430:130")
        expect(statuses(messages).map(s => s.reasonKey)).not.toContain("statusBerimondTwoRefusals")
    })

    test("two refusals in a row stop the plugin for the event", async () => {
        const { bot, game, messages } = await started({ freeSpace: 0, options: { berimondTower3: "1430:130" }, towers: { "1409:110": 55, "1420:123": 55, "1430:130": 55 },
            refuse: cmd => cmd == "cra" ? "FACTION_NPC_OBJECT_IS_PROTECTED" : undefined })

        await runFor(5 * MINUTE)

        expect(sent(bot, "cra").map(a => `${a.TX}:${a.TY}`)).toEqual(["1409:110", "1420:123"])
        expect(game.attacks).toEqual([])
        expect(lastStatus(messages)).toMatchObject({ state: "stopped", reasonKey: "statusBerimondTwoRefusals" })
        const after = ours(bot).length
        await runFor(30 * MINUTE)
        expect(ours(bot).length).toBe(after)
    })

    test("too many units sends the same attack again smaller, and the tower stays", async () => {
        let refusedOnce = false
        const { bot, game } = await started({ freeSpace: 0, refuse: cmd => cmd == "cra" && !refusedOnce && (refusedOnce = true) ? "ATTACK_TOO_MANY_UNITS" : undefined })

        await runFor(MINUTE)

        const [refused, taken] = sent(bot, "cra")
        expect([refused.A[0].L.U[0][1], refused.A[0].M.U[0][1]]).toEqual([52, 156])
        expect([taken.TX, taken.A[0].L.U[0][1], taken.A[0].M.U[0][1]]).toEqual([1409, 50, 152])
        expect(game.attacks[0]).toEqual(taken)
    })

    test("a tower from level 69 gets 40 tools a flank and 50 in the middle", async () => {
        const { game } = await started({ freeSpace: 0, towers: { "1409:110": 120 }, options: { berimondTower2: "" } })

        await runFor(2 * MINUTE)

        const [wave] = game.attacks[0].A
        const tools = side => side.T.reduce((sum, [, n]) => sum + n, 0)
        expect([tools(wave.L), tools(wave.M), tools(wave.R)]).toEqual([40, 50, 40])
    })

    test("a transfer the camp has no tents for goes again with half the troops", async () => {
        let refusals = 0
        const { bot } = await started({ refuse: cmd => cmd == "kut" && refusals++ == 0 ? "TOO_MUCH_UNITS" : undefined })

        await runFor(10 * MINUTE)

        expect(sent(bot, "kut").slice(0, 2).map(p => p.A)).toEqual([[[546, 185]], [[546, 92]]])
    })

    test("refills the camp from the main castle with kut and skips the two-hour trip with msk", async () => {
        const { bot } = await started({ camp: [[546, 10]] })

        await runFor(3 * MINUTE)

        expect(sent(bot, "fuc")[0]).toEqual({ CID: CAMP.id })
        expect(sent(bot, "kut")).toEqual([{ SCID: MAIN, SKID: 0, TKID: 10, CID: -1, A: [[546, 185]] }])
        expect(sent(bot, "msk")).toEqual([{ MST: "MS5", KID: "10", TT: "1" }, { MST: "MS5", KID: "10", TT: "1" }])
        const dcl = bot.sent.findIndex(([cmd]) => cmd == "dcl"), kut = bot.sent.findIndex(([cmd]) => cmd == "kut")
        expect(dcl).toBeGreaterThan(-1)
        expect(dcl).toBeLessThan(kut)
    })

    test("attacks soon after a transfer lands, not at its next look for troops", async () => {
        const { bot, game } = await started({ camp: [[546, 10]] })
        await runFor(2 * MINUTE)
        expect(sent(bot, "kut")).toHaveLength(1)
        expect(game.attacks).toHaveLength(1)
    })

    test("sends from the picked castle that can send the most, with the tools the camp is short of", async () => {
        const { bot } = await started({
            camp: [[546, 10], [614, 40]], main: [[546, 5000]], others: [{ id: 21, units: [[546, 120], [614, 900]] }, { id: 22, units: [[546, 185], [614, 300]] }],
            options: { berimondSources: [{ castle: { kingdom: 0, id: 21 } }, { castle: { kingdom: 0, id: 22 } }], toolRules: [{ tool: 614, below: 100, upTo: 200 }] },
        })
        await runFor(3 * MINUTE)
        expect(sent(bot, "kut")[0]).toEqual({ SCID: 22, SKID: 0, TKID: 10, CID: -1, A: [[546, 185], [614, 160]] })
    })

    test.each([
        ["only troops that eat food go to a camp without mead", 0, [[215, 5000], [546, 5000]], [[546, 185]]],
        ["troops that eat mead go to a camp that has some", 900, [[215, 5000], [546, 5000]], [[215, 185]]],
        ["nothing goes to a camp without mead when only mead troops are listed", 0, [[215, 5000]], undefined],
    ])("%s", async (_, campMead, main, expected) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        const { bot } = await started({ camp: [[546, 10]], campMead, main, options: { berimondResupplyTroops: [215, 546] } })
        await runFor(expected ? 3 * MINUTE : 60 * MINUTE)
        expect(sent(bot, "kut")[0]?.A).toEqual(expected)
        expect(warn.mock.calls.filter(([key]) => key == "berimondMeadTroopsStay")).toHaveLength(campMead ? 0 : 1)
        expect(sent(bot, "fuc").length).toBeLessThan(10)
    })

    test("tools wait while the camp is full, and go with troops once it has room", async () => {
        const { bot, game } = await started({ camp: [[614, 40]], main: [[546, 5000], [614, 5000]], freeSpace: 0, options: { toolRules: [{ tool: 614, below: 100, upTo: 200 }] } })
        await runFor(10 * MINUTE)
        expect(sent(bot, "kut")).toEqual([])
        game.freeSpace = 20
        await runFor(4 * MINUTE)
        expect(sent(bot, "kut")[0].A).toEqual([[546, 1], [614, 160]])
    })

    test("no more troops and tools than the hourly cap go in any hour", async () => {
        const { bot, game } = await started({ camp: [[546, 10]], options: { berimondHourlyCap: 150 } })
        await runFor(3 * MINUTE)
        expect(sent(bot, "kut").map(p => p.A)).toEqual([[[546, 150]]])
        game.freeSpace = 1000
        await runFor(50 * MINUTE)
        expect(sent(bot, "kut")).toHaveLength(1)
        await runFor(20 * MINUTE)
        expect(sent(bot, "kut").map(p => p.A)).toEqual([[[546, 150]], [[546, 150]]])
    })

    test("opens Berimond with the chosen camp, never with rubies, and then attacks from it", async () => {
        const { bot, game } = await started({ opened: false, freeSpace: 0, stock: { wood: 9000, stone: 9000 }, options: { berimondOpen: 2 } })
        await runFor(5 * MINUTE)
        expect(sent(bot, "fsc")).toEqual([{ ID: 2, PWR: 0, OC2: 0, SID: 10 }])
        expect(game.attacks.length).toBeGreaterThan(0)
    })

    test.each([
        ["the player opens it", { stock: { wood: 9000, stone: 9000 } }],
        ["the main castle is short of stone", { stock: { wood: 9000, stone: 899 }, options: { berimondOpen: 1 } }],
        ["of a dry run", { stock: { wood: 9000, stone: 9000 }, options: { berimondOpen: 1, dryRun: true } }],
        ["the camp is there already", { opened: true, stock: { wood: 9000, stone: 9000 }, options: { berimondOpen: 1 } }],
    ])("does not open Berimond when %s", async (_, options) => {
        vi.spyOn(console, "log").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const { bot } = await started({ opened: false, ...options })
        await runFor(30 * MINUTE)
        expect(sent(bot, "fsc")).toEqual([])
    })

    test.each([["FACTION_LAST_MAN_STANDING_ACTIVE", 1], ["NOT_ENOUGH_RESOURCES", 3]])("a refusal to open with %s is tried %i times in all", async (error, tries) => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const { bot, codeOf } = await started({ opened: false, stock: { wood: 9000, stone: 9000 }, options: { berimondOpen: 1 }, refuse: cmd => cmd == "fsc" ? error : undefined })
        expect(codeOf(error)).toBeGreaterThan(0)
        await runFor(90 * MINUTE)
        expect(sent(bot, "fsc")).toHaveLength(tries)
    })

    test("a dry run looks at the towers and logs the attack and the transfer, sending neither", async () => {
        const logged = []
        vi.spyOn(console, "log").mockImplementation((...parts) => logged.push(parts[0]))
        const { bot, pool } = await started({ options: { dryRun: true } })

        await runFor(10 * MINUTE)

        expect(sent(bot, "ssi").length).toBeGreaterThan(0)
        for (const cmd of ["aci", "cra", "kut", "msk"])
            expect(sent(bot, cmd)).toEqual([])
        expect(logged).toContain("dryRunAttack")
        expect(logged).toContain("berimondDryRunKut")
        expect(pool.freed.length).toBe(pool.handedOut.length)
    })

    test("when event 3 stops it sends nothing more and asks to be switched off", async () => {
        const { bot, messages, stopEvent } = await started({ freeSpace: 0 })
        await runFor(2 * MINUTE)
        expect(sent(bot, "cra").length).toBeGreaterThan(0)

        stopEvent()
        await vi.advanceTimersByTimeAsync(0)
        const before = ours(bot).length
        await runFor(30 * MINUTE)

        expect(ours(bot).length).toBe(before)
        expect(finished(messages)).toEqual([{ plugin: "berimondKingdom", reason: "eventOver" }])
        expect(lastStatus(messages)).toMatchObject({ state: "stopped", reasonKey: "statusBerimondEventOver" })
    })

    test("an attack that would land after the event ends switches the plugin off", async () => {
        const { messages } = await started({ freeSpace: 0, refuse: cmd => cmd == "cra" ? "WONT_REACH_IN_TIME" : undefined })

        await runFor(2 * MINUTE)

        expect(finished(messages)).toEqual([{ plugin: "berimondKingdom", reason: "eventOver" }])
    })

    test("after a restart the towers dropped earlier this event stay dropped", async () => {
        const memory = { dropped: ["1409:110"], eventEndsAt: 1_800_000_000_000 + 86_400_000 }
        const { bot } = await started({ freeSpace: 0, memory })

        await runFor(2 * MINUTE)

        expect(sent(bot, "ssi").map(p => p.TX)).not.toContain(1409)
        expect(sent(bot, "cra")[0]).toMatchObject({ TX: 1420, TY: 123 })
    })

    test("with no tower listed it attacks the tower the game finds", async () => {
        const { bot } = await started({ freeSpace: 0, options: { berimondTower1: "", berimondTower2: "" } })

        await runFor(2 * MINUTE)

        expect(sent(bot, "fnt")[0]).toEqual({})
        expect(sent(bot, "cra")[0]).toMatchObject({ TX: 1409, TY: 110 })
    })

    describe("with a lane picked", () => {
        const map = () => structuredClone(require("./fixtures/protocol/berimond-towers.json").AI)
        const attacked = game => [...new Set(game.attacks.map(a => `${a.TX}:${a.TY}`))]

        test.each([[1, "top", "1397:5"], [2, "middle", "1501:63"], [3, "bottom", "1409:110"]])("choice %i attacks the first standing tower of the %s lane", async (berimondLane, _, tower) => {
            const { game } = await started({ freeSpace: 0, map: map(), options: { berimondLane } })
            await runFor(3 * MINUTE)
            expect(attacked(game)).toEqual([tower])
        })

        test("goes on with the next tower when one falls, though a fallen tower stays on the map, and stops at the end of the lane", async () => {
            const live = map()
            const { game, messages } = await started({ freeSpace: 0, map: live, fight: () => "won", camp: [[546, 50_000], [614, 1000], [649, 1000], [651, 1000]], options: { berimondLane: 2 } })
            const fall = key => { const t = live.find(r => `${r[1]}:${r[2]}` == key); t[4] = 1; for (const r of live) if (Array.isArray(r[5])) r[5] = r[5].filter(([x, y]) => `${x}:${y}` != key) }
            await runFor(2 * MINUTE)
            fall("1501:63")
            await runFor(2 * MINUTE)
            expect(attacked(game)).toEqual(["1501:63", "1512:80"])
            fall("1512:80")
            // By now the attacks rest at the shared 10-minute limit, and the plugin looks at the lane again only after it.
            await runFor(12 * MINUTE)
            expect(lastStatus(messages)).toMatchObject({ state: "stopped", reasonKey: "statusBerimondTowersDone" })
        })

        test("a front tower that isn't ready is tried again within about a minute, and no tower behind it is looked at", async () => {
            let busy = true
            const { bot, game } = await started({ freeSpace: 0, map: map(), options: { berimondLane: 2 }, refuse: cmd => cmd == "aci" && busy ? "COOLING_DOWN" : undefined })
            await runFor(2 * MINUTE)
            expect(game.attacks).toEqual([])
            busy = false
            await runFor(2 * MINUTE)
            expect(attacked(game)).toEqual(["1501:63"])
            expect(sent(bot, "ssi").every(p => p.TX == 1501)).toBe(true)
        })
    })

    test("a refused attack in a lane is tried again on the same tower, and a second one in a row stops with its reason", async () => {
        const map = require("./fixtures/protocol/berimond-towers.json").AI
        let left = 1
        const once = await started({ freeSpace: 0, map, options: { berimondLane: 2 }, refuse: cmd => cmd == "cra" && left-- > 0 ? "INVALID_AREA" : undefined })
        await runFor(4 * MINUTE)
        expect([...new Set(once.game.attacks.map(a => `${a.TX}:${a.TY}`))]).toEqual(["1501:63"])
        expect(memoryWrites(once.messages, "dropped").flat()).toEqual([])
        const always = await started({ freeSpace: 0, map, options: { berimondLane: 2 }, refuse: cmd => cmd == "cra" ? "INVALID_AREA" : undefined })
        await runFor(6 * MINUTE)
        expect(lastStatus(always.messages)).toMatchObject({ state: "stopped", reasonKey: "statusBerimondTwoRefusals" })
    })

    test("a listed tower that has fallen is dropped, though the map still shows it", async () => {
        const map = require("./fixtures/protocol/berimond-towers.json").AI
        const { game, messages } = await started({ freeSpace: 0, map, options: { berimondTower1: "1490:74", berimondTower2: "1501:63" } })
        await runFor(2 * MINUTE)
        expect(game.attacks.map(a => `${a.TX}:${a.TY}`)[0]).toBe("1501:63")
        expect(memoryWrites(messages, "dropped").at(-1)).toEqual(["1490:74"])
    })

    test("faster attacks leave about 2 seconds sooner and keep the army gap", async () => {
        const paceOf = async berimondFaster => {
            const { game } = await started({ freeSpace: 0, camp: [[546, 500_000]], options: { berimondFaster, berimondTower2: "" } })
            vi.spyOn(console, "log").mockImplementation(() => {})
            const at = []
            for (let t = 0; t < 5 * MINUTE && at.length < 25; t += 100) {
                await vi.advanceTimersByTimeAsync(100)
                if (game.attacks.length > at.length)
                    at.push(Date.now())
            }
            const gaps = at.slice(1).map((t, i) => t - at[i])
            return { mean: gaps.reduce((a, b) => a + b, 0) / gaps.length, least: Math.min(...gaps) }
        }
        const plain = await paceOf(false)
        const faster = await paceOf(true)
        expect(faster.least).toBeGreaterThanOrEqual(3400)
        expect(plain.mean - faster.mean, JSON.stringify({ plain, faster })).toBeGreaterThan(700)
    })

    test("the attack dialog and the army gap count toward the account's attack delay instead of adding to it", async () => {
        const { game } = await started({ freeSpace: 0, dialog: true, camp: [[546, 500_000]], options: { berimondTower2: "" }, attackDelay: { attackDelaySeconds: "6", attackDelayRandomizationSeconds: "0" } })
        vi.spyOn(console, "log").mockImplementation(() => {})
        const at = []
        for (let t = 0; t < 5 * MINUTE && at.length < 21; t += 100) {
            await vi.advanceTimersByTimeAsync(100)
            if (game.attacks.length > at.length)
                at.push(Date.now())
        }
        const gaps = at.slice(1).map((t, i) => t - at[i])
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(5900)
        expect(gaps.reduce((a, b) => a + b, 0) / gaps.length, JSON.stringify(gaps)).toBeLessThan(6600)
    })

    test("an empty camp attacks within seconds of the troops the bot sent, their trip skipped", async () => {
        const { bot, game } = await started({ camp: [[614, 1000]], main: [[546, 50_000]] })
        vi.spyOn(console, "log").mockImplementation(() => {})
        let sentAt
        for (let t = 0; t < 3 * MINUTE && !game.attacks.length; t += 100) {
            await vi.advanceTimersByTimeAsync(100)
            sentAt ??= sent(bot, "kut").length ? Date.now() : undefined
        }
        expect(game.attacks.length).toBeGreaterThan(0)
        expect(Date.now() - sentAt).toBeLessThan(18 * SECOND)
    })

    describe("a tower that beats the army", () => {
        const stocked = { freeSpace: 0, camp: [[546, 500_000], [614, 50_000], [649, 50_000], [651, 50_000]] }
        const at = (game, tower) => game.attacks.filter(p => `${p.TX}:${p.TY}` == tower).length

        test("is left after three losses in a row, and the next tower of the list is attacked", async () => {
            const { game, messages } = await started({ ...stocked, fight: tower => tower == "1409:110" ? "lost" : "won" })
            await runFor(10 * MINUTE)
            const lost = at(game, "1409:110")
            expect(statuses(messages)).toContainEqual(expect.objectContaining({ state: "waiting", reasonKey: "statusBerimondTowerTooStrong", params: { tower: "1409:110", losses: 3, minutes: 15 } }))
            expect(at(game, "1420:123")).toBeGreaterThan(5)
            await runFor(5 * MINUTE)
            expect(at(game, "1409:110")).toBe(lost)
        })

        test("gets one attack after the wait, and no more while that one is lost too", async () => {
            const { game, messages } = await started({ ...stocked, options: { berimondTower2: "" }, fight: () => "lost" })
            await runFor(10 * MINUTE)
            const before = game.attacks.length
            await runFor(12 * MINUTE)
            expect(game.attacks.length).toBe(before + 1)
            expect(lastStatus(messages)).toMatchObject({ reasonKey: "statusBerimondTowerTooStrong" })
        })

        test("is attacked again as before once that attack is won", async () => {
            let result = "lost"
            const { game } = await started({ ...stocked, options: { berimondTower2: "" }, fight: () => result })
            await runFor(10 * MINUTE)
            const before = game.attacks.length
            result = "won"
            await runFor(20 * MINUTE)
            expect(game.attacks.length).toBeGreaterThan(before + 10)
        })

        test("waits when the game's finder keeps naming it", async () => {
            const { game } = await started({ ...stocked, options: { berimondTower1: "", berimondTower2: "" }, fight: () => "lost" })
            await runFor(10 * MINUTE)
            const before = game.attacks.length
            await runFor(5 * MINUTE)
            expect(game.attacks.length).toBe(before)
        })
    })

    test("tools too few for an attack are sent for, though the camp still holds more than their mark", async () => {
        const side = (tools, item, amount) => ({ tools, units: [{ item, amount }, ...Array(tools.length == 3 ? 5 : 1).fill(null)] })
        const wave = { kind: "custom", left: side([null, null], 546, 10), front: side([{ item: 614, amount: 40 }, null, null], 546, 50), right: side([null, null], 546, 10) }
        const nothing = { kind: "preset", preset: 0 }
        const waves = { kind: "manual", waves: [wave, nothing, nothing, nothing], rw: Array(8).fill(null), ast: [null, null, null] }
        const { bot, game } = await started({
            freeSpace: 500, camp: [[546, 5000], [614, 30]], main: [[546, 5000], [614, 5000]],
            options: { armyMode: "waves", waves, berimondResupplyAt: 600, toolRules: [{ tool: 614, below: 20, upTo: 500 }] },
        })
        await runFor(3 * MINUTE)
        expect(sent(bot, "kut")[0]?.A).toContainEqual([614, 470])
        expect(game.attacks.length).toBeGreaterThan(0)
    })

    test("does nothing before event 3 runs", async () => {
        vi.useFakeTimers({ now: 1_800_000_000_000 })
        const { bot, messages } = berimondGame()
        bot.events.emit("load")
        await runFor(10 * MINUTE)
        expect(ours(bot)).toEqual([])
        expect(lastStatus(messages)).toMatchObject({ state: "waiting", reasonKey: "statusBerimondWaitingForEvent" })
    })
})

describe("with the Berimond advisor on", () => {
    const ACTIVE = { ACI: 90, AAA: 1, AAF: 0 }, INACTIVE = { ACI: 90, AAA: 0, AAF: 0 }
    const RUN = { AAC: 25, AASM: 1, AAT: 3 }
    const on = { berimondAdvisor: true }
    const mayActivate = { ...on, berimondAdvisorActivate: true }
    const logs = () => {
        const lines = []
        for (const level of ["log", "warn"])
            vi.spyOn(console, level).mockImplementation((...parts) => lines.push(parts[0]))
        return lines
    }

    test("an active advisor gets the attack as a run of the chosen length", async () => {
        const { bot, game, messages } = await started({ freeSpace: 0, advisor: ACTIVE, lords: 1, options: on })
        await runFor(2 * MINUTE)
        expect(game.attacks[0]).toMatchObject(RUN)
        expect(sent(bot, "aa")).toEqual([])
        expect(lastStatus(messages)).toMatchObject({ reasonKey: "statusBerimondAdvisor", params: { tower: "1409:110", number: 1, count: 25, attacks: 1 } })
    })

    test("an advisor that isn't active and may not be activated leaves plain attacks, until the player activates it", async () => {
        const lines = logs()
        const { bot, game } = await started({ freeSpace: 0, advisor: INACTIVE, tokens: 1, lords: 2, options: on })
        await runFor(2 * MINUTE)
        expect(sent(bot, "aa")).toEqual([])
        expect(game.attacks).toHaveLength(2)
        for (const cra of game.attacks)
            expect(Object.keys(cra).sort()).toEqual(Object.keys(fixture.cra_1.payload).sort())
        expect(lines.filter(line => line == "berimondAdvisorInactive")).toHaveLength(1)
    })

    test("the next attack is a run once the event list says the advisor is active", async () => {
        const { bot, game } = await started({ freeSpace: 0, advisor: INACTIVE, options: on, camp: [[546, 20_000], [614, 1000], [649, 1000], [651, 1000]] })
        await runFor(MINUTE)
        const plain = game.attacks.length
        bot.xtHandler.emit("sei", { E: [{ EID: 3, RS: 86_400, ...ACTIVE }] }, 0)
        await runFor(2 * MINUTE)
        expect(plain).toBeGreaterThan(0)
        expect(game.attacks[0]).not.toHaveProperty("AAC")
        expect(game.attacks.at(-1)).toMatchObject(RUN)
    })

    test("with permission and a token it activates once and then sends a run", async () => {
        const { bot, game } = await started({ freeSpace: 0, advisor: INACTIVE, tokens: 1, options: mayActivate })
        await runFor(3 * MINUTE)
        expect(sent(bot, "aa")).toEqual([{ AAT: 3 }])
        expect(game.attacks.length).toBeGreaterThan(1)
        for (const cra of game.attacks)
            expect(cra).toMatchObject(RUN)
        const order = bot.sent.map(([cmd]) => cmd)
        expect(order.indexOf("aa")).toBeLessThan(order.indexOf("cra"))
    })

    test("a refused activation is never asked again, and the attacks go plain", async () => {
        const lines = logs()
        const { bot, game } = await started({ freeSpace: 0, advisor: INACTIVE, tokens: 2, options: mayActivate, refuse: cmd => cmd == "aa" ? "NOT_ENOUGH_RESOURCES" : undefined })
        await runFor(10 * MINUTE)
        expect(sent(bot, "aa")).toHaveLength(1)
        expect(game.attacks.length).toBeGreaterThan(1)
        for (const cra of game.attacks)
            expect(cra).not.toHaveProperty("AAC")
        expect(lines.filter(line => line == "berimondAdvisorRefused")).toHaveLength(1)
        expect(lines.filter(line => line == "berimondAdvisorInactive")).toHaveLength(1)
    })

    test.each([["activates nothing", INACTIVE, false], ["logs the attack as a run when the advisor is active", ACTIVE, true]])("a dry run %s", async (_, advisor, run) => {
        const logged = []
        vi.spyOn(console, "log").mockImplementation((key, value) => key == "dryRunAttack" && logged.push(JSON.parse(value)))
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const { bot } = await started({ advisor, tokens: 1, options: { ...mayActivate, dryRun: true } })
        await runFor(2 * MINUTE)
        expect(sent(bot, "aa")).toEqual([])
        expect(logged.length).toBeGreaterThan(0)
        expect("AAC" in logged[0]).toBe(run)
    })

    test("no token goes in the last hour of the event", async () => {
        logs()
        const { bot, game } = await started({ freeSpace: 0, advisor: INACTIVE, tokens: 1, options: mayActivate, eventSeconds: 1800 })
        await runFor(2 * MINUTE)
        expect(sent(bot, "aa")).toEqual([])
        expect(game.attacks.length).toBeGreaterThan(0)
    })

    test("a repeat does not hide that the army settings can't be read", async () => {
        logs()
        vi.spyOn(console, "error").mockImplementation(() => {})
        const { messages, repeat } = await started({ freeSpace: 0, advisor: ACTIVE, options: { ...on, armyMode: "waves", waves: "not a plan" } })
        await runFor(MINUTE)
        const before = lastStatus(messages)
        expect(before.state).toBe("error")
        repeat(2)
        expect(lastStatus(messages)).toEqual(before)
    })

    test("each attack the game repeats counts once, until the event stops", async () => {
        const { messages, repeat, stopEvent } = await started({ freeSpace: 0, advisor: ACTIVE, lords: 1, options: on })
        await runFor(2 * MINUTE)

        repeat(2, { army: false })
        repeat(2)
        repeat(3)
        expect(lastStatus(messages)).toMatchObject({ reasonKey: "statusBerimondAdvisor", params: { tower: "1409:110", number: 3, count: 5, attacks: 3, points: 2446751 } })

        stopEvent()
        await vi.advanceTimersByTimeAsync(0)
        repeat(4)
        expect(lastStatus(messages)).toMatchObject({ reasonKey: "statusBerimondEventOver" })
    })

    describe("the tally of how attacks end", () => {
        /** One commander's attack is on its way and has just landed, or is still marching. */
        const onTheWay = async (options, landed = true) => {
            const world = await started({ freeSpace: 0, advisor: ACTIVE, lords: 1, options: on, ...options })
            while (world.game.attacks.length == 0)
                await vi.advanceTimersByTimeAsync(SECOND)
            await vi.advanceTimersByTimeAsync(SECOND)
            const [march] = world.protocols.movements.filter(m => m.owner.ownerID == world.bot.playerInfo.playerID)
            if (landed)
                await vi.advanceTimersByTimeAsync(march.arrivesAt + 200 - Date.now())
            return { ...world, commander: String(march.lord.lordPosition + 1) }
        }
        const tally = messages => memoryWrites(messages, "results").at(-1)

        test("a hit that raises the points and sends troops home is won, for its commander", async () => {
            const { land, messages, commander } = await onTheWay()
            land({ total: 2446751 + 1430, left: true })
            await runFor(2 * MINUTE)
            expect(tally(messages)).toMatchObject({ total: { landed: 1, won: 1, home: 1 }, commanders: { [commander]: { landed: 1, won: 1, home: 1 } } })
        })

        test("a hit that raises the points is won though nobody is left to come home", async () => {
            const { land, messages } = await onTheWay()
            land({ total: 2446751 + 1430 })
            await runFor(2 * MINUTE)
            expect(tally(messages).total).toEqual({ landed: 1, won: 1, home: 0 })
        })

        test("a hit the game answers with nothing is counted as landed and not won", async () => {
            const { messages } = await onTheWay()
            await runFor(2 * MINUTE)
            expect(tally(messages).total).toEqual({ landed: 1, won: 0, home: 0 })
        })

        test("an attack the player cancels on its way is not counted", async () => {
            const { land, messages } = await onTheWay({}, false)
            land({ left: true, cmd: "mcm" })
            await runFor(4 * MINUTE)
            expect(tally(messages)).toBeNull()
        })

        test("why the game stopped a run is counted, for Berimond's advisor and not for messages from before the login", async () => {
            const { bot, messages } = await onTheWay()
            bot.xtHandler.emit("sne", { MSG: [[1, 120, "3+0+4", "", -1, 0, 0, 0, 0], [2, 120, "1+0+4", "", -1, 0, 0, 0, 0], [3, 120, "3+0+1", "", -1, 9000, 0, 0, 0]] }, 0)
            await runFor(2 * MINUTE)
            expect(tally(messages).stops).toEqual({ 4: 1 })
        })

        test("the game's own wins and defeats are kept beside it", async () => {
            const { messages } = await onTheWay()
            await runFor(8 * MINUTE)
            expect(tally(messages).game).toMatchObject({ wins: 5, defeats: 3, unsent: 2, unitsLost: 174 })
        })

        test.each([["goes on after a restart in the same event", 3_600_000, 8], ["starts again with a new event", -1, 1]])("%s", async (_, endsIn, landed) => {
            const before = { since: 1, total: { landed: 7, won: 2, home: 2 }, commanders: {}, stops: {} }
            const { messages } = await onTheWay({ memory: { eventEndsAt: 1_800_000_000_000 + endsIn, dropped: [], results: before } })
            await runFor(2 * MINUTE)
            expect(tally(messages).total.landed).toBe(landed)
        })
    })
})
