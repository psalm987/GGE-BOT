import { createRequire } from "node:module"
import { expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

/** The real protocols.js, with every request kept beside the plugin it is put down to. */
function game() {
    const bot = fakeBot()
    const sent = []
    let owners
    bot.sendXT = async cmd => {
        sent.push([cmd, owners.currentOwner()])
        await new Promise(resolve => setTimeout(resolve, 1))
    }
    const { mod } = loadModule("protocols.js", { bot })
    owners = require("../requestOwner.js")
    return { mod, bot, sent, runAs: owners.runAs }
}

test.each([
    ["setCastle", mod => task => mod.setCastle(undefined, task)],
    ["oneAtATime", mod => mod.oneAtATime()],
])("%s runs each waiting task as the plugin that queued it", async (_, queueOf) => {
    const { mod, bot, sent, runAs } = game()
    const queue = queueOf(mod)
    await Promise.all([
        runAs("attackKhan", () => queue(() => bot.sendXT("bup"))),
        runAs("feast", () => queue(() => bot.sendXT("bfs"))),
        queue(() => bot.sendXT("gaa")),
    ])
    expect(sent).toEqual([["bup", "attackKhan"], ["bfs", "feast"], ["gaa", undefined]])
})

const fromPlugin = require("./fixtures/calls-from-plugin.cjs")

test("a plugin known only from the call stack keeps its name through a queue and a map read", async () => {
    const { mod, bot, sent } = game()
    bot.botConfig.plugins["calls-from-plugin"] = {}
    const queue = mod.oneAtATime()
    const ahead = queue(() => bot.sendXT("bup"))
    const mine = fromPlugin(() => queue(() => bot.sendXT("bfs")))
    await Promise.all([ahead, mine])
    fromPlugin(() => mod.ClientCommands.getAreaInfo(0, 1, 1, 2, 2)).catch(() => {})
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent.slice(1)).toEqual([["bfs", "calls-from-plugin"], ["gaa", "calls-from-plugin"]])
})

test("a chore woken by an event still runs as the plugin that made it", async () => {
    const { mod } = loadModule("chores.js")
    const { runAs, currentOwner } = require("../requestOwner.js")
    const ran = []
    const wake = runAs("eventShopSamurai", () => mod.chore("shop", async () => void ran.push(currentOwner()), 60_000))
    wake(1)
    await vi.waitFor(() => expect(ran).toEqual(["eventShopSamurai"]))
})

test("every request of a map scan is its caller's, not only the first", async () => {
    const bot = fakeBot()
    bot.botConfig.plugins["calls-from-plugin"] = {}
    const { mod } = loadModule("mapScan.js", { bot })
    const { currentOwner } = require("../requestOwner.js")
    const owners = []
    const read = async () => (owners.push(currentOwner()), { areaInfo: [] })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await fromPlugin(() => mod.scanGrid(read, 0, { x: 600, y: 600 }, () => true, { radius: 1 }))
    expect(owners.length).toBeGreaterThan(1)
    expect(new Set(owners)).toEqual(new Set(["calls-from-plugin"]))
})
