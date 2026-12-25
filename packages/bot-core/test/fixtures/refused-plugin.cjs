const { xtHandler, sendXT } = require("../../ggeBot.js")
const { ask } = require("../../chores.js")
const { runAs, keepOwner } = require("../../requestOwner.js")

/** A request through the shared `ask`, whose own file is the nearest one on the stack. */
xtHandler.on("tsa", () => ask("txi", {}).catch(() => {}))

/** A request sent after a wait during another plugin's turn, as the attack queue runs one. */
xtHandler.on("tsb", () => runAs("attackKhan", async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
    await sendXT("cra", "{}")
}))

/** A request that waits in a queue, which runs it when this file is no longer on the stack. */
xtHandler.on("tsc", () => setTimeout(keepOwner(sendXT), 10, "kut", "{}"))
