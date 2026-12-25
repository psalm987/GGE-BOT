import { createRequire } from "node:module"
import { expect, test } from "vitest"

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
