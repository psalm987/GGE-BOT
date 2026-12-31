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
            ClientCommands: { getAreaInfo: async () => ({ areaInfo: [target] }) },
            withCastleData: callback => callback(), refreshCastles: async () => { }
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

const castleReply = (food, troops) => ({ C: [{ KID: 0, AI: [{ AID: 1, F: food, AC: [[5, troops]] }] }] })
const reply = (bot, cmd, obj, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, obj, result), 5)

test("a castle refresh keeps the plugins listening to that castle", () => {
    const bot = load()
    const { castles } = bot.require("protocols.js")
    bot.xtHandler.emit("dcl", castleReply(1, 1), 0)
    let updates = 0
    castles[0].on("resourceUpdate", () => updates++)
    bot.xtHandler.emit("dcl", castleReply(2, 2), 0)
    bot.xtHandler.emit("dcl", castleReply(3, 3), 0)
    assert.equal(castles[0].food, 3)
    assert.equal(updates, 2)
})

test("troops are refreshed before an attack when stale, and only then", async () => {
    const bot = load({ plugins: fastAttacks })
    const { waitToAttack } = bot.require("plugins/attack/attack.js")
    const { castles } = bot.require("protocols.js")
    bot.ggeBot.onSend = cmd => cmd == "dcl" && reply(bot, "dcl", castleReply(1, 900))
    const seen = []
    const attack = () => waitToAttack(async () => (seen.push(castles[0].unitInventory[0].amount), {}))
    await Promise.all([attack(), attack()])
    assert.deepEqual(seen, [900, 900])
    assert.equal(bot.sent.filter(e => e.cmd == "dcl").length, 1)
})

test("a refresh never lands in the middle of an attack", async () => {
    const bot = load({ plugins: fastAttacks })
    const { waitToAttack } = bot.require("plugins/attack/attack.js")
    const { refreshCastles } = bot.require("protocols.js")
    bot.ggeBot.onSend = cmd => cmd == "dcl" && reply(bot, "dcl", castleReply(1, 1))
    let refresh, during
    await waitToAttack(async () => {
        const before = bot.sent.length
        refresh = refreshCastles(0)
        await sleep(40)
        during = bot.sent.length - before
        return {}
    })
    await refresh
    assert.equal(during, 0)
    assert.equal(bot.sent.length, 2)
})

test("a plugin out of troops retries when an army returns to its castle", async () => {
    const bot = load()
    const { waitForTroops } = bot.require("plugins/commander.js")
    const { movementEvents } = bot.require("protocols.js")
    let woke = false
    waitForTroops({ id: 1, kingdomID: 0 }).then(() => woke = true)
    movementEvents.listeners("return").at(-1)({ kingdomID: 0, targetAttack: { extraData: [2] } })
    await sleep(1)
    assert.equal(woke, false)
    movementEvents.listeners("return").at(-1)({ kingdomID: 0, targetAttack: { extraData: [1] } })
    await sleep(1)
    assert.equal(woke, true)
})

test("paced actions from different plugins are spaced out and survive a failure", async () => {
    const { paced } = load().require("plugins/pacedActions.js")
    const at = []
    const act = fail => paced(async () => { at.push(Date.now()); if (fail) throw new Error("x") }).catch(() => { })
    await Promise.all([act(true), act(), act()])
    assert.ok(at[1] - at[0] >= 990 && at[2] - at[1] >= 990, `${at.map(t => t - at[0])}`)
})

test("feasting stops at the first refusal and only spends food the server took", async () => {
    const paced = action => action()
    const bot = load({ plugins: { feast: { feastFoodReduction: "100", minimumFood: "100" } }, stubs: { pacedActions: { paced } } })
    bot.require("plugins/feast.js")
    const { castles } = bot.require("protocols.js")
    let feasts = 0
    bot.ggeBot.onSend = cmd => cmd == "dcl" ? reply(bot, "dcl", castleReply(1000, 1)) : reply(bot, "bfs", {}, feasts++ ? 95 : 0)
    bot.xtHandler.emit("dcl", castleReply(1000, 1), 0)
    Object.assign(castles[0], { areaInfo: { type: 0 }, getProductionData: { deltaFood: 9, FoodConsumptionRate: 0, foodConsumptionReductionPercentage: 1 } })
    const interval = global.setInterval
    global.setInterval = () => { }
    bot.ggeBot.events.emit("load")
    global.setInterval = interval
    await sleep(80)
    assert.equal(feasts, 2)
    assert.equal(castles[0].food, 900)
})

