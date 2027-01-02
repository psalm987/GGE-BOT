/** What a march carries and which of the account's castles it belongs to. Pure, so it runs outside the worker. */

/** Every troop and tool on a march, as `{ unitInfo, amount }`: in its waves, its courtyard and what it brings home. */
const unitsOn = movement => [movement.left, movement.middle, movement.right, movement.courtyard, movement.station].flat().filter(Boolean)

/** The id of the castle a march of ours belongs to: where it comes home to, or where it left from. */
const homeOf = movement => (movement.targetOwner?.ownerID == movement.owner?.ownerID ? movement.targetAttack : movement.sourceAttack)?.extraData?.[0]

module.exports = { unitsOn, homeOf }
