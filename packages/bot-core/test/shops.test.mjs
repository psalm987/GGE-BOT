import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { StoreBuyResult, StoreShop } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const capture = require("./fixtures/protocol/shops-20261209.json")
const live = require("./fixtures/protocol/shops-20270102.json")
const { nomad_khan_buy_khan_tablet_tab: khanBuy, nomad_khan_buy_khan_medal_tab: medalBuy } = live

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const NOW = Date.parse("2026-12-09T08:00:00Z")
const DAY = 86_400
const CASTLE = capture.blacksmith_open.send.payload.CID
const GOLD_TO_SILVER = 3021, LADDER = 28, RAM = 32, BREW = 2031, SAMURAI_TOKEN = 3307, SAMURAI_HORN = 3308, GOLD_DECO = 2471
const SCEAT_BOX = 4001, CHARMS = 4002, DUCAT_BOX = 4003, RUBY_BOX = 4004, SILVER_CAT = 4005, GOLD_STOCKED = 4006, KHAN_TABLET = 3195, KHAN_COINS = 3204, KHAN_MEDAL = 3298, RUBY_OR_GOLD = 4007

const packages = [
    { packageID: "3021", packageType: "currency", costGoldToken: "1", addSilverToken: "2", minLevel: 20, maxLevel: "99", sortOrder: "5" },
    { packageID: String(GOLD_DECO), costGoldToken: "75000", buildingID: "1989", buildingAmount: "1", sortOrder: "6" },
    { packageID: String(GOLD_STOCKED), costGoldToken: "10", stock: "3", sortOrder: "7" },
    { packageID: String(LADDER), unitID: "614", unitAmount: "5", packagePriceC1: "220", maxBuyPerClick: "10" },
    { packageID: String(RAM), unitID: "611", unitAmount: "1", packagePriceC1: "430" },
    { packageID: String(BREW), packagePriceC2: "8000", addSaleDaysLuckyWheelTicket: "1" },
    { packageID: String(DUCAT_BOX), costImperialDucat: "100", lootBox: "33+1", sortOrder: "1" },
    { packageID: String(CHARMS), costXmasLTPEToken: "20", unitID: "900", unitAmount: "10", sortOrder: "2" },
    { packageID: String(SILVER_CAT), costSilverToken: "5000", addDecoCatalyst70: "1", sortOrder: "3" },
    { packageID: String(SCEAT_BOX), costSceatToken: "50", stock: "3", sortOrder: "4" },
    { packageID: String(RUBY_BOX), packagePriceC2: "15000", lootBox: "33+1", sortOrder: "8" },
    { packageID: String(SAMURAI_TOKEN), costSamuraiToken: "100", addResourceVillageToken: "1", stock: "15" },
    { packageID: String(SAMURAI_HORN), costSamuraiToken: "250" },
    { packageID: String(KHAN_TABLET), costKhanTablet: "40" },
    { packageID: String(KHAN_COINS), costKhanTablet: "1", amountC1: "150", maxBuyPerClick: "100000" },
    { packageID: String(KHAN_MEDAL), costKhanMedal: "7", addKhanTablet: "1" },
    { packageID: String(RUBY_OR_GOLD), packagePriceC2: "500", costGoldToken: "10", sortOrder: "9" },
]
const events = [{ eventID: "80", packageIDs: `${SAMURAI_TOKEN}+${SAMURAI_HORN}+` }, { eventID: "116" }, { eventID: "94" }]
const currencies = [["35", "GTO", "GoldToken"], ["36", "STO", "SilverToken"], ["15", "STP", "SceatToken"], ["51", "XST", "XmasLTPEToken"], ["7", "ST", "SamuraiToken"], ["64", "IDCT", "ImperialDucat"], ["1", "KT", "KhanTablet"], ["10", "KM", "KhanMedal"]]
    .map(([currencyID, JSONKey, Name]) => ({ currencyID, JSONKey, Name }))
const currencyCaps = [{ currencyID: "15", softCap: "99999", hardCap: "125000" }, { currencyID: "64", softCap: "2000", hardCap: "5000" }, { currencyID: "1", softCap: "500", hideClientCapDisplay: "1" }]

const ARMOURER = { EID: 27, RS: 3 * DAY, PIDS: [LADDER, RAM, BREW] }
const BLACKSMITH = { EID: 116, RS: 6 * DAY, PIDS: [GOLD_TO_SILVER, GOLD_DECO, GOLD_STOCKED, DUCAT_BOX, CHARMS, SILVER_CAT, SCEAT_BOX, RUBY_BOX].join(",") }
const BALANCES = [["GTO", 132_188], ["STO", 89_507], ["STP", 6279], ["XST", 200], ["IDCT", 0]]

