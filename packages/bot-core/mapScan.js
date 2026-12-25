const mapGrid = Boolean(require("./config.js").humanize?.map_grid)
const { lognormalDelay } = require("./timing.js")
const { sleep } = require("./pacing.js")
const { asCaller } = require("./requestOwner.js")

const MAP_MAX = 1286
/** The game client asks for the map in boxes this many tiles wide and tall. */
const BOX = 13
/**
 * How many boxes out from the castle's own box a grid scan looks: 7×7 boxes,
 * 49 requests at most, reaching 39 to 51 tiles from the castle.
 */
const SCAN_RADIUS = 3
/** A grid scan stops once it has this many targets, at the end of the ring of boxes that found the last of them. */
const SCAN_TARGETS = 30

function spiralCoordinates(n) {
    if (n === 0) return { x: 0, y: 0 }

    const k = Math.ceil((Math.sqrt(n + 1) - 1) / 2)
    const layerStart = (2 * (k - 1) + 1) ** 2
    const offset = n - layerStart
    const sideLength = 2 * k
    const side = Math.floor(offset / sideLength)
    const posInSide = offset % sideLength

    let x, y

    switch (side) {
        case 0:
            x = k
            y = -k + 1 + posInSide
            break
        case 1:
            x = k - 1 - posInSide
            y = k
            break
        case 2:
            x = -k
            y = k - 1 - posInSide
            break
        case 3:
            x = -k + 1 + posInSide
            y = -k
            break
    }

    return { x, y }
}

/**
 * The whole-map walk: rectangles 101 tiles wide, 100 apart, spiralling out from (cx, cy) until a ring reaches the farthest
 * map edge. That is 169 from the map centre and up to 196 from anywhere else.
 */
function* wholeMapRects(cx, cy) {
    for (const { rect } of wholeMapWalk(cx, cy))
        yield rect
}

/** The whole-map walk's rectangles, each with its `ring`: how many rectangles out from the first it is. */
function* wholeMapWalk(cx, cy) {
    const onMap = v => Math.min(MAP_MAX, Math.max(0, v))
    const rings = Math.ceil((Math.max(cx, MAP_MAX - cx, cy, MAP_MAX - cy) - 50) / 100)
    for (let n = 0; n < (2 * rings + 1) ** 2; n++) {
        const step = spiralCoordinates(n)
        const x = cx + step.x * 100
        const y = cy + step.y * 100
        if (x <= -50 || y <= -50 || x >= MAP_MAX + 50 || y >= MAP_MAX + 50)
            continue
        yield { ring: Math.max(Math.abs(step.x), Math.abs(step.y)), rect: { x: onMap(x - 50), y: onMap(y - 50), w: onMap(x + 50), h: onMap(y + 50) } }
    }
}

/**
 * The grid boxes within `radius` boxes of the one holding (cx, cy), nearest first. A box's `ring` is how many boxes out it
 * is, so every box the spiral draws around the first one before it widens to the next square shares a ring.
 */
function* gridBoxes(cx, cy, radius = SCAN_RADIUS) {
    const last = Math.floor(MAP_MAX / BOX)
    for (let n = 0; n < (2 * radius + 1) ** 2; n++) {
        const step = spiralCoordinates(n)
        const column = Math.floor(cx / BOX) + step.x
        const row = Math.floor(cy / BOX) + step.y
        if (column < 0 || row < 0 || column > last || row > last)
            continue
        yield {
            ring: Math.max(Math.abs(step.x), Math.abs(step.y)),
            x: column * BOX,
            y: row * BOX,
            w: Math.min(column * BOX + BOX - 1, MAP_MAX),
            h: Math.min(row * BOX + BOX - 1, MAP_MAX),
        }
    }
}

let turn = Promise.resolve()
// The reply for an empty box names no tile, so it can only belong to the one
// request in flight. Waiting also lets a second plugin scanning the same boxes
// find them in the cache instead of asking again.
function inTurn(task) {
    const result = turn.then(task)
    turn = result.catch(() => {})
    return result
}

/**
 * The wanted areas in the grid boxes around `centre`, nearest box first. It stops once `stopAfter` are found, but only
 * after the ring it is in is done. The spiral starts each ring on its east side, so one that stopped mid-ring would read
 * the east and south and leave the west and north unread.
 */
async function scanGrid(getAreaInfo, kingdomID, centre, wanted, { radius = SCAN_RADIUS, stopAfter = SCAN_TARGETS } = {}) {
    const found = []
    let ring = 0
    for (const box of gridBoxes(centre.x, centre.y, radius)) {
        if (box.ring > ring && found.length >= stopAfter)
            break
        ring = box.ring
        const { areaInfo } = await inTurn(() => getAreaInfo(kingdomID, box.x, box.y, box.w, box.h, true, true))
        found.push(...(areaInfo ?? []).filter(wanted))
    }
    if (found.length == 0)
        console.warn("mapGridFoundNothing")
    return found
}

