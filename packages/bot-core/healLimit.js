/** What the game client allows in one healing batch before any bonus (`CastleRecruitDialogHospital.BASIC_HEALINGLIMIT`). */
const BASIC_LIMIT = 5
/** `hospitalSlotBonus`. Despite its name it adds troops to a batch, not slots. */
const BATCH_BONUS = "103"

/** What an `effects` string such as `103&5,67&10` adds to a batch. */
const bonusOf = effects => String(effects ?? "").split(",").reduce((sum, part) => {
    const [effect, value] = part.split("&")
    return effect == BATCH_BONUS ? sum + (Number(value) || 0) : sum
}, 0)

/** The bonuses in the items files, by research id and by subscription type. An alliance's subscription (`seriesID`) adds none. */
function healLimitRules({ researches = [], subscriptionsBuffs = [] } = {}) {
    const research = new Map(researches.map(row => [Number(row.researchID), bonusOf(row.effects)]))
    const subscription = new Map()
    for (const { subscriptionTypeID, seriesID, effects } of subscriptionsBuffs)
        if (seriesID === undefined)
            subscription.set(Number(subscriptionTypeID), (subscription.get(Number(subscriptionTypeID)) ?? 0) + bonusOf(effects))
    const sum = (bonuses, ids) => [...new Set(ids)].reduce((total, id) => total + (bonuses.get(id) ?? 0), 0)
    /**
     * The most troops one batch heals, as the client works it out. `bought` is the account's research (`rei` BR) and
     * `active` its running subscription types. Undefined until the game has listed both.
     */
    return ({ bought, active }) => bought && active && BASIC_LIMIT + sum(research, bought) + sum(subscription, active)
}

module.exports = { healLimitRules }
