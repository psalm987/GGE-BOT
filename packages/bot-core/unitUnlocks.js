/** The effects that turn units on and off: `46&<wodID>` enables and `84&<wodID>` disables, one value listing several wodIDs joined by `#` or `+`. */
const ENABLE_UNITS = "46", DISABLE_UNITS = "84"

/**
 * The units that some `effects` strings (a Sceat skill's or a research's `effects`, a building's `areaSpecificEffects`)
 * enable and disable, as two sets of wodIDs. An undefined string adds nothing.
 */
function unitEffects(effectLists) {
    const enabled = new Set(), disabled = new Set()
    for (const effects of effectLists)
        for (const part of String(effects ?? "").split(",")) {
            const [effect, value = ""] = part.split("&")
            const target = effect == ENABLE_UNITS ? enabled : effect == DISABLE_UNITS ? disabled : undefined
            for (const wodID of value.replace(/\+/g, "#").split("#"))
                if (target && Number.isInteger(Number(wodID)) && wodID !== "")
                    target.add(Number(wodID))
        }
    return { enabled, disabled }
}

module.exports = { unitEffects }
