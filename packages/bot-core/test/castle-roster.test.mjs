import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { describe, expect, test, vi } from "vitest"

const { watchCastleRoster, ASK_AGAIN_MS } = createRequire(import.meta.url)("../castleRoster.js")

const castle = (id, x) => ({ kingdomID: 0, id, areaInfo: { type: 4, x, y: 5, extraData: [id, 7, 0, 0, 0, 0, 0, `Post ${id}`] } })
const gcl = (...ids) => ({ C: [{ KID: 0, AI: ids.map(id => ({ AI: [4, id, 5, id, 7] })) }] })
const dcl = (...ids) => ({ C: [{ KID: 0, AI: ids.map(AID => ({ AID })) }] })

function watching() {
    const xtHandler = new EventEmitter()
    const castles = [castle(1, 1), castle(2, 2)]
    const askForList = vi.fn(async () => {})
    const rosters = []
    watchCastleRoster({ xtHandler, castles, askForList, onChange: roster => rosters.push(roster.map(c => c.id)) })
    return { xtHandler, castles, askForList, rosters }
}

describe("the account's castles as the app lists them", () => {
    test("are reported at once, and not again while nothing changes", () => {
        const { xtHandler, askForList, rosters } = watching()
        xtHandler.emit("gcl", gcl(1, 2), 0)
        xtHandler.emit("dcl", dcl(2, 1), 0)
        expect(rosters).toEqual([[1, 2]])
        expect(askForList).not.toHaveBeenCalled()
    })

    test("lose a lost castle and gain a won one once the game lists them", () => {
        const { xtHandler, castles, rosters } = watching()
        castles.push(castle(3, 3))
        xtHandler.emit("gcl", gcl(2, 3), 0)
        expect(rosters.at(-1)).toEqual([2, 3])
    })

    test("are asked for once when the detailed list names other castles, however often it does", () => {
        const { xtHandler, askForList } = watching()
        xtHandler.emit("dcl", dcl(1, 2, 3), 0)
        xtHandler.emit("dcl", dcl(1, 2, 3), 0)
        expect(askForList).toHaveBeenCalledTimes(1)
    })

    test("follow a castle that is won, lost and won back", () => {
        const { xtHandler, castles, askForList, rosters } = watching()
        castles.push(castle(3, 3))
        for (const ids of [[1, 2, 3], [1, 2], [1, 2, 3]]) {
            const before = askForList.mock.calls.length
            xtHandler.emit("dcl", dcl(...ids), 0)
            expect(askForList.mock.calls.length, `asked about ${ids}`).toBe(before + 1)
            xtHandler.emit("gcl", gcl(...ids), 0)
        }
        expect(rosters).toEqual([[1, 2], [1, 2, 3], [1, 2], [1, 2, 3]])
    })

    test("are asked for again after a while when no answer came", () => {
        vi.useFakeTimers()
        const { xtHandler, askForList } = watching()
        xtHandler.emit("dcl", dcl(1, 2, 3), 0)
        vi.advanceTimersByTime(ASK_AGAIN_MS - 1)
        xtHandler.emit("dcl", dcl(1, 2, 3), 0)
        expect(askForList).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1)
        xtHandler.emit("dcl", dcl(1, 2, 3), 0)
        expect(askForList).toHaveBeenCalledTimes(2)
        vi.useRealTimers()
    })

    test("stay as they were when the game refuses a list", () => {
        const { xtHandler, askForList, rosters } = watching()
        xtHandler.emit("gcl", {}, 5)
        xtHandler.emit("dcl", {}, 5)
        expect(rosters).toEqual([[1, 2]])
        expect(askForList).not.toHaveBeenCalled()
    })
})
