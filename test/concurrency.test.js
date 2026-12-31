const { test } = require("node:test")
const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const path = require("node:path")
const { load, sleep } = require("./harness.js")

const fastAttacks = { attack: { attackDelaySeconds: "0.2", attackDelayRandomizationSeconds: "0.1" } }
const lord = { C: [{ ID: 7, VIS: 0 }, { ID: 8, VIS: 1 }] }

test("a failed attack is followed by a delay that grows until an attack succeeds", async () => {
    const { waitToAttack } = load({ plugins: fastAttacks }).require("plugins/attack/attack.js")
    const at = []
    const attack = error => waitToAttack(async () => {
        at.push(Date.now())
        if (error) throw error
        return {}
    }).catch(() => { })
    await Promise.all([attack("MISSING_UNITS"), attack("MISSING_UNITS"), attack(), attack()])
    const gaps = at.slice(1).map((time, i) => time - at[i])
    assert.ok(gaps[0] >= 195, `gaps ${gaps}`)
    assert.ok(gaps[1] > gaps[0] * 1.3, `gaps ${gaps}`)
    assert.ok(gaps[2] < 350, `gaps ${gaps}`)
})

test("running out of troops does not delay other plugins", async () => {
    const { waitToAttack } = load({ plugins: fastAttacks }).require("plugins/attack/attack.js")
    const start = Date.now()
    const empty = waitToAttack(async () => { throw "NO_MORE_TROOPS" }).catch(() => { })
    await Promise.all([empty, waitToAttack(async () => ({}))])
    assert.ok(Date.now() - start < 150)
})

test("attacks wait at the daily limit and resume when the counter resets", async () => {
    const bot = load({ plugins: { attack: { ...fastAttacks.attack, attackLimit: "10" } } })
    const { waitToAttack } = bot.require("plugins/attack/attack.js")
    bot.xtHandler.emit("gai", { AC: 10 })
    let attacked = false
    const pending = waitToAttack(async () => attacked = true)
    pending.catch(() => { })
    await sleep(50)
    assert.equal(attacked, false)
    bot.xtHandler.emit("gai", { AC: 0 })
    await pending
    assert.equal(attacked, true)
})

test("a commander the server reports as busy is not handed to another plugin", async () => {
    const bot = load()
    const commander = bot.require("plugins/commander.js")
    bot.xtHandler.emit("gli", { C: [{ ID: 7, VIS: 0 }] }, 0)
    await commander.waitForCommanderAvailable("1-99")
    let handedOver = false
    commander.waitForCommanderAvailable("1-99").then(() => handedOver = true)
    commander.releaseAfterFailedAttack(7, "LORD_IS_USED")
    await sleep(5)
    assert.equal(handedOver, false)
    commander.releaseAfterFailedAttack(7, "TIMED_OUT")
    await sleep(5)
    assert.equal(handedOver, true)
})

test("the baron loop leaves the event loop running when no target can be hit", () => {
    const script = `
        console.debug = console.info = () => {}
        const { load } = require("./harness.js")
        const target = { type: 2, x: 101, y: 101, extraData: [0, 5, 3600, 0], timeSinceRequest: Date.now() }
        const castle = { kingdomID: 0, id: 1, areaInfo: { type: 1, x: 100, y: 100 }, unitInventory: [] }
        const EventEmitter = require("node:events")
        const protocols = {
            castles: [castle], resources: {}, movementEvents: new EventEmitter(),
            movements: [{ kingdomID: 0, targetAttack: { type: 2, x: 101, y: 101 }, sourceAttack: {} }],
            AreaType: { mainCastle: 1, externalKingdom: 12 }, KingdomID: { greatEmpire: 0 },
            ClassTypes: { Lord: class { constructor(e) { this.lordID = e.ID; this.lordPosition = e.VIS } getEffects() { return {} } } },
            ClientCommands: { getAreaInfo: async () => ({ areaInfo: [target] }) }
        }
        const bot = load({ stubs: { protocols }, plugins: { attack: {} } })
        bot.require("plugins/commander.js")
        bot.xtHandler.emit("gli", ${JSON.stringify(lord)}, 0)
        setTimeout(() => { console.log("alive"); process.exit() }, 300)
        bot.require("plugins/attack/sharedBarronAttackLogic.js")(2, 0, { useTimeSkips: true }, 81)`
    const output = execFileSync(process.execPath, ["-e", script], { cwd: __dirname, timeout: 4000, encoding: "utf8" })
    assert.match(output, /alive/)
})

test("tripping the safety stop closes the socket and blocks every later send", async () => {
    const bot = load({ fakeGgeBot: false })
    const { waitForResult, sendXT, xtHandler } = bot.require("ggeBot.js")
    const exit = process.exit
    let exited = false
    process.exit = () => { exited = true }
    try {
        for (let i = 0; i < 8; i++) {
            const reply = waitForResult("cra", 1000)
            xtHandler.emit("cra", {}, 101)
            await reply
        }
        sendXT("cra", "{}")
        await sleep(300)
    } finally { process.exit = exit }
    assert.equal(bot.socket.closed, true)
    assert.equal(bot.socket.sent.filter(e => e.includes("%cra%")).length, 0)
    assert.equal(exited, false)
})