test("Nomads and Khan settle on one difficulty for the event they share", async () => {
    const stubs = { "eventAutoScalingDifficulties.json": [{ eventID: 72, difficultyTypeID: 1, difficultyID: 11 }, { eventID: 72, difficultyTypeID: 5, difficultyID: 15 }] }
    const bot = load({ stubs })
    const { selectDifficulty } = bot.require("plugins/attack/eventDifficulty.js")
    bot.ggeBot.onSend = cmd => reply(bot, cmd, {})
    const event = { EID: 72, EDID: -1 }
    assert.deepEqual(await Promise.all([selectDifficulty(event, "1"), selectDifficulty(event, "5")]), [11, 11])
    assert.deepEqual(bot.sent.map(e => e.body.EDID), [11])
    assert.equal(await selectDifficulty({ EID: 72, EDID: -1 }, "5"), 15)
    assert.equal(await selectDifficulty({ EID: 72, EDID: 12 }, "5"), 12)
})

const stormSetup = (homeCastles, options = {}) => {
    const paced = action => action()
    const bot = load({ plugins: { attackStormForts: options }, stubs: { pacedActions: { paced } } })
    const { castles, unlockInfoList, AreaType } = bot.require("protocols.js")
    const { sendStormResources } = bot.require("plugins/resourceSendStorm.js")
    const castle = (id, kingdomID, type, wood, stone) => ({
        id, kingdomID, areaInfo: { type }, wood, stone, emit() { },
        getProductionData: { maxAmountWood: 1000, maxAmountStone: 1000 }
    })
    const storm = castle(9, 4, AreaType.externalKingdom, 500.7, 300)
    castles.push(...homeCastles.map(([kingdomID, wood, stone]) =>
        castle(kingdomID + 1, kingdomID, kingdomID ? AreaType.externalKingdom : AreaType.mainCastle, wood, stone)), storm)
    unlockInfoList.push({ kingdomID: 4, isUnlocked: true })
    bot.ggeBot.onSend = (cmd, { TKID }) => cmd == "dcl" ?
        reply(bot, "dcl", { C: [] }) :
        reply(bot, "kgt", { kpi: {} }, TKID == options.refuse ? 95 : 0)
    return { storm, sendStormResources, transfers: () => bot.sent.filter(e => e.cmd == "kgt").map(e => e.body) }
}

test("Storm resources go to a castle with room, in whole amounts", async () => {
    const { storm, sendStormResources, transfers } = stormSetup([[0, 1200, 900.4]])
    await sendStormResources()
    assert.deepEqual(transfers(), [{ SCID: 9, SKID: 4, TKID: 0, G: [["S", 99]] }])
    assert.equal(storm.wood, 500.7)
    assert.equal(storm.stone, 201)
})

test("the Storm reserve is never sent", async () => {
    const { sendStormResources, transfers } = stormSetup([[0, 0, 0], [1, 0, 0]], { resourceSendReserve: "200" })
    await sendStormResources()
    assert.deepEqual(transfers().map(e => [e.TKID, e.G]), [[0, [["W", 300], ["S", 100]]]])
})

test("a refused transfer keeps the stock for the next castle", async () => {
    const { sendStormResources, transfers } = stormSetup([[0, 0, 0], [1, 0, 0]], { refuse: 0 })
    await sendStormResources()
    assert.deepEqual(transfers().map(e => [e.TKID, e.G]), [[0, [["W", 500], ["S", 300]]], [1, [["W", 500], ["S", 300]]]])
})

test("overlapping Storm runs send each transfer once", async () => {
    const { sendStormResources, transfers } = stormSetup([[0, 0, 0]])
    await Promise.all([sendStormResources(), sendStormResources()])
    assert.equal(transfers().length, 1)
})

test("nothing is sent when the Storm reserve is not a number", async () => {
    const { sendStormResources, transfers } = stormSetup([[0, 0, 0]], { resourceSendReserve: "10,000" })
    await sendStormResources()
    assert.equal(transfers().length, 0)
})
