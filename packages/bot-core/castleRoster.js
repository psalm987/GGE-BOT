/** How long the same difference between the two lists waits before it is asked about again. */
const ASK_AGAIN_MS = 30 * 60_000

const idsIn = lists => Array.from(lists ?? []).flatMap(({ AI }) => Array.from(AI ?? []))

/**
 * Keeps the account's castles as the app lists them, in the settings' castle pickers and on the live map, and calls
 * `onChange` with them at once and whenever one is won or lost. `castles` is protocols.js's list, which keeps a lost
 * castle, so the ids come from the game's own list (`gcl`). The game sends that one at sign-in. The detailed list (`dcl`),
 * read every few minutes, names castles by id alone, so when its ids differ `askForList` asks for the other, once for
 * each difference and again after ASK_AGAIN_MS while it lasts.
 */
function watchCastleRoster({ xtHandler, castles, askForList, onChange }) {
    let owned = new Set(castles.filter(castle => castle.areaInfo).map(castle => castle.id))
    /** The last difference asked about, or nothing once the lists agree. */
    let asked
    let sent
    function report() {
        const roster = castles.filter(castle => castle.areaInfo && owned.has(castle.id)).map(({ kingdomID, id, areaInfo }) => ({
            kingdom: kingdomID, id, x: areaInfo.x, y: areaInfo.y, type: areaInfo.type,
            name: String(areaInfo.extraData[7] || `${areaInfo.x}:${areaInfo.y}`),
        }))
        const key = JSON.stringify(roster)
        if (key === sent)
            return
        sent = key
        onChange(roster)
    }
    const areaID = entry => Number(entry.AI[3])

    xtHandler.on("gcl", (list, result) => {
        if (Number(result) != 0)
            return
        owned = new Set(idsIn(list.C).map(areaID))
        report()
    })
    // Joining Berimond gives the account a camp there.
    xtHandler.on("fjf", (reply, result) => {
        if (Number(result) != 0)
            return
        for (const entry of idsIn(reply.mir?.gcl?.C))
            owned.add(areaID(entry))
        report()
    })
    xtHandler.on("dcl", (list, result) => {
        if (Number(result) != 0)
            return
        const ids = idsIn(list.C).map(castle => Number(castle.AID)).sort((a, b) => a - b)
        const difference = ids.join()
        if (ids.length == owned.size && ids.every(id => owned.has(id))) {
            asked = undefined
            return
        }
        if (asked?.difference == difference && Date.now() - asked.at < ASK_AGAIN_MS)
            return
        asked = { difference, at: Date.now() }
        askForList().catch(error => console.debug("castleRoster", error))
    })
    report()
}

module.exports = { watchCastleRoster, ASK_AGAIN_MS }
