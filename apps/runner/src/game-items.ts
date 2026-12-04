import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { notInArray, sql } from "drizzle-orm"
import { GameItemBonus, LocaleCode, type AttackTarget, type GameItemKind, type GameItemVariant, type ItemBlock, type ItemBlocks, type PublishedGameItem } from "@gge/contracts"
import { gameItems, type Db } from "@gge/db"
import { gameLanguageOf } from "./game-data.ts"

const require = createRequire(import.meta.url)
const { orderOf, armourerTools } = require("@gge/bot-core/orderable.js") as {
    orderOf: (unit: unknown) => { list: 0 | 1 } | { blocked: ItemBlock }
    armourerTools: (packages: unknown) => Set<number>
}
const { parseAllowedToAttack } = require("@gge/bot-core/attackTargets.js") as { parseAllowedToAttack: (value: unknown) => AttackTarget[] | null }

export type Unit = Record<string, unknown> & { wodID: number; type: string }

export const isUnit = (unit: unknown): unit is Unit => {
    const u = unit as Partial<Unit> | null
    return Number.isInteger(u?.wodID) && typeof u?.type === "string" && u.type !== ""
}

/** Support tools take slot type 10; a banner is whatever has a glory bonus; a tool is a plain attack or defence one. */
export function kindOf(unit: Unit): GameItemKind | null {
    if (unit.role === "melee" || unit.role === "ranged")
        return "troop"
    if (String(unit.slotTypes ?? "").split(",").includes("10"))
        return "supportTool"
    if (Number(unit.fameBonus) > 0)
        return "banner"
    if (unit.typ === "Attack" || unit.typ === "Defence")
        return "tool"
    return null
}

/** Where the unit may attack; null when it may go anywhere or its `allowedToAttack` can't be read. */
const attackTargetsOf = (unit: Unit) => {
    const pairs = parseAllowedToAttack(unit.allowedToAttack)
    return pairs?.length ? pairs : null
}

const numberOrNull = (value: unknown) => {
    const n = Number(value)
    return value === undefined || value === "" || !Number.isFinite(n) ? null : n
}

export type Entry = { unit: Unit; item: PublishedGameItem }

const BONUSES = GameItemBonus.options

/** Jade tools carry their tier as the last digit of the type's second comment; battleground tools are the Maya copies of workshop defence tools. */
function specialOf({ comment1, comment2 }: Unit): GameItemVariant | null {
    const tier = /(\d)$/.exec(String(comment2 ?? "").trim())
    if (String(comment1 ?? "").includes("Jade") && tier)
        return { kind: "jade", tier: Number(tier[1]) }
    return String(comment1 ?? "").trim() === "Battleground" ? { kind: "battleground" } : null
}

/** The first bonus field that every entry has and no two share. */
function bonusOf(entries: Entry[]): Map<number, GameItemVariant> | null {
    for (const bonus of BONUSES) {
        const values = entries.map(e => numberOrNull(e.unit[bonus]))
        if (values.every(v => v !== null) && new Set(values).size === values.length)
            return new Map(entries.map((e, i) => [e.item.id, { kind: "bonus", bonus, value: values[i]! }]))
    }
    return null
}

const groupsOf = (entries: Entry[]) => Map.groupBy(entries, ({ item }) => `${item.kind}\0${item.name}\0${item.level ?? 0}`).values()

/**
 * The true versions among items sharing a kind, name and level: each item that a later one of the group names as its
 * `downgradeWodID`, mapped to the highest version up that chain. Jade and battleground tools are other items, not versions.
 * Level 0 and no level are the same.
 */
export function supersededOf(entries: Entry[]): Map<number, number> {
    const superseded = new Map<number, number>()
    for (const group of groupsOf(entries)) {
        const versions = group.filter(e => !specialOf(e.unit))
        const upgrades = Map.groupBy(versions, e => numberOrNull(e.unit.downgradeWodID))
        // Only an item with one upgrade in the group has a highest version; a fork leaves both branches shown.
        const upgradeOf = (id: number) => upgrades.get(id)?.length === 1 ? upgrades.get(id)![0]!.item.id : undefined
        for (const { item: { id } } of versions) {
            let top = id
            for (const seen = new Set<number>(); upgradeOf(top) !== undefined && !seen.has(top); top = upgradeOf(top)!)
                seen.add(top)
            if (top !== id)
                superseded.set(id, top)
        }
    }
    return superseded
}

