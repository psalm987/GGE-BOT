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
const { recruitRules } = require("@gge/bot-core/recruitable.js") as {
    recruitRules: (items: { buildings?: unknown[]; researches?: unknown[]; sceatSkills?: unknown[]; titles?: unknown[] }) => { madeNowhere: (unit: Unit) => boolean }
}
const { parseAllowedToAttack } = require("@gge/bot-core/attackTargets.js") as { parseAllowedToAttack: (value: unknown) => AttackTarget[] | null }

export type Unit = Record<string, unknown> & { wodID: number; type: string }

type Strings = Record<string, string>
type ItemIdentity = Pick<PublishedGameItem, "id" | "kind" | "nameKey" | "name" | "level">

export const { kindOf, isUnit, nameKeyFinder, itemOf, specialOf, sameItemKey, latestVersionsOf, versionGroups } = require("@gge/bot-core/gameItems.js") as {
    kindOf: (unit: Unit) => GameItemKind | null
    isUnit: (unit: unknown) => unit is Unit
    nameKeyFinder: (english: Strings) => (type: string) => string
    itemOf: (unit: Unit, english: Strings, nameKeyOf: (type: string) => string) => ItemIdentity | null
    specialOf: (unit: Unit) => GameItemVariant | null
    sameItemKey: (item: Pick<PublishedGameItem, "kind" | "name" | "level">) => string
    latestVersionsOf: (entries: Entry[]) => Map<number, number>
    versionGroups: (units: unknown[], english: Strings) => Map<number, number[]>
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

/** The first bonus field that every entry has and no two share. */
function bonusOf(entries: Entry[]): Map<number, GameItemVariant> | null {
    for (const bonus of BONUSES) {
        const values = entries.map(e => numberOrNull(e.unit[bonus]))
        if (values.every(v => v !== null) && new Set(values).size === values.length)
            return new Map(entries.map((e, i) => [e.item.id, { kind: "bonus", bonus, value: values[i]! }]))
    }
    return null
}

export function variantsOf(entries: Entry[]): Map<number, GameItemVariant> {
    const variants = new Map<number, GameItemVariant>()
    for (const group of Map.groupBy(entries.filter(e => e.item.supersededBy === null), ({ item }) => sameItemKey(item)).values()) {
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

const readJson = (file: string): Promise<unknown> => readFile(file, "utf8").then(text => JSON.parse(text) as unknown, () => undefined)

export async function readLanguages(dataDir: string): Promise<Partial<Record<LocaleCode, Strings>>> {
    const files = await Promise.all(LocaleCode.options.map(async locale => [locale, await readJson(path.join(dataDir, "lang", `${gameLanguageOf(locale)}.json`))] as const))
    return Object.fromEntries(files.filter((file): file is [LocaleCode, Strings] => Boolean(file[1]) && typeof file[1] === "object"))
}

/** `madeNowhere` says no barracks or workshop level lists the unit and nothing enables it, as `madeNowhereIn` reads it. */
export function blocksOf(unit: Unit, armourer: Set<number>, madeNowhere: (unit: Unit) => boolean): ItemBlocks {
    const order = orderOf(unit)
    const make = "blocked" in order ? order.blocked : madeNowhere(unit) ? "otherBuilding" : null
    return { make, buy: armourer.has(unit.wodID) ? null : "notSold" }
}

const asRows = (rows: unknown) => Array.isArray(rows) ? rows : []

/**
 * Whether no castle ever makes a unit or any other version of it, by the buildings, research, Sceat skills and titles in
 * `dataDir` (recruitable.js). A picker shows a unit's versions as one item, which Recruit and tools orders as the
 * version the castle can make, so one version made somewhere keeps the item.
 */
export async function madeNowhereIn(dataDir: string, units: unknown[], english: Strings) {
    const [buildings, researches, sceatSkills, titles] = await Promise.all(["buildings", "researches", "sceatSkills", "titles"].map(name => readJson(path.join(dataDir, "items", `${name}.json`))))
    const { madeNowhere } = recruitRules({ buildings: asRows(buildings), researches: asRows(researches), sceatSkills: asRows(sceatSkills), titles: asRows(titles) })
    const byId = new Map(units.filter(isUnit).map(unit => [unit.wodID, unit]))
    const groups = versionGroups(units, english)
    return (unit: Unit) => (groups.get(unit.wodID) ?? [unit.wodID]).every(id => madeNowhere(byId.get(id)!))
}

export async function readGameItems(dataDir: string): Promise<PublishedGameItem[]> {
    const units = await readJson(path.join(dataDir, "items", "units.json"))
    if (!Array.isArray(units))
        throw new Error(`no units file in ${dataDir}`)
    const languages = await readLanguages(dataDir)
    const english = languages.en ?? {}
    const nameKeyOf = nameKeyFinder(english)
    const armourer = armourerTools(await readJson(path.join(dataDir, "items", "packages.json")))
    const madeNowhere = await madeNowhereIn(dataDir, units, english)
    const assets = require("@gge/bot-core/assets.json") as Strings
    const entries: Entry[] = []
    for (const unit of units) {
        if (!isUnit(unit))
            continue
        const item = itemOf(unit, english, nameKeyOf)
        if (!item)
            continue
        const names = Object.fromEntries(Object.entries(languages).flatMap(([locale, strings]) => typeof strings?.[item.nameKey] === "string" ? [[locale, strings[item.nameKey]]] : []))
        entries.push({ unit, item: {
            ...item, names, fameBonus: numberOrNull(unit.fameBonus), blocked: blocksOf(unit, armourer, madeNowhere),
            image: assets[`${unit.name}_${unit.group}_${unit.type}`] ?? null, variant: null, supersededBy: null,
            attackTargets: attackTargetsOf(unit),
        } })
    }
    const latest = latestVersionsOf(entries)
    const versioned = entries.map(({ unit, item }) => ({ unit, item: { ...item, supersededBy: latest.get(item.id) ?? null } }))
    const variants = variantsOf(versioned)
    return versioned.map(({ item }) => ({ ...item, variant: variants.get(item.id) ?? null }))
}

export async function publishGameItems(db: Db, items: PublishedGameItem[]) {
    await db.transaction(async tx => {
        for (const item of items)
            await tx.insert(gameItems).values({ ...item, updatedAt: new Date() })
                .onConflictDoUpdate({ target: gameItems.id, set: { ...item, updatedAt: sql`now()` } })
        await tx.delete(gameItems).where(notInArray(gameItems.id, items.map(i => i.id)))
    })
}