/** The widest radius a grid scan or the quarter requests cover. A wider one walks the map in 101-tile blocks instead. */
const MAX_RADIUS = 100
/** One request covers at most this many tiles each way, as the whole-map walk's do. */
const REQUEST_SPAN = 100

/** The rectangles that cover every tile within `radius` of (cx, cy): one, or four quarters once one would be too wide. */
function rectsAround(cx, cy, radius) {
    if (2 * radius <= REQUEST_SPAN)
        return [{ x: cx - radius, y: cy - radius, w: cx + radius, h: cy + radius }]
    const halves = c => [[c - radius, c], [c + 1, c + radius]]
    return halves(cx).flatMap(([x, w]) => halves(cy).map(([y, h]) => ({ x, y, w, h })))
}

/**
 * The wanted areas around `centre`, from one request that reaches 50 tiles each way. With map_grid on they come from
 * a grid scan instead, unless it finds none. A caller that gives a `radius` gets only the areas within that many tiles
 * on either axis: up to MAX_RADIUS the grid looks that far, and a radius above 50 takes four requests. A wider radius
 * reads the whole-map walk's blocks that reach within it, map_grid on or not, as a grid that wide would take thousands
 * of requests. Such a caller asked for everything within its radius, so its grid scan never stops early. With such a
 * radius `onFound(areas)` hears the wanted areas of each block as it is read, so a caller may act before the walk ends.
 */
async function areasAround(getAreaInfo, kingdomID, centre, wanted, { radius, onFound, stopAtEmptyRing } = {}) {
    const reach = Math.min(radius ?? 50, MAX_RADIUS)
    const within = r => area => wanted(area) && Math.max(Math.abs(area.x - centre.x), Math.abs(area.y - centre.y)) <= r
    if (radius > MAX_RADIUS)
        return blocksWithin(getAreaInfo, kingdomID, centre, radius, within(radius), { onFound, stopAtEmptyRing })
    const inRange = radius === undefined ? wanted : within(reach)
    const boxes = radius === undefined ? SCAN_RADIUS : Math.max(1, Math.floor(reach / BOX))
    const found = mapGrid ? await scanGrid(getAreaInfo, kingdomID, centre, inRange, { radius: boxes, ...radius !== undefined && { stopAfter: Infinity } }) : []
    if (found.length > 0)
        return found
    const areas = []
    for (const rect of rectsAround(centre.x, centre.y, reach))
        areas.push(...(await getAreaInfo(kingdomID, rect.x, rect.y, rect.w, rect.h)).areaInfo.filter(inRange))
    return areas
}

/** Whole-map reads go no faster than one per 1.5 s across all plugins, because a 4-reads-a-second burst at login got an account banned. */
const BLOCK_GAP_MS = [1500, 4000]

/** The game's answer for one of the whole-map walk's blocks, read in the map-scan turn, which it holds for a BLOCK_GAP_MS gap after the read. */
function pacedBlockRead(getAreaInfo, kingdomID, rect) {
    return inTurn(async () => {
        const read = await getAreaInfo(kingdomID, rect.x, rect.y, rect.w, rect.h)
        await sleep(lognormalDelay(...BLOCK_GAP_MS))
        return read
    })
}

/**
 * The wanted areas from the whole-map walk's blocks that hold a tile within `radius` of `centre`, nearest blocks first,
 * each once though neighbouring blocks share an edge. `onFound(areas)` hears each block's new wanted areas when it has
 * any. With `stopAtEmptyRing` the walk ends after a whole ring of blocks adds none once it has found any, for targets
 * that stand together, such as fortresses, rather than across the map.
 */
async function blocksWithin(getAreaInfo, kingdomID, centre, radius, wanted, { onFound, stopAtEmptyRing } = {}) {
    const reaches = rect => rect.w >= centre.x - radius && rect.x <= centre.x + radius && rect.h >= centre.y - radius && rect.y <= centre.y + radius
    const areas = []
    const seen = new Set()
    const isNew = area => !seen.has(`${area.x}:${area.y}`) && Boolean(seen.add(`${area.x}:${area.y}`))
    let ring = 0, foundInRing = 0
    for (const { ring: rectRing, rect } of wholeMapWalk(centre.x, centre.y)) {
        if (!reaches(rect))
            continue
        if (rectRing != ring) {
            if (stopAtEmptyRing && areas.length > 0 && foundInRing == 0)
                break
            ring = rectRing
            foundInRing = 0
        }
        const { areaInfo } = await pacedBlockRead(getAreaInfo, kingdomID, rect)
        const found = (areaInfo ?? []).filter(area => wanted(area) && isNew(area))
        areas.push(...found)
        foundInRing += found.length
        if (found.length > 0)
            onFound?.(found)
    }
    return areas
}

module.exports = {
    mapGrid, spiralCoordinates, wholeMapRects, gridBoxes, rectsAround, BOX, SCAN_RADIUS, SCAN_TARGETS, MAX_RADIUS,
    scanGrid: asCaller(scanGrid), areasAround: asCaller(areasAround), pacedBlockRead: asCaller(pacedBlockRead),
}
