import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Fills apps/client/public/store-art with the game's picture of every priced package and of every currency a package
 * is priced in, shrunk to fit 64 pixels, as the game's shop window draws them (packages/bot-core/packageRewards.js).
 * Packages share pictures, so each is one file named by its game assets, back to front and joined by `__`
 * (`Collectable_BG_rarity_1__Collectable_HoL8BoxLittle.webp`). `_map.json` lists the package ids each file shows
 * (`packages`, by file) and the file of each currency key (`currencies`), and `_names.csv` lists every file with what
 * it shows (file, kind, English name of one package or currency, game assets).
 *
 * It does the same for every prize the two wheels list, and for every currency and relic: `prizes` in the map gives the file of
 * each prize id (packages/bot-core/prizeNames.js). A wheel's troops and tools are left to tools/item-icons.
 *
 * To swap a picture, replace its file with another webp of the same name. A file already in the folder is kept, so a
 * swapped picture survives a rerun; delete a file to fetch the game's own again. A package or currency the game draws
 * from parts (relics, material sacks, VIP, coins, rubies) has no file, and the Store shows its own glyph for it.
 *
 * Usage: `node tools/store-art/fetch.mts [outDir]`.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(root, "apps", "client", "public", "store-art")
const BASE = "https://empire-html5.goodgamestudios.com"
const SIZE = 64
const require = createRequire(import.meta.url)
type Row = Record<string, unknown>
type Tables = Record<"packages" | "buildings" | "constructionItems" | "equipments" | "lootBoxes", Map<string, Row>>
const { gameTables, packageLayers, packageNameFinder, rewardLayers, rewardNameId, textKeyFinder, currencyAsset, currencyRowFinder } = require(join(root, "packages", "bot-core", "packageRewards.js")) as {
    gameTables: (items: Record<string, unknown>) => Tables
    packageLayers: (pack: Row, tables: Tables, hasAsset: (asset: string) => boolean) => string[]
    packageNameFinder: (tables: Tables, english: Record<string, string>, unitNameKey: (type: string) => string) => (pack: Row) => { nameKey: string } | undefined
    rewardLayers: (reward: Row) => string[]
    rewardNameId: (reward: Row, tables: Tables, unitNameKey: (type: string) => string) => { id: string } | undefined
    textKeyFinder: (english: Record<string, string>) => (id: string) => string | undefined
    currencyAsset: (currency: Row) => string
    currencyRowFinder: (tables: Tables) => (key: string) => Row | undefined
}
const { costsOf } = require(join(root, "packages", "bot-core", "shopView.js")) as { costsOf: (pack: Row) => { currency: string }[] }
const { nameKeyFinder } = require(join(root, "packages", "bot-core", "gameItems.js")) as { nameKeyFinder: (english: Record<string, string>) => (type: string) => string }
type Image = {
    resize: (w: number, h: number, o: { fit: "inside"; withoutEnlargement?: boolean }) => Image
    extract: (region: { left: number; top: number; width: number; height: number }) => Image
    composite: (layers: { input: Buffer; gravity: "center" }[]) => Image
    metadata: () => Promise<{ width: number; height: number }>
    png: () => Image
    webp: (o: { quality: number }) => Image
    toBuffer: () => Promise<Buffer>
}
const sharp = createRequire(join(root, "packages", "bot-core", "package.json"))("sharp") as (input: Buffer) => Image

async function fetchOk(url: string) {
    const response = await fetch(url)
    if (!response.ok)
        throw new Error(`${url} answered ${response.status}`)
    return response
}

