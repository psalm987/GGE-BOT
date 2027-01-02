import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Fills apps/client/public/map-art with the game's world map pictures for the live map: each kingdom's ground, castles,
 * targets and marching armies. A file already in the folder is kept, so a picture swapped by hand survives a rerun;
 * delete a file to fetch the game's own again. apps/client/src/map-art.ts says which picture the map draws where.
 *
 * Usage: `node tools/map-art/fetch.mts`.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
const OUT = join(root, "apps", "client", "public", "map-art")
const BASE = "https://empire-html5.goodgamestudios.com/default/assets"
const require = createRequire(import.meta.url)
const assets = require(join(root, "packages", "bot-core", "assets.json")) as Record<string, string>

type Box = { left: number; top: number; width: number; height: number }
type Image = {
    extract: (box: Box) => Image
    resize: (w: number, h: number, o: { fit: "inside"; withoutEnlargement: boolean }) => Image
    composite: (layers: { input: Buffer; left: number; top: number }[]) => Image
    webp: (o: { quality: number }) => Image
    png: () => Image
    toBuffer: () => Promise<Buffer>
}
const sharp = createRequire(join(root, "packages", "bot-core", "package.json"))("sharp") as (input: Buffer) => Image

/** One picture of a game sheet, by its place in the sheet's frame list. `trimTop` cuts that many pixels off its top. */
type Sprite = { asset: string; frame?: number; trimTop?: number }
/** `on` is the island a castle stands on. */
type Art = Sprite & { size: number; on?: Sprite }

const GROUND = 512, OBJECT = 128, ARMY = 96
const castleOn = (island: number): Art => ({ asset: "CastleParts", frame: 10, size: OBJECT, on: { asset: "CastleParts", frame: island } })
const object = (asset: string): Art => ({ asset, size: OBJECT })

const ART: Record<string, Art> = {
    "ground-0": { asset: "WorldmapAssets_Classic", size: GROUND },
    "ground-1": { asset: "WorldmapAssets_Dessert", size: GROUND },
    "ground-2": { asset: "WorldmapAssets_Icecream", size: GROUND },
    "ground-3": { asset: "WorldmapAssets_Volcano", size: GROUND },
    "ground-4": { asset: "WorldmapAssets_Eiland", size: GROUND },
    "ground-10": { asset: "WorldmapAssets_Faction", size: GROUND },
    "castle-0": castleOn(4),
    "castle-1": castleOn(7),
    "castle-2": castleOn(6),
    "castle-3": castleOn(8),
    outpost: object("Outpost_Mapobject_Level4"),
    capital: object("Capital_Mapobject_Basic"),
    metropolis: object("Metropol_Mapobject_Basic"),
    "tower-0": object("Dungeon_Mapobject_Level1_Classic"),
    "tower-1": object("Dungeon_Mapobject_Level1_Dessert"),
    "tower-2": object("Dungeon_Mapobject_Level1_Icecream"),
    "tower-3": object("Dungeon_Mapobject_Level1_Volcano"),
    "storm-fort": object("Dungeon_Mapobject_Level1_Eiland"),
    "resource-island": object("Villages_Eiland"),
    "fortress-1": object("Bossdungeon_Mapobject_Dessert"),
    "fortress-2": object("Bossdungeon_Mapobject_Icecream"),
    "fortress-3": object("Bossdungeon_Mapobject_Volcano"),
    "nomad-camp": object("Nomad_Mapobject"),
    "samurai-camp": object("Samurai_Mapobject"),
    "khan-camp": object("NomadKhanCamp_Mapobject"),
    "foreign-castle": object("AlienInvasion_Mapobject"),
    "bloodcrow-castle": object("RedAlienInvasion_Mapobject"),
    "daimyo-castle": object("DaimyoCastle_Mapobject_Rank1"),
    "rift-portal": { asset: "ARE_Portal_Mapobject", frame: 2, size: OBJECT },
    army: { asset: "Army_Mapmovement_Level3_Common", trimTop: 24, size: ARMY },
    enemy: { asset: "Army_Mapmovement_Dungeon_Classic", size: ARMY },
    cart: { asset: "Market_Mapmovement_Common", size: ARMY },
    spy: { asset: "Spy_Mapmovement_Common", size: ARMY },
}

const sheets = new Map<string, Promise<{ image: Buffer; frames: number[][] }>>()
function sheetOf(asset: string) {
    const load = async () => {
        const get = async (kind: string) => {
            const response = await fetch(`${BASE}/${assets[asset]}.${kind}`)
            if (!response.ok)
                throw new Error(`${asset}.${kind} answered ${response.status}`)
            return response
        }
        const [image, layout] = await Promise.all([get("webp"), get("json")])
        return { image: Buffer.from(await image.arrayBuffer()), frames: (await layout.json() as { frames: number[][] }).frames }
    }
    const sheet = sheets.get(asset) ?? load()
    sheets.set(asset, sheet)
    return sheet
}

async function cut({ asset, frame = 0, trimTop = 0 }: Sprite) {
    const { image, frames } = await sheetOf(asset)
    const [left, top, width, height] = frames[frame] as [number, number, number, number]
    const box = { left, top: top + trimTop, width, height: height - trimTop }
    return { picture: sharp(image).extract(box), width: box.width, height: box.height }
}

async function draw(art: Art): Promise<Buffer> {
    const { picture, width, height } = await cut(art)
    let drawn = picture
    if (art.on) {
        const island = await cut(art.on)
        // The castle stands a little above the island's middle, as on the game's map.
        const rise = 18
        const blank = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${island.width}" height="${island.height + rise}"/>`)
        drawn = sharp(await sharp(blank).composite([
            { input: await island.picture.png().toBuffer(), left: 0, top: rise },
            { input: await picture.png().toBuffer(), left: Math.round((island.width - width) / 2), top: Math.max(0, Math.round((island.height + rise - height) / 2) - 6) },
        ]).png().toBuffer())
    }
    return drawn.resize(art.size, art.size, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
}

mkdirSync(OUT, { recursive: true })
const wanted = Object.entries(ART).filter(([name]) => !existsSync(join(OUT, `${name}.webp`)))
for (const [name, art] of wanted)
    writeFileSync(join(OUT, `${name}.webp`), await draw(art))
console.log(`${Object.keys(ART).length} pictures, ${Object.keys(ART).length - wanted.length} kept as they were, ${wanted.length} written`)
