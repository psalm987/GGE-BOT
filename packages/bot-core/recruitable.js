const { unitEffects } = require("./unitUnlocks.js")

/** The buildings that make units, by the `name` the items give a unit and its building, with the plain name a status shows. */
const PRODUCERS = { Barracks: "barracks", Workshop: "siege workshop", Dworkshop: "defence workshop" }

const idsIn = list => new Set(String(list ?? "").split(",").filter(id => id.trim() !== "").map(Number))

/**
 * Why a castle can't make a unit, read from the items file (`buildings`, `researches`, `sceatSkills` and `titles`) and
 * what the bot knows of the account. A recruit list shows a unit only when all of these hold, checked in this order:
 * - `noBuilding`, `buildingLevel`: the castle has the building, at the unit's `buildingLevel` or higher.
 * - `researchUnknown`: the game has listed the account's research (`rei` BR) and Sceat skills (`skl` SIDS), when
 *   research decides the unit, so the bot never guesses; likewise the account's titles of a kind (Berimond or glory), when
 *   one of that kind decides it.
 * - `researchReplaced`: no research, skill or building the account has disables it (`84&`), as research that turns a
 *   Spearman into a Veteran spearman does.
 * - `researchLocked`: a `researchLocked` unit needs research, a skill or a held title that enables it (`46&`).
 * - `notOffered`: the building's level lists the unit in `unlockIDs`, or something the account has enables it. A level 6
 *   barracks lists the Veteran halberdier where a level 5 one lists the Halberdier.
 * - `palaceLocked`: a unit with `palaceLockedByKID` needs a castle in that kingdom whose palace lists it in
 *   `palaceUnlockID`, and is made only in that kingdom.
 * Undefined when the castle can make it. While the castle's buildings are not known, the checks that read them pass.
 */
function recruitRules({ buildings = [], researches = [], sceatSkills = [], titles = [] } = {}) {
    const producers = new Map(buildings.filter(b => b.name in PRODUCERS).map(b => [Number(b.wodID), b]))
    const areaEffects = new Map(buildings.map(b => [Number(b.wodID), b.areaSpecificEffects]))
    const palaceUnlocks = new Map(buildings.filter(b => b.palaceUnlockID).map(b => [Number(b.wodID), idsIn(b.palaceUnlockID)]))
    const researchEffects = new Map(researches.map(r => [Number(r.researchID), r.effects]))
    const skillEffects = new Map(sceatSkills.map(s => [Number(s.skillID), s.effects]))
    const titleEffects = new Map(titles.map(t => [Number(t.titleID), t.effects]))
    const decidedByResearch = unitEffects([...researchEffects.values(), ...skillEffects.values()])
    /** Title type (FACTION, FAME) -> the units its titles turn on and off. */
    const decidedByTitles = new Map([...Map.groupBy(titles, title => title.type)].map(([type, rows]) => [type, unitEffects(rows.map(title => title.effects))]))
    const titlesDeciding = id => [...decidedByTitles].filter(([, { enabled, disabled }]) => enabled.has(id) || disabled.has(id)).map(([type]) => type)

    /** What the account's skills and research, as far as the game has listed them, and the castle's buildings enable and disable. */
    function effectsIn(castle, account) {
        return unitEffects([
            ...(account.skills ?? []).map(id => skillEffects.get(id)), ...(account.research ?? []).map(id => researchEffects.get(id)),
            ...Object.values(account.titles ?? {}).flatMap(ids => ids ?? []).map(id => titleEffects.get(id)),
            ...(castle.buildings ?? []).map(building => areaEffects.get(building.wodID)),
        ])
    }

    /**
     * `account` is `{ research, skills, titles, castles }`: the game's lists, undefined until it sends them, and every castle
     * the bot knows. `titles` holds the ids of the titles held by title type, `{ FACTION, FAME }`.
     */
    function whyNot(unit, castle, account) {
        const building = PRODUCERS[unit.name]
        if (!building)
            return undefined
        const id = Number(unit.wodID), researchLocked = Number(unit.researchLocked) == 1
        const buildingsKnown = producers.size > 0 && castle.buildings?.length > 0
        const own = buildingsKnown ? castle.buildings.map(b => producers.get(b.wodID)).filter(item => item?.name == unit.name) : []
        if (buildingsKnown && own.length == 0)
            return { outcome: "noBuilding", building }
        const level = Math.max(...own.map(item => Number(item.level)))
        const needed = Number(unit.buildingLevel)
        if (buildingsKnown && needed > 0 && level < needed)
            return { outcome: "buildingLevel", building, level: String(needed) }
        const researchKnown = Array.isArray(account.research) && Array.isArray(account.skills)
        if (!researchKnown && (researchLocked || decidedByResearch.enabled.has(id) || decidedByResearch.disabled.has(id)))
            return { outcome: "researchUnknown" }
        if (titlesDeciding(id).some(type => !Array.isArray(account.titles?.[type])))
            return { outcome: "researchUnknown" }
        const { enabled, disabled } = effectsIn(castle, account)
        if (disabled.has(id))
            return { outcome: "researchReplaced" }
        if (researchLocked && !enabled.has(id))
            return { outcome: "researchLocked" }
        const lists = own.filter(item => item.unlockIDs !== undefined)
        if (lists.length && !enabled.has(id) && !lists.some(item => idsIn(item.unlockIDs).has(id)))
            return { outcome: "notOffered", building, level: String(level) }
        if (unit.palaceLockedByKID !== undefined) {
            const kingdom = Number(unit.palaceLockedByKID)
            const palace = (account.castles ?? []).some(c => c.kingdomID == kingdom && c.buildings?.some(b => palaceUnlocks.get(b.wodID)?.has(id)))
            if (!palace || castle.kingdomID != kingdom)
                return { outcome: "palaceLocked" }
        }
        return undefined
    }

    const listed = new Map(Object.keys(PRODUCERS).map(name => [name, [...producers.values()].filter(item => item.name == name && item.unlockIDs !== undefined)]))
    const everListed = new Set([...listed.values()].flat().flatMap(item => [...idsIn(item.unlockIDs)]))
    const everEnabled = unitEffects([...researchEffects.values(), ...skillEffects.values(), ...titleEffects.values(), ...areaEffects.values()]).enabled
    /**
     * Whether no level of the unit's building lists it and nothing enables it, so no castle ever makes it. False when
     * the items give that building's levels no `unlockIDs`, since then it can't be told.
     */
    const madeNowhere = unit => Boolean(listed.get(unit.name)?.length) && !everListed.has(Number(unit.wodID)) && !everEnabled.has(Number(unit.wodID))

    /** Whether a title unlocks the unit, so that an account can lose it again. */
    const needsTitle = unit => [...decidedByTitles.values()].some(({ enabled }) => enabled.has(Number(unit.wodID)))

    return { whyNot, effectsIn, madeNowhere, needsTitle }
}

module.exports = { PRODUCERS, recruitRules }
