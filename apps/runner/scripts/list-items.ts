import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import path from "node:path"
import { blocksOf, isUnit, kindOf, nameKeyFinder, readLanguages } from "../src/game-items.ts"

/**
 * Lists every unit of the game's units file once, as tab-separated lines: its id, the building the file names, its
 * kind in the pickers ("-" when no picker offers it), its level, its name key and English name, its prices, and why a
 * plugin can or can't make it or buy it from the armourer. A summary of the reasons follows on stderr.
 *
 * Usage: node apps/runner/scripts/list-items.ts [dataDir] [--summary]
 * dataDir defaults to GGE_DATA_DIR, else the verify skill's seed (~/.cache/gge-bot-verify/seed).
 */

const require = createRequire(import.meta.url)
const { armourerTools } = require("@gge/bot-core/orderable.js") as { armourerTools: (packages: unknown) => Set<number> }

const args = process.argv.slice(2)
const dataDir = args.find(arg => !arg.startsWith("--")) ?? process.env.GGE_DATA_DIR ?? path.join(homedir(), ".cache/gge-bot-verify/seed")
const readJson = async (file: string): Promise<unknown> => JSON.parse(await readFile(path.join(dataDir, file), "utf8").catch(() => "null"))

const units = await readJson("items/units.json")
if (!Array.isArray(units)) {
    console.error(`No items/units.json in ${dataDir}`)
    process.exit(2)
}
const languages = await readLanguages(dataDir)
const nameKeyOf = nameKeyFinder(languages.en ?? {})
const english = languages.en ?? {}
const armourer = armourerTools(await readJson("items/packages.json"))

const counts = new Map<string, number>()
const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
const lines = [["wodID", "building", "kind", "level", "nameKey", "name", "prices", "make", "buy"].join("\t")]
for (const unit of units) {
    if (!isUnit(unit)) {
        count("not a unit")
        continue
    }
    const kind = kindOf(unit) ?? "-"
    const nameKey = nameKeyOf(unit.type)
    const prices = Object.keys(unit).filter(field => field.startsWith("cost") && Number(unit[field]) > 0).map(field => `${field}=${String(unit[field])}`).join(",")
    const { make, buy } = blocksOf(unit, armourer)
    lines.push([unit.wodID, unit.name, kind, unit.level ?? "", nameKey, english[nameKey] ?? "", prices || "-", make ?? "ok", buy ?? "ok"].join("\t"))
    count(`kind ${kind}`)
    count(`make ${make ?? "ok"}`)
    count(`make ${make ?? "ok"} / ${String(unit.name)}`)
    count(`buy ${buy ?? "ok"}`)
}
if (!args.includes("--summary"))
    console.log(lines.join("\n"))
console.error(`${units.length} units in ${dataDir}, languages: ${Object.keys(languages).join(" ")}`)
for (const [key, n] of [...counts].sort(([a], [b]) => a.localeCompare(b)))
    console.error(`${String(n).padStart(5)}  ${key}`)