/**
 * Tells apart the items that share a kind, name and level, since a picker shows only those. Jade and battleground
 * tools are named first, then the one bonus that differs. Pass only the items a picker shows, without the ones
 * `supersededOf` hides. Level 0 and no level are the same.
 */
export function variantsOf(entries: Entry[]): Map<number, GameItemVariant> {
    const variants = new Map<number, GameItemVariant>()
    for (const group of groupsOf(entries)) {
        if (group.length < 2)
            continue
        for (const entry of group) {
            const special = specialOf(entry.unit)
            if (special)
                variants.set(entry.item.id, special)
        }
        const rest = group.filter(e => !variants.has(e.item.id))
        if (rest.length < 2)
            continue
        for (const [id, variant] of bonusOf(rest) ?? [])
            variants.set(id, variant)
    }
    return variants
}

type Strings = Record<string, string>

const readJson = (file: string): Promise<unknown> => readFile(file, "utf8").then(text => JSON.parse(text) as unknown, () => undefined)

export async function readLanguages(dataDir: string): Promise<Partial<Record<LocaleCode, Strings>>> {
    const files = await Promise.all(LocaleCode.options.map(async locale => [locale, await readJson(path.join(dataDir, "lang", `${gameLanguageOf(locale)}.json`))] as const))
    return Object.fromEntries(files.filter((file): file is [LocaleCode, Strings] => Boolean(file[1]) && typeof file[1] === "object"))
}

/** The game's name keys don't always share a unit type's case: "ScaleBoundGuardian" is named by "ScaleboundGuardian_name". */
export function nameKeyFinder(english: Strings) {
    const byLowerCase = new Map(Object.keys(english).filter(key => key.endsWith("_name")).map(key => [key.toLowerCase(), key]))
    return (type: string) => [`${type}_name`, `${type[0]!.toLowerCase()}${type.slice(1)}_name`].find(key => key in english)
        ?? byLowerCase.get(`${type}_name`.toLowerCase()) ?? `${type}_name`
}

export function blocksOf(unit: Unit, armourer: Set<number>): ItemBlocks {
    const order = orderOf(unit)
    return { make: "blocked" in order ? order.blocked : null, buy: armourer.has(unit.wodID) ? null : "notSold" }
}

export async function readGameItems(dataDir: string): Promise<PublishedGameItem[]> {
    const units = await readJson(path.join(dataDir, "items", "units.json"))
    if (!Array.isArray(units))
        throw new Error(`no units file in ${dataDir}`)
    const languages = await readLanguages(dataDir)
    const english = languages.en ?? {}
    const nameKeyOf = nameKeyFinder(english)
    const armourer = armourerTools(await readJson(path.join(dataDir, "items", "packages.json")))
    const assets = require("@gge/bot-core/assets.json") as Strings
    const entries: Entry[] = []
    for (const unit of units) {
        if (!isUnit(unit))
            continue
        const kind = kindOf(unit)
        if (!kind)
            continue
        const { type } = unit
        const nameKey = nameKeyOf(type)
        const names = Object.fromEntries(Object.entries(languages).flatMap(([locale, strings]) => typeof strings?.[nameKey] === "string" ? [[locale, strings[nameKey]]] : []))
        entries.push({ unit, item: {
            id: unit.wodID, kind, nameKey, name: english[nameKey] ?? type, names,
            level: numberOrNull(unit.level), fameBonus: numberOrNull(unit.fameBonus), blocked: blocksOf(unit, armourer),
            image: assets[`${unit.name}_${unit.group}_${type}`] ?? null, variant: null, supersededBy: null,
            attackTargets: attackTargetsOf(unit),
        } })
    }
    const superseded = supersededOf(entries)
    const variants = variantsOf(entries.filter(e => !superseded.has(e.item.id)))
    return entries.map(({ item }) => ({ ...item, variant: variants.get(item.id) ?? null, supersededBy: superseded.get(item.id) ?? null }))
}

export async function publishGameItems(db: Db, items: PublishedGameItem[]) {
    await db.transaction(async tx => {
        for (const item of items)
            await tx.insert(gameItems).values({ ...item, updatedAt: new Date() })
                .onConflictDoUpdate({ target: gameItems.id, set: { ...item, updatedAt: sql`now()` } })
        await tx.delete(gameItems).where(notInArray(gameItems.id, items.map(i => i.id)))
    })
}