const area = (x, y, cooldown = 0) => [27, x, y, 0, 0, cooldown]

test("an ssi failure is attributed only to the request that caused it", async () => {
    const bot = load()
    const { ClientCommands } = bot.require("protocols.js")
    bot.ggeBot.onSend = (cmd, { TX, TY, KID }) => setTimeout(() => TX == 1 ?
        bot.xtHandler.emit("ssi", {}, 95) :
        bot.xtHandler.emit("ssi", { TX, TY, gaa: { KID, AI: [area(TX, TY)], uap: {} } }, 0), 10)
    const [bad, good] = await Promise.all([ClientCommands.preSpyInfo(1, 1, 0, false), ClientCommands.preSpyInfo(2, 2, 0, false)])
    assert.equal(bad.result, 95)
    assert.equal(good.result, 0)
})

test("concurrent skips of one target spend one skip and other targets keep their own reply", async () => {
    const bot = load({ plugins: { skips: { "30Minute": true } } })
    const { resources, ClassTypes } = bot.require("protocols.js")
    const { skipTargetCooldown } = bot.require("plugins/skips.js")
    resources["30MinSkip"] = 50
    bot.ggeBot.onSend = (cmd, { X, Y }) => setTimeout(() => bot.xtHandler.emit("msd", { AI: area(X, Y) }, 0), 10)
    const a = new ClassTypes.GAAAreaInfo(area(1, 1, 1700)), b = new ClassTypes.GAAAreaInfo(area(2, 2, 1700))
    await Promise.all([skipTargetCooldown(a, 0), skipTargetCooldown(a, 0), skipTargetCooldown(b, 0)])
    assert.deepEqual(bot.sent.map(e => e.body.X), [1, 2])
    assert.equal(a.extraData[2], 0)
    assert.equal(b.extraData[2], 0)
})

test("no skip is spent on a cooldown that has already run out", async () => {
    const bot = load({ plugins: { skips: { "30Minute": true } } })
    const { resources, ClassTypes } = bot.require("protocols.js")
    const { skipTargetCooldown } = bot.require("plugins/skips.js")
    resources["30MinSkip"] = 50
    const target = new ClassTypes.GAAAreaInfo(area(1, 1, 60))
    target.timeSinceRequest -= 61_000
    await skipTargetCooldown(target, 0)
    assert.equal(bot.sent.length, 0)
})

test("plugins scanning the same area at once share one request", async () => {
    const bot = load()
    const { ClientCommands } = bot.require("protocols.js")
    bot.ggeBot.onSend = () => setTimeout(() => bot.xtHandler.emit("gaa", { KID: 0, uap: {}, AI: [area(5, 5)] }, 0), 10)
    const scan = () => ClientCommands.getAreaInfo(0, 0, 0, 50, 50)
    const results = await Promise.all([scan(), scan(), scan()])
    assert.equal(bot.sent.length, 1)
    assert.deepEqual(results.map(e => e.areaInfo.length), [1, 1, 1])
    await ClientCommands.getAreaInfo(0, 0, 0, 90, 90)
    assert.equal(bot.sent.length, 2)
})

test("an empty map area returns no objects instead of timing out", async () => {
    const bot = load()
    const { ClientCommands } = bot.require("protocols.js")
    bot.ggeBot.onSend = () => setTimeout(() => bot.xtHandler.emit("gaa", { KID: 4, uap: {}, AI: [] }, 0), 10)
    const result = await Promise.race([ClientCommands.getAreaInfo(4, 0, 0, 50, 50), sleep(500)])
    assert.deepEqual(result?.areaInfo, [])
})

test("the Discord refresher rechecks a few areas per tick and works through all of them", async () => {
    const asked = []
    const protocols = { ClientCommands: { preSpyInfo: async x => (asked.push(x), { result: 0 }) } }
    const createRefresher = load({ stubs: { protocols } }).require("plugins/discord/refreshAreas.js")
    const refresh = createRefresher(() => 4)
    const areas = Array.from({ length: 6 }, (_, x) => ({ x, y: 0, timeSinceRequest: x }))
    await refresh(areas)
    assert.equal(asked.length, 2)
    await refresh(areas)
    await refresh(areas)
    assert.deepEqual(asked, [0, 1, 2, 3, 4, 5])
})

test("waiting for the next target never becomes a busy loop", () => {
    const { pollDelay } = load().require("plugins/attack/attack.js")
    assert.equal(pollDelay(0), 5000)
    assert.equal(pollDelay(Infinity), 300_000)
})
