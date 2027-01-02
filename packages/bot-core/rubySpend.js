/**
 * Spending rubies. A player picks an amount above which the game asks before it takes rubies. A spend over it is
 * answered with 440 and the price in `CC2T`, and nothing is bought. The client then sends the same request again with
 * that price, for any command (docs/protocol/kings-market.md#the-ruby-confirmation).
 */
const { ask } = require("./chores.js")
const { pause } = require("./pacing.js")

const CONFIRMATION_REQUIRED = 440

/** What to send to accept the price a 440 names, or undefined for any other answer and for a price above `price`. */
function confirmationOf(cmd, params, price, reply, result) {
    const asked = Number(reply?.CC2T)
    if (Number(result) != CONFIRMATION_REQUIRED || !Number.isInteger(asked) || asked <= 0 || asked > price)
        return undefined
    return { cmdID: cmd, ...params, CC2T: asked }
}

/** `ask` for a request that spends at most `price` rubies. A 440 in the answer means the game wanted more. */
async function askSpend(cmd, params, price) {
    const answer = await ask(cmd, params)
    const confirmation = confirmationOf(cmd, params, price, answer.reply, answer.result)
    if (!confirmation)
        return answer
    await pause(1000, 3000)
    return ask(cmd, confirmation)
}

module.exports = { CONFIRMATION_REQUIRED, confirmationOf, askSpend }