/** The game's asset list, `name → path`, from the live client's `ggs.dll`, which fills it in `ItemVersions.fill`. */
async function liveAssets() {
    const page = await (await fetchOk(`${BASE}/default/index.html`)).text()
    const dll = /dll\/ggs\.dll\.[0-9a-f]+\.js/.exec(page)?.[0]
    if (!dll)
        throw new Error("the game's index.html names no ggs.dll")
    const source = await (await fetchOk(`${BASE}/default/${dll}`)).text()
    return new Map([...source.matchAll(/this\.assets\.([A-Za-z0-9_]+)="([^"]+)"/g)].map(([, name, path]) => [name!, path!]))
}

const version = (await (await fetchOk(`${BASE}/default/items/ItemsVersion.properties`)).text()).split("=").at(-1)!.trim()
const items = await (await fetchOk(`${BASE}/default/items/items_v${version}.json`)).json() as Record<string, unknown>
const { languages } = await (await fetchOk(`${BASE}/config/languages/version.json`)).json() as { languages: Record<string, string> }
const english = await (await fetchOk(`${BASE}/config/languages/${languages.en}/en.json`)).json() as Record<string, string>
const assets = await liveAssets()

const tables = gameTables(items)
const nameOf = packageNameFinder(tables, english, nameKeyFinder(english))
const currencyRowOf = currencyRowFinder(tables)
/** Icons the game keeps as pieces of one shared sheet, by the sheet's asset name. */
const SHEET_ICONS: Record<string, string> = Object.fromEntries(["Icon_Currency_Big", "Icon_C2_Big", "Icon_XP_Big", "Icon_VipTime", "Icon_VipPoints"].map(icon => [icon, "CastleInterfaceElements_Icons"]))
const priced = (items.packages as Row[]).filter(pack => costsOf(pack).length > 0)

type Picture = { file: string; kind: string; name: string; layers: string[] }
const pictures = new Map<string, Picture>()
const map = { packages: {} as Record<string, string>, currencies: {} as Record<string, string>, prizes: {} as Record<string, string> }
const add = (layers: string[], kind: string, name: string) => {
    const file = layers.join("__")
    if (!pictures.has(file))
        pictures.set(file, { file, kind, name, layers })
    return file
}
for (const pack of priced) {
    const layers = packageLayers(pack, tables, asset => assets.has(asset))
    const named = nameOf(pack)
    if (layers.length)
        map.packages[String(pack.packageID)] = add(layers, "package", named ? english[named.nameKey]! : `Package ${pack.packageID}`)
}
for (const currency of new Set(priced.flatMap(pack => costsOf(pack).map(cost => cost.currency)))) {
    const row = currencyRowOf(currency)
    const asset = row && currencyAsset(row)
    if (asset && assets.has(asset))
        map.currencies[currency] = add([asset], "currency", english[`currency_name_${String(row.assetName || row.Name)}`] ?? currency)
}

const textKeyOf = textKeyFinder(english)
/** A photo of a person the game left as a placeholder, not art. */
const NOT_ART = "Collectable_Currency_DailyDutyPoints"
const addPrize = (id: string, layers: string[], name: string | undefined) => {
    if (layers.length && !layers.includes(NOT_ART) && layers.every(layer => assets.has(layer) || layer in SHEET_ICONS))
        map.prizes[id] = add(layers, "prize", name ?? id)
}
/** A prize that is a row of `table`, by the id it has there. */
const addRow = (id: string, type: string, field: string, table: Map<string, Row>, key: string) => {
    const reward = { type, [field]: table.get(key) }
    const nameId = rewardNameId(reward, tables, nameKeyFinder(english))?.id
    addPrize(id, rewardLayers(reward), nameId && english[textKeyOf(nameId) ?? ""])
}
const listOf = (value: unknown) => value === undefined ? [] : String(value).split(",").map(part => part.split("+")[0]!)
const wheelRewards = new Set([...items.luckywheelrewardsets as Row[], ...items.saleDaysLuckyWheelRewardSets as Row[]].flatMap(set => listOf(set.rewardIDs)))
for (const reward of (items.rewards as Row[]).filter(row => wheelRewards.has(String(row.rewardID)))) {
    for (const key of listOf(reward.constructionItemIDs)) addRow(`buildItem:${key}`, "constructionItem", "item", tables.constructionItems, key)
    for (const key of listOf(reward.lootBox)) addRow(`box:${key}`, "lootBox", "lootBox", tables.lootBoxes, key)
    for (const key of listOf(reward.equipmentIDs)) addRow(`equipment:${key}`, "equipment", "equipment", tables.equipments, key)
    for (const key of listOf(reward.decoWodID)) addRow(`building:${key}`, "building", "building", tables.buildings, key)
}
// Every currency, as a wheel pays some its reward sets don't list, its own ticket among them.
for (const row of items.currencies as Row[])
    if (row.JSONKey) addPrize(`currency:${String(row.JSONKey)}`, [currencyAsset(row)], english[textKeyOf(`currency_name_${String(row.assetName || row.Name)}`) ?? ""])
// The client picks a relic gem's look by its id, 7 to 10; one look stands for all four here.
const RELIC_TIERS = [1, 2, 3, 4, 5, 6, 7]
for (const { id, wearerID, slotID, isGem } of items.relicTypes as Row[])
    for (const tier of RELIC_TIERS)
        if (isGem === "1") addPrize(`relicGem:${String(id)}-${tier}`, [`Relic_Gem_${String(wearerID)}_7_${tier}`], english.relicequip_dialog_category_relicGem)
        else addPrize(`relic:${String(id)}-${tier}`, [`Relic_Equipment_${String(wearerID)}_${String(slotID)}_${tier}`], english[`relicequip_tier${tier}_slot${String(slotID)}_name`])
for (const [id, icon, name] of [["C1", "Icon_Currency_Big", "Coins"], ["C2", "Icon_C2_Big", "Rubies"], ["XP", "Icon_XP_Big", "Experience points"], ["VT", "Icon_VipTime", "VIP time"], ["VP", "Icon_VipPoints", "VIP points"]] as const)
    addPrize(`amount:${id}`, [icon], name)

/** `front` laid over `back`, centred and shrunk to fit it. */
async function stack(back: Buffer, front: Buffer[]) {
    if (!front.length)
        return back
    const { width, height } = await sharp(back).metadata()
    const fitted = await Promise.all(front.map(layer => sharp(layer).resize(width, height, { fit: "inside" }).png().toBuffer()))
    return sharp(back).composite(fitted.map(input => ({ input, gravity: "center" }))).png().toBuffer()
}

type Sheet = { frames?: number[][]; animations?: Record<string, unknown> }

/**
 * One layer as a PNG, cut from its sprite sheet. The client lays a sheet's frames out with a script this tool doesn't
 * run, so it guesses: a sheet with named frames is a backdrop and the picture drawn on it, both centred, as unique
 * equipment is; a sheet of `BMP_` pieces, such as a troop drawn in parts, shows its largest piece.
 */
async function layerImage(asset: string) {
    const url = `${BASE}/default/assets/${assets.get(asset)!}`
    const sheet = Buffer.from(await (await fetchOk(`${url}.webp`)).arrayBuffer())
    const { frames = [], animations = {} } = await fetch(`${url}.json`).then(response => response.ok ? response.json() as Promise<Sheet> : {}, () => ({}))
    const cut = ([left, top, width, height]: number[]) => sharp(sheet).extract({ left: left!, top: top!, width: width!, height: height! }).png().toBuffer()
    if (!frames.length)
        return sharp(sheet).png().toBuffer()
    if (Object.keys(animations).some(name => !name.startsWith("BMP_"))) {
        const [back, ...front] = await Promise.all(frames.map(cut))
        return stack(back!, front)
    }
    const largest = frames.reduce((best, frame) => frame[2]! * frame[3]! > best[2]! * best[3]! ? frame : best)
    return cut(largest)
}

/** An icon cut from the sheet it shares with others: the first piece the sheet's own script draws for it. */
async function sheetIcon(icon: string) {
    const url = `${BASE}/default/assets/${assets.get(SHEET_ICONS[icon]!)!}`
    const [script, sheet, image] = await Promise.all([
        fetchOk(`${url}.js`).then(response => response.text()),
        fetchOk(`${url}.json`).then(response => response.json() as Promise<{ frames: number[][]; animations: Record<string, { frames: number[] }> }>),
        fetchOk(`${url}.webp`).then(response => response.arrayBuffer()),
    ])
    const piece = script.split(`__fname="${icon}"`)[1]?.match(/__fname="(BMP_\w+)"/)?.[1]
    const frame = piece && sheet.frames[sheet.animations[piece]?.frames[0] ?? -1]
    if (!frame)
        throw new Error("not in its sheet")
    const [left, top, width, height] = frame
    return sharp(Buffer.from(image)).extract({ left: left!, top: top!, width: width!, height: height! }).png().toBuffer()
}

async function picture(layers: string[]) {
    const [back, ...front] = await Promise.all(layers.map(layer => layer in SHEET_ICONS ? sheetIcon(layer) : layerImage(layer)))
    const flat = await stack(back!, front)
    return sharp(flat).resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
}

mkdirSync(OUT, { recursive: true })
const wanted = [...pictures.values()].filter(({ file }) => !existsSync(join(OUT, `${file}.webp`)))
let written = 0
const failed: string[] = []
const queue = [...wanted]
await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
        try {
            writeFileSync(join(OUT, `${next.file}.webp`), await picture(next.layers))
            written++
        } catch (error) {
            failed.push(`${next.file} (${(error as Error).message})`)
        }
    }
}))

