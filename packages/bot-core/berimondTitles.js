/**
 * The Berimond titles (`titles` rows of type FACTION) a player holds, by id, as the client's CastleTitleData works them
 * out: from the first title of the chain, a points title is held once `points` reach its threshold and a top-X title
 * while `rank` is within X, and the first title not held ends the walk. `points` is the player's Berimond points
 * (`ufp` CFP) and `rank` their current Berimond rank (`uar` BTM.CTXT, -1 when unranked); the game sends both at login.
 */
function heldBerimondTitles(titles, { points, rank }) {
    const chain = titles.filter(title => title.type == "FACTION")
    const ids = new Set(chain.map(title => String(title.titleID)))
    const after = new Map(chain.map(title => [String(title.previousTitleID), title]))
    const held = []
    for (let title = chain.find(t => !ids.has(String(t.previousTitleID))); title; title = after.get(String(title.titleID))) {
        const topX = Number(title.topX)
        if (!(topX > 0 ? rank > 0 && rank <= topX : Number(title.threshold) <= points))
            break
        held.push(Number(title.titleID))
    }
    return held
}

module.exports = { heldBerimondTitles }
