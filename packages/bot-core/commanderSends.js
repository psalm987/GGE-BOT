/**
 * Whether an attack may send with the commander it was handed. The pool (plugins/commander.js) keeps these sets. They
 * live here so attack.js can ask in the run that sends, as it asks castleLock.js, without loading the pool.
 */

/**
 * Commanders a defence took from the plugin that held them, while that plugin has not found out. Plugins name a
 * commander by its id alone, so this is how the pool knows the plugin's next send or free is not the owner's.
 */
const suspended = new Set()
/** Commanders whose attack is being sent. No defence takes one while its `cra` is on its way. */
const sending = new Set()

/**
 * A plugin calls this in the same run as it sends its attack. False means a defence took the commander, so the plugin
 * sends nothing. Otherwise the commander counts as being sent until the pool sees it march, refused or freed.
 */
function commitSend(lordID) {
    if (suspended.has(lordID))
        return false
    sending.add(lordID)
    return true
}

module.exports = { suspended, sending, commitSend }