const onDisk = new Set(readdirSync(OUT).filter(name => name.endsWith(".webp")).map(name => name.slice(0, -".webp".length)))
const packagesByFile: Record<string, number[]> = {}
for (const [pid, file] of Object.entries(map.packages))
    if (onDisk.has(file))
        (packagesByFile[file] ??= []).push(Number(pid))
const currencies = Object.fromEntries(Object.entries(map.currencies).filter(([, file]) => onDisk.has(file)))
const prizes = Object.fromEntries(Object.entries(map.prizes).filter(([, file]) => onDisk.has(file)))
writeFileSync(join(OUT, "_map.json"), JSON.stringify({ packages: packagesByFile, currencies, prizes }) + "\n")
const csv = (value: string) => /[",\n]/.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value
const listed = [...pictures.values()].filter(({ file }) => onDisk.has(file)).sort((a, b) => a.file.localeCompare(b.file))
writeFileSync(join(OUT, "_names.csv"), ["file,kind,name,assets", ...listed.map(p => [`${p.file}.webp`, p.kind, p.name, p.layers.join(" ")].map(csv).join(","))].join("\n") + "\n")

const bytes = [...onDisk].reduce((sum, file) => sum + statSync(join(OUT, `${file}.webp`)).size, 0)
console.log(`${pictures.size} pictures for ${Object.keys(map.packages).length} of ${priced.length} priced packages and ${Object.keys(map.currencies).length} currencies`)
console.log(`${pictures.size - wanted.length} kept as they were, ${written} written, ${onDisk.size} files of ${bytes} bytes in all`)
if (failed.length)
    console.log(`not made: ${failed.join(", ")}`)