async function game({ sei = [BLACKSMITH], balances = BALANCES, coins = 50_000, rubies = 203_255, castle = true, onBuy = () => 0, onHire = () => 0, join = 0, offers, asks, level, bought = capture.blacksmith_buy_gold_tab } = {}) {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const bot = fakeBot()
    Object.assign(bot.playerInfo, level)
    const raw = []
    const reply = (cmd, body, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), 100)
    bot.sendXT = async (cmd, params) => {
        raw.push([cmd, params])
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        if (cmd == "jca")
            reply("jaa", { KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {} }, join)
        if (cmd == "gbc")
            reply("gbc", capture.blacksmith_open.reply.payload)
        if (cmd == "sbp" && onBuy(p) === 0) {
            for (const push of bought.pushes)
                reply(push.cmd, push.payload)
            reply("sbp", bought.reply.payload)
        } else if (cmd == "sbp" && onBuy(p) !== undefined)
            reply("sbp", {}, onBuy(p))
        if (cmd == "ovs" && onHire() !== undefined)
            reply("ovs", onHire() === 0 ? capture.kings_market_extend_food_overseer.reply.payload : {}, onHire())
        const hired = Object.values(live).find(frames => frames.ask?.cmd == cmd)
        if (hired)
            p.CC2T === asks ? reply(cmd, hired.reply.payload) : reply(cmd, { ...p, CC2T: asks }, 440)
    }
    const extra = { ...(offers && { "./overseersProtocol.js": { readOffers: async () => offers } }) }
    const { mod } = loadModule("shops.js", { bot, items: { packages, events, currencies, currencyCaps }, extra })
    const protocols = require("../protocols.js")
    bot.events.emit("load")
    if (castle)
        bot.xtHandler.emit("gcl", { C: [{ KID: 0, AI: [{ AI: [1, 100, 100, CASTLE, 0, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
    if (coins !== null)
        bot.xtHandler.emit("gcu", { C1: coins, C2: rubies }, 0)
    bot.xtHandler.emit("sce", balances, 0)
    bot.xtHandler.emit("sei", { E: sei }, 0)
    await vi.advanceTimersByTimeAsync(0)
    const settle = async promise => {
        await vi.advanceTimersByTimeAsync(60_000)
        return promise
    }
    return { bot, mod, raw, protocols, settle, sentOf: cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p) }
}

describe("reading a shop", () => {
    test.each(["blacksmith", "armourer", "nomadKhan", "samurai", "kingsMarket"])("%s reads as a StoreShop of @gge/contracts and sends nothing", async id => {
        const { mod, bot } = await game({ sei: [ARMOURER, BLACKSMITH, { EID: 80, RS: DAY }, { EID: 94, RS: DAY, PIDS: [KHAN_TABLET] }] })
        const shop = await mod.readShop(id)
        expect(StoreShop.safeParse(shop).error).toBeUndefined()
        expect(shop.id).toBe(id)
        expect(bot.sent).toEqual([])
    })

    test("the Master Blacksmith has a tab for each currency its event prices a package in, Sceat, gold and silver first, each with its balance and the cap the window shows", async () => {
        const { mod } = await game()
        const shop = await mod.readShop("blacksmith")
        expect(shop.endsAt).toBe(NOW + 6 * DAY * 1000)
        expect(shop.tabs.map(t => [t.id, t.balance, t.cap])).toEqual([
            ["sceatToken", 6279, 99_999],
            ["goldToken", 132_188, undefined],
            ["silverToken", 89_507, undefined],
            ["imperialDucat", 0, 2000],
            ["xmasLTPEToken", 200, undefined],
            ["rubies", 203_255, undefined],
        ])
    })

    test("the gold tab lists every gold package of the event in the game's order, and is the only tab the Store buys from", async () => {
        const { mod } = await game()
        const { tabs } = await mod.readShop("blacksmith")
        expect(tabs.find(t => t.id == "goldToken")).toEqual({
            id: "goldToken", balance: 132_188, canBuy: true,
            items: [
                { pid: GOLD_TO_SILVER, amount: 2, price: 1, maxPerClick: 1000 },
                { pid: GOLD_DECO, amount: 1, price: 75_000, maxPerClick: 1000 },
                { pid: GOLD_STOCKED, amount: 1, price: 10, maxPerClick: 1000, stock: 3 },
            ],
        })
        expect(tabs.filter(t => t.id != "goldToken").every(t => !t.canBuy && t.reason == "unconfirmed")).toBe(true)
    })

    test("a package the game hides from the player's level is not listed", async () => {
        const { mod } = await game({ level: { playerLevel: 15, legendLevel: 0 } })
        const gold = (await mod.readShop("blacksmith")).tabs.find(t => t.id == "goldToken")
        expect(gold.items.map(item => item.pid)).toEqual([GOLD_DECO, GOLD_STOCKED])
    })

    test("a shop whose event is not running is closed, with no tabs", async () => {
        const { mod } = await game({ sei: [] })
        expect(await mod.readShop("blacksmith")).toEqual({ id: "blacksmith", tabs: [], services: [], reason: "closed" })
        expect(await mod.readShop("armourer")).toEqual({ id: "armourer", tabs: [], services: [], reason: "closed" })
    })

    test("the Armourer splits its event's packages into a coin tab and a ruby tab by price", async () => {
        const { mod } = await game({ sei: [ARMOURER] })
        expect(await mod.readShop("armourer")).toEqual({
            id: "armourer", services: [], endsAt: NOW + 3 * DAY * 1000,
            tabs: [
                { id: "coins", balance: 50_000, canBuy: true, items: [{ pid: LADDER, amount: 5, price: 220, maxPerClick: 10, unit: 614 }, { pid: RAM, amount: 1, price: 430, maxPerClick: 1000, unit: 611 }] },
                { id: "rubies", balance: 203_255, canBuy: false, reason: "unconfirmed", items: [{ pid: BREW, amount: 1, price: 8000, maxPerClick: 1000 }] },
            ],
        })
    })

    test("the Samurai shop lists the packages of its event's row", async () => {
        const { mod } = await game({ sei: [{ EID: 80, RS: DAY }], balances: [["ST", 900]] })
        expect((await mod.readShop("samurai")).tabs).toEqual([{
            id: "samuraiToken", balance: 900, canBuy: false, reason: "unconfirmed",
            items: [{ pid: SAMURAI_TOKEN, amount: 1, price: 100, maxPerClick: 1000, stock: 15 }, { pid: SAMURAI_HORN, amount: 1, price: 250, maxPerClick: 1000 }],
        }])
    })

    test("the Nomad and Khan shop lists its event's packages by currency, and shows no cap the game hides", async () => {
        const { mod } = await game({ sei: [{ EID: 94, RS: DAY, PIDS: [KHAN_TABLET] }], balances: [["KT", 70]] })
        expect((await mod.readShop("nomadKhan")).tabs).toEqual([
            { id: "khanTablet", balance: 70, canBuy: true, items: [{ pid: KHAN_TABLET, amount: 1, price: 40, maxPerClick: 1000 }] },
        ])
    })

    test("the King's Market lists its nine services, and no price before the game told which run", async () => {
        const { mod } = await game()
        const { tabs, services } = await mod.readShop("kingsMarket")
        expect(tabs).toEqual([])
        expect(services.map(s => s.service)).toEqual(["marauder", "food", "stone", "wood", "mead", "beef", "honey", "taxCollector", "drillInstructor"])
        expect(services.find(s => s.service == "food")).toEqual({ service: "food", canBuy: false, reason: "priceUnknown" })
        expect(services.every(s => !s.canBuy && s.reason == "priceUnknown")).toBe(true)
    })

    test("a running food overseer shows its time left, counted down from the game's last list", async () => {
        const { mod, bot } = await game({ offers: new Map([["food", { price: 157, seconds: 7 * DAY, discount: 75 }]]) })
        bot.xtHandler.emit("boi", capture.kings_market_extend_food_overseer.reply.payload.boi, 0)
        await vi.advanceTimersByTimeAsync(10_000)
        const food = (await mod.readShop("kingsMarket")).services.find(s => s.service == "food")
        expect(food).toEqual({ service: "food", canBuy: true, price: 157, durationDays: 7, runningSeconds: 6_635_629 - 10 })
    })

    test("an id the table does not have reads as nothing", async () => {
        const { mod } = await game()
        expect(await mod.readShop("bazaar")).toBeUndefined()
    })
})

describe("buying a package", () => {
    const gold = (mod, quantity = 1, price = 1, pid = GOLD_TO_SILVER) => mod.buy("blacksmith", "goldToken", pid, quantity, price)

    test("one pack on the gold tab sends the captured requests, byte for byte", async () => {
        const { mod, raw, settle } = await game()
        const result = await settle(gold(mod))
        expect(raw.filter(([cmd]) => cmd != "jca")).toEqual([
            ["gbc", JSON.stringify(capture.blacksmith_open.send.payload)],
            ["sbp", JSON.stringify(capture.blacksmith_buy_gold_tab.send.payload)],
        ])
        expect(raw[0]).toEqual(["jca", expect.stringContaining(String(CASTLE))])
        expect(result).toEqual({ ok: true, balanceAfter: 132_187 })
        expect(StoreBuyResult.safeParse(result).error).toBeUndefined()
    })

    test("the purchase takes the coins and rubies of the reply and the balances the game pushed", async () => {
        const { mod, protocols, settle } = await game()
        await settle(gold(mod))
        expect([protocols.resources.goldToken, protocols.resources.silverToken, protocols.resources.coins, protocols.resources.rubies]).toEqual([132_187, 89_509, 1_000_000, 200_000])
    })

    test("one pack on the Khan tablet tab sends the captured purchase, byte for byte, and takes the balances of the reply", async () => {
        const { mod, raw, protocols, settle } = await game({ sei: [{ EID: 94, RS: DAY, PIDS: String(KHAN_COINS) }], balances: [["KT", 514_633]], bought: khanBuy })
        const result = await settle(mod.buy("nomadKhan", "khanTablet", KHAN_COINS, 1, 1))
        expect(raw.filter(([cmd]) => cmd == "sbp")).toEqual([["sbp", JSON.stringify(khanBuy.send.payload)]])
        expect(result).toEqual({ ok: true, balanceAfter: 514_632 })
        expect(protocols.resources.coins).toBe(1_000_150)
    })

    test("one Khan tablet for 7 Khan medals sends the captured purchase and answers with the medals left", async () => {
        const { mod, raw, settle } = await game({ sei: [{ EID: 94, RS: DAY, PIDS: String(KHAN_MEDAL) }], balances: [["KM", 4294]], bought: medalBuy })
        expect(await settle(mod.buy("nomadKhan", "khanMedal", KHAN_MEDAL, 1, 7))).toEqual({ ok: true, balanceAfter: 4287 })
        expect(raw.filter(([cmd]) => cmd == "sbp")).toEqual([["sbp", JSON.stringify(medalBuy.send.payload)]])
    })

    test("the Armourer's coin tab buys through the Store with the Armourer's event", async () => {
        const { mod, sentOf, settle } = await game({ sei: [ARMOURER] })
        expect((await settle(mod.buy("armourer", "coins", LADDER, 3, 220))).ok).toBe(true)
        expect(sentOf("sbp")).toEqual([{ PID: LADDER, BT: 0, TID: 27, AMT: 3, KID: 0, AID: -1, PC2: -1, BA: 0, PWR: 0, _PO: -1 }])
    })

    test.each([
        ["unknown", "an unknown shop", {}, mod => mod.buy("bazaar", "goldToken", GOLD_TO_SILVER, 1, 1)],
        ["unknown", "the King's Market, which has no tabs", {}, mod => mod.buy("kingsMarket", "rubies", BREW, 1, 8000)],
        ["unconfirmed", "the silver tab, which no purchase has confirmed", {}, mod => mod.buy("blacksmith", "silverToken", SILVER_CAT, 1, 5000)],
        ["unconfirmed", "a tab the shop doesn't have", {}, mod => mod.buy("blacksmith", "bronzeToken", GOLD_TO_SILVER, 1, 1)],
        ["unconfirmed", "the Wintertide charm tab while its event runs", {}, mod => mod.buy("blacksmith", "xmasLTPEToken", CHARMS, 1, 20)],
        ["unconfirmed", "the Armourer's ruby tab", { sei: [ARMOURER] }, mod => mod.buy("armourer", "rubies", BREW, 1, 8000)],
        ["unconfirmed", "the Samurai shop", { sei: [{ EID: 80, RS: DAY }], balances: [["ST", 900]] }, mod => mod.buy("samurai", "main", SAMURAI_HORN, 1, 250)],
        ["closed", "the Armourer with its event over", { sei: [] }, mod => mod.buy("armourer", "coins", LADDER, 1, 220)],
        ["closed", "the Master Blacksmith with its event over", { sei: [] }, mod => gold(mod)],
        ["notSold", "a gold package the event doesn't list", { sei: [{ ...BLACKSMITH, PIDS: String(GOLD_TO_SILVER) }] }, mod => gold(mod, 1, 75_000, GOLD_DECO)],
        ["notSold", "a gold package the game hides from the player's level", { level: { playerLevel: 15, legendLevel: 0 } }, mod => gold(mod)],
        ["notSold", "a ruby package on the gold tab", {}, mod => gold(mod, 1, 15_000, RUBY_BOX)],
        ["unconfirmed", "a package the game lists under rubies, bought on the gold tab", { sei: [{ ...BLACKSMITH, PIDS: `${BLACKSMITH.PIDS},${RUBY_OR_GOLD}` }] }, mod => gold(mod, 1, 10, RUBY_OR_GOLD)],
        ["notSold", "a ruby package on the Armourer's coin tab", { sei: [ARMOURER] }, mod => mod.buy("armourer", "coins", BREW, 1, 8000)],
        ["notSold", "a package the Armourer does not list", { sei: [{ ...ARMOURER, PIDS: [RAM] }] }, mod => mod.buy("armourer", "coins", LADDER, 1, 220)],
        ["badQuantity", "no packs", {}, mod => gold(mod, 0)],
        ["badQuantity", "half a pack", {}, mod => gold(mod, 1.5)],
        ["priceMoved", "a price that is not the package's price now", {}, mod => gold(mod, 1, 2)],
        ["overPerClick", "more packs than one purchase allows", { sei: [ARMOURER] }, mod => mod.buy("armourer", "coins", LADDER, 11, 220)],
        ["balanceUnknown", "a balance the game has not sent", { balances: [] }, mod => gold(mod)],
        ["balanceShort", "a cost above the balance", { balances: [["GTO", 4]] }, mod => gold(mod, 5)],
        ["noCastle", "no main castle known", { castle: false }, mod => gold(mod)],
    ])("refuses with %s for %s, and sends nothing", async (reason, _what, setup, attempt) => {
        const { mod, bot, settle } = await game(setup)
        const result = await settle(attempt(mod))
        expect(result).toEqual({ ok: false, reason })
        expect(StoreBuyResult.safeParse(result).error).toBeUndefined()
        expect(bot.sent).toEqual([])
    })

    test("refuses with stockShort for more packs than the package's stock", async () => {
        const { mod, bot } = await game()
        expect(await gold(mod, 4, 10, GOLD_STOCKED)).toEqual({ ok: false, reason: "stockShort" })
        expect(bot.sent).toEqual([])
    })

    test("a balance spent while the shop was opening stops the purchase before it is sent", async () => {
        const { mod, bot, sentOf, settle } = await game({ balances: [["GTO", 5]] })
        const buying = gold(mod, 5)
        await vi.advanceTimersByTimeAsync(300)
        bot.xtHandler.emit("sce", [["GTO", 4]], 0)
        expect(await settle(buying)).toEqual({ ok: false, reason: "balanceShort" })
        expect(sentOf("gbc")).toHaveLength(1)
        expect(sentOf("sbp")).toEqual([])
    })

    test("the game's refusal comes back with its error name", async () => {
        const { mod, settle } = await game({ onBuy: () => 327 })
        expect(await settle(gold(mod))).toEqual({ ok: false, reason: "refused", code: "NOT_ENOUGH_SPECIAL_CURRENCY" })
    })

    test("no reply is reported as noReply, not as a refusal", async () => {
        const { mod, sentOf, settle } = await game({ onBuy: () => undefined })
        expect(await settle(gold(mod))).toEqual({ ok: false, reason: "noReply" })
        expect(sentOf("sbp")).toHaveLength(1)
    })

    test("a castle the game won't let the bot join fails the purchase before the shop opens", async () => {
        const { mod, sentOf, settle } = await game({ join: 1 })
        expect(await settle(gold(mod))).toEqual({ ok: false, reason: "failed", code: "FAILED_TO_SET_CASTLE" })
        expect(sentOf("gbc")).toEqual([])
    })

    test("two purchases at once go through the shop one after the other", async () => {
        const { mod, sentOf, settle } = await game()
        const both = Promise.all([gold(mod), gold(mod)])
        await vi.advanceTimersByTimeAsync(1400)
        expect(sentOf("gbc")).toHaveLength(1)
        expect((await settle(both)).map(r => r.ok)).toEqual([true, true])
        expect(sentOf("sbp")).toHaveLength(2)
    })

    test("no caller can build a request for a read-only row", async () => {
        const { mod } = await game()
        const table = require("../shopTable.js")
        expect(() => mod.orderOf(table.tabOf("blacksmith", "silverToken"), 1690, 1, 0)).toThrow("eventShopsUnconfirmed")
    })
})

describe("hiring a King's Market service", () => {
    const FOOD_OFFER = new Map([["food", { price: 157, seconds: 7 * DAY, discount: 75 }]])

    test("the market shows every service's price once the game listed what runs, and every one of them can be hired", async () => {
        const { mod, bot } = await game()
        bot.xtHandler.emit("boi", { BO: [] }, 0)
        const { services } = await mod.readShop("kingsMarket")
        expect(Object.fromEntries(services.map(s => [s.service, s.price]))).toEqual({
            marauder: 990, food: 625, stone: 625, wood: 625, mead: 625, beef: 4900, honey: 625, taxCollector: 750, drillInstructor: 990,
        })
        expect(services.every(s => s.canBuy)).toBe(true)
    })

    test("the food overseer is refused while the game has not said what runs, and nothing is sent", async () => {
        const { mod, bot, settle } = await game()
        expect(await settle(mod.hire("food", 157))).toEqual({ ok: false, reason: "priceUnknown" })
        expect(bot.sent).toEqual([])
    })

    test("with a price read, extending the food overseer sends the captured request, byte for byte, and takes the new time left", async () => {
        const { mod, raw, settle } = await game({ offers: FOOD_OFFER })
        const result = await settle(mod.hire("food", 157))
        expect(raw).toEqual([["ovs", JSON.stringify(capture.kings_market_extend_food_overseer.send.payload)]])
        expect(result).toEqual({ ok: true, balanceAfter: 203_255 })
        const left = (await mod.readShop("kingsMarket")).services.find(s => s.service == "food").runningSeconds
        expect(6_635_629 - left).toBeGreaterThanOrEqual(50)
        expect(6_635_629 - left).toBeLessThan(60)
    })

    test.each([
        ["unknown", "a service the table does not have", "cook", 157, {}],
        ["priceMoved", "a price that is not the market's price now", "food", 219, { offers: FOOD_OFFER }],
        ["balanceUnknown", "a ruby count the game has not sent", "food", 157, { offers: FOOD_OFFER, coins: null }],
        ["balanceShort", "a price above the rubies", "food", 157, { offers: FOOD_OFFER, rubies: 156 }],
    ])("refuses with %s for %s, and sends nothing", async (reason, _what, service, price, setup) => {
        const { mod, bot, settle } = await game(setup)
        expect(await settle(mod.hire(service, price))).toEqual({ ok: false, reason })
        expect(bot.sent).toEqual([])
    })

    test.each([
        ["marauder", live.hire_marauder], ["taxCollector", live.hire_tax_collector], ["drillInstructor", live.hire_drill_instructor],
    ])("hiring the %s accepts the price the game asks to confirm, with the two captured requests byte for byte", async (id, frames) => {
        const price = frames.confirm.payload.CC2T
        const { mod, raw, settle } = await game({ offers: new Map([[id, { price, seconds: 7 * DAY }]]), asks: price })
        expect(await settle(mod.hire(id, price))).toMatchObject({ ok: true })
        expect(raw).toEqual([frames.ask, frames.send].map(({ cmd, payload }) => [cmd, JSON.stringify(payload)]))
        expect((await mod.readShop("kingsMarket")).services.find(s => s.service == id).runningSeconds).toBeGreaterThan(604_700)
    })

    test("a price above the one the player agreed to is never confirmed", async () => {
        const { mod, raw, settle } = await game({ offers: new Map([["marauder", { price: 347, seconds: 7 * DAY }]]), asks: 990 })
        expect(await settle(mod.hire("marauder", 347))).toEqual({ ok: false, reason: "priceMoved" })
        expect(raw).toEqual([["bms", JSON.stringify(live.hire_marauder.ask.payload)]])
    })

    test("the game's refusal and its silence are told apart", async () => {
        const refused = await game({ offers: FOOD_OFFER, onHire: () => 11 })
        expect(await refused.settle(refused.mod.hire("food", 157))).toEqual({ ok: false, reason: "refused", code: "NOT_ENOUGH_CURRENCY2" })
        const silent = await game({ offers: FOOD_OFFER, onHire: () => undefined })
        expect(await silent.settle(silent.mod.hire("food", 157))).toEqual({ ok: false, reason: "noReply" })
    })
})
