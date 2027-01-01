/**
 * Reads options stored before a plugin's Selects existed, the way @gge/contracts' `readLegacy` does: a Select with a
 * `legacy` rule gets its choice from the options it replaced, unless a choice is stored already (a Select that names its
 * own key in `from` reads it again while another option it replaced is stored), and a Number that was
 * a Text reads its stored string as a number, and a Rows castle column with `legacyKingdom` reads a row's old kingdom
 * as that kingdom's main castle, a Rows number column's stored fraction is rounded down, and a cell of a column the
 * list has retired is left out. The runner hands a bot
 * options read this way; a config that reaches a plugin as it was stored is read here.
 * A Rows list with `legacyChoice` that is stored as one choice, from when it was a Select, reads as that choice's row.
 * test/legacy-options-contract.test.mjs holds the two to the same answers.
 */
/** A castle ref with this id stands for the kingdom's main castle (MAIN_CASTLE in @gge/contracts). */
const MAIN_CASTLE = -1

/** `row` with its `counts` columns rounded down. */
function wholeCounts(row, counts) {
    const parts = counts.filter(key => typeof row?.[key] == "number" && Number.isFinite(row[key]) && !Number.isInteger(row[key]))
    return parts.length == 0 ? row : { ...row, ...Object.fromEntries(parts.map(key => [key, Math.floor(row[key])])) }
}

/** `row` without the cells of the `retired` columns. */
const withoutColumns = (row, retired) => row && typeof row == "object" && retired.some(key => key in row)
    ? Object.fromEntries(Object.entries(row).filter(([key]) => !retired.includes(key))) : row

/** The row a list's old Select and its Numbers meant (`legacyChoice`), or undefined when they switched it off. */
function rowOfChoice({ key, columns, legacyChoice }, stored) {
    const row = {}
    for (const column of columns) {
        const isChoice = column.key == legacyChoice
        const value = isChoice ? Number(stored[key]) - 1 : Number(stored[column.key] ?? column.default)
        const [min, max] = isChoice ? [0, column.selection.length - 1] : [column.min, column.max]
        if (!(value >= min && value <= max))
            return undefined
        row[column.key] = value
    }
    return row
}

function readLegacy(defs, stored) {
    const out = { ...stored }
    const current = new Set(defs.map(def => def.key))
    for (const def of defs) {
        if (def.type == "Rows" && def.legacyChoice && !Array.isArray(stored[def.key])) {
            const row = rowOfChoice(def, stored)
            delete out[def.key]
            if (row)
                out[def.key] = [row]
            for (const column of def.columns)
                delete out[column.key]
            continue
        }
        if (def.type == "Rows" && Array.isArray(stored[def.key])) {
            const counts = def.columns.filter(c => c.type == "number").map(c => c.key)
            out[def.key] = stored[def.key].map(row => withoutColumns(wholeCounts(row, counts), def.retiredColumns ?? []))
            const column = def.columns.find(c => c.type == "castle" && c.legacyKingdom)
            if (column)
                out[def.key] = out[def.key].map(row => {
                    if (row[column.key] !== undefined || typeof row[column.legacyKingdom] != "number")
                        return row
                    const { [column.legacyKingdom]: kingdom, ...rest } = row
                    return { ...rest, [column.key]: { kingdom, id: MAIN_CASTLE } }
                })
            continue
        }
        if (def.type == "Number" && def.legacy == "text" && typeof stored[def.key] == "string") {
            const text = stored[def.key].trim()
            if (text === "" || !Number.isFinite(Number(text)))
                delete out[def.key]
            else
                out[def.key] = Math.min(Math.max(Number(text), def.min), def.max)
            continue
        }
        if (def.type != "Select" || !def.legacy)
            continue
        const { from, cases, otherwise } = def.legacy
        const old = name => stored[name] ?? from[name]
        const replaced = Object.keys(from).filter(name => stored[name] !== undefined)
        const chosen = typeof stored[def.key] == "number" && !(def.key in from && replaced.some(name => name != def.key))
        if (!chosen && replaced.length > 0)
            out[def.key] = cases.find(([when]) => Object.entries(when).every(([name, value]) => old(name) === value))?.[1] ?? otherwise
        for (const name of Object.keys(from))
            if (!current.has(name))
                delete out[name]
    }
    return out
}

module.exports = { readLegacy, MAIN_CASTLE }
