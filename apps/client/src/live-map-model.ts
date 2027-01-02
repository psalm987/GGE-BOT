import {
    MODULES, marchProgress,
    type AccountCastle, type AutoStationStatus, type MarchKind, type ModuleDef, type PluginSettings, type PluginState, type PluginStates, type ReadBackMovement,
    type SeenPlace, type StationPhase, type StationThreat,
} from "@gge/contracts"
import { countdown, isStationed } from "./live-view-model.ts"

export type Point = { x: number; y: number }
/** A part of a kingdom's map in map units, as an SVG viewBox. */
export type View = { x: number; y: number; w: number; h: number }

/** How a march is drawn, from the bottom layer up: attacks on the account sit on top of everything else. */
export const MARCH_LAYERS = ["other", "allyAttacked", "spy", "support", "ownOther", "transfer", "return", "station", "attack", "raid", "incoming"] as const
export type MarchStyle = (typeof MARCH_LAYERS)[number]
const OWN_STYLE: Record<MarchKind, MarchStyle> = { attack: "attack", station: "station", return: "return", market: "transfer", transfer: "transfer", spy: "spy", other: "ownOther" }

/** The account's own marches by what they are; anyone else's by whose they are, with spies and the game's own attacks apart. */
export function marchStyle({ side, kind, byGame }: ReadBackMovement): MarchStyle {
    if (side === "own") return OWN_STYLE[kind]
    if (side === "incoming") return byGame ? "raid" : "incoming"
    return kind === "spy" ? "spy" : side
}

/** Where a march is at `now`: along its line by the share of the way behind it, at its target once it arrived. */
export function marchAt(march: ReadBackMovement, now: number): Point {
    const share = marchProgress(march, now)
    return { x: march.from.x + (march.to.x - march.from.x) * share, y: march.from.y + (march.to.y - march.from.y) * share }
}

/** The clock a march shows: time to its landing, or to when an army that stays at its target leaves. */
export function marchClock(march: ReadBackMovement, now: number): { until: "landsIn" | "leavesIn"; time: string } {
    return isStationed(march, now) && march.stationedUntil !== null
        ? { until: "leavesIn", time: countdown(march.stationedUntil - now) }
        : { until: "landsIn", time: countdown(march.arrivesAt - now) }
}

/** The kingdoms with a castle or a march in them, in the game's order. */
export const mapKingdoms = (castles: readonly AccountCastle[], marches: readonly ReadBackMovement[]) =>
    [...new Set([...castles.map(c => c.kingdom), ...marches.map(m => m.kingdom)])].sort((a, b) => a - b)

/** The kingdom the map opens on: where the next attack on the account lands, else the first. */
export function firstKingdom(kingdoms: readonly number[], marches: readonly ReadBackMovement[]): number | undefined {
    const [next] = marches.filter(m => m.side === "incoming").sort((a, b) => a.arrivesAt - b.arrivesAt)
    return next?.kingdom ?? kingdoms[0]
}

export type MapCastle = AccountCastle & { attacked: boolean }
export type MapMarch = ReadBackMovement & { style: MarchStyle }
/** `name` is a player's castle's, when a march told it. */
export type MapPlace = SeenPlace & { name: string | null }
/** `places` are the targets on the map: those the bot has seen and those a march is heading for or coming from. */
export type KingdomMap = { castles: MapCastle[]; marches: MapMarch[]; places: MapPlace[]; frame: View; bounds: View }

/** The map's width to its height. */
export const MAP_ASPECT = 4 / 3
/** The least a frame spans, in map units, so a lone castle has room around it. */
const MIN_SPAN = 80
/** A kingdom's map runs from 0 to this on both axes. */
const KINGDOM_SPAN = 1300

const placeKey = (kingdom: number, { x, y }: Point) => `${kingdom}:${x}:${y}`

/** The smallest view in the map's shape that holds every point with a margin, centred on them. */
function frameAround(points: readonly Point[]): View {
    const xs = points.length ? points.map(p => p.x) : [0, KINGDOM_SPAN]
    const ys = points.length ? points.map(p => p.y) : [0, KINGDOM_SPAN]
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    const margin = Math.max(MIN_SPAN / 4, 0.1 * Math.max(maxX - minX, maxY - minY))
    let w = Math.max(MIN_SPAN, maxX - minX + 2 * margin)
    let h = Math.max(MIN_SPAN / MAP_ASPECT, maxY - minY + 2 * margin)
    if (w / h < MAP_ASPECT) w = h * MAP_ASPECT
    else h = w / MAP_ASPECT
    return { x: (minX + maxX - w) / 2, y: (minY + maxY - h) / 2, w, h }
}

/** The smallest view in the map's shape that holds all of `frame` and every one of `places` with a margin. */
function boundsAround(frame: View, places: readonly Point[]): View {
    if (!places.length) return frame
    const around = frameAround(places)
    const [left, top] = [Math.min(frame.x, around.x), Math.min(frame.y, around.y)]
    const [right, bottom] = [Math.max(frame.x + frame.w, around.x + around.w), Math.max(frame.y + frame.h, around.y + around.h)]
    const w = Math.max(right - left, (bottom - top) * MAP_ASPECT)
    return { x: (left + right - w) / 2, y: (top + bottom - w / MAP_ASPECT) / 2, w, h: w / MAP_ASPECT }
}

/** One kingdom's castles and marches, attacks on the account drawn last, the view that frames them all, and the bounds a player can move it in, which also hold the places the bot has seen. */
export function kingdomMap(kingdom: number, castles: readonly AccountCastle[], marches: readonly ReadBackMovement[], seen: readonly SeenPlace[] = []): KingdomMap {
    const here = marches.filter(m => m.kingdom === kingdom).map(m => ({ ...m, style: marchStyle(m) }))
        .sort((a, b) => MARCH_LAYERS.indexOf(a.style) - MARCH_LAYERS.indexOf(b.style))
    const attacked = new Set(here.filter(m => m.side === "incoming").map(m => placeKey(kingdom, m.to)))
    const mine = castles.filter(c => c.kingdom === kingdom).map(c => ({ ...c, attacked: attacked.has(placeKey(kingdom, c)) }))
    const places = new Map<string, MapPlace>()
    for (const { type, x, y, name } of [...seen.filter(place => place.kingdom === kingdom).map(place => ({ ...place, name: null })), ...here.flatMap(m => [m.from, m.to])])
        places.set(placeKey(kingdom, { x, y }), { kingdom, type, x, y, name })
    for (const castle of mine) places.delete(placeKey(kingdom, castle))
    const frame = frameAround([...mine, ...here.flatMap(m => [m.from, m.to])])
    return { castles: mine, marches: here, places: [...places.values()].sort((a, b) => a.y - b.y), frame, bounds: boundsAround(frame, [...places.values()]) }
}

/** At most this deep a zoom, as a share of the kingdom's bounds. */
const MAX_ZOOM = 16

const clampView = (view: View, frame: View): View => ({
    ...view,
    x: Math.min(Math.max(view.x, frame.x), frame.x + frame.w - view.w),
    y: Math.min(Math.max(view.y, frame.y), frame.y + frame.h - view.h),
})

/** The view zoomed by `factor` (above 1 is closer) with `focus` kept where it is, between the whole of `frame` and a sixteenth of it. */
export function zoomView(view: View, factor: number, focus: Point, frame: View): View {
    const w = Math.min(frame.w, Math.max(frame.w / MAX_ZOOM, view.w / factor))
    const scale = w / view.w
    return clampView({ x: focus.x - (focus.x - view.x) * scale, y: focus.y - (focus.y - view.y) * scale, w, h: view.h * scale }, frame)
}

/** The view moved by `dx`, `dy` map units, stopping at the frame's edge. */
export const panView = (view: View, dx: number, dy: number, frame: View): View => clampView({ ...view, x: view.x + dx, y: view.y + dy }, frame)

/** Where a castle's name sits below its picture, and the other slot above it, as screen-pixel baselines past the picture's edge. */
const LABEL_SLOTS = { below: 12, above: -4 }
const LABEL_HEIGHT = 14
const LABEL_CHAR_WIDTH = 7

/**
 * The baseline offset in screen pixels for each castle's name, by castle id, with each castle's picture reaching `reach` pixels from its place. A castle whose name fits nowhere is left out. Attacked castles
 * choose first, then the rest in order. A name takes the first slot that overlaps no name already placed, so close
 * castles keep their names where they fit and the rest show as the map zooms in.
 */
export function castleLabels(castles: readonly MapCastle[], unitsPerPixel: number, reach: number): Map<number, number> {
    const placed: { left: number; right: number; top: number; bottom: number }[] = []
    const offsets = new Map<number, number>()
    for (const castle of [...castles].sort((a, b) => Number(b.attacked) - Number(a.attacked))) {
        const half = castle.name.length * LABEL_CHAR_WIDTH / 2
        const [cx, cy] = [castle.x / unitsPerPixel, castle.y / unitsPerPixel]
        const slot = [reach + LABEL_SLOTS.below, LABEL_SLOTS.above - reach].find(dy => {
            const box = { left: cx - half, right: cx + half, top: cy + dy - LABEL_HEIGHT + 3, bottom: cy + dy + 3 }
            return placed.every(other => box.left >= other.right || other.left >= box.right || box.top >= other.bottom || other.top >= box.bottom)
        })
        if (slot === undefined) continue
        offsets.set(castle.id, slot)
        placed.push({ left: cx - half, right: cx + half, top: cy + slot - LABEL_HEIGHT + 3, bottom: cy + slot + 3 })
    }
    return offsets
}

export type PlanCastle = { kingdom: number; name: string | null; x: number; y: number }
/** What happens to a threatened castle's troops: Auto Station's plan, or none because it is off, the bot is stopped, or it doesn't list the castle. */
export type CastlePlan = { kind: "station"; threat: StationThreat } | { kind: "off" } | { kind: "stopped" } | { kind: "noPlan" }
export type ThreatPlan = { castle: PlanCastle; attacks: ReadBackMovement[]; plan: CastlePlan }

/** Whether Auto Station is on and the bot running, switched off by the player, or not running because the bot is stopped. */
export type StationMode = "on" | "off" | "stopped"

/**
 * Each castle under attack, or with troops Auto Station moved away, with the attacks on it soonest first and what
 * happens to its troops. The game's own attacks are left out, as Auto Station moves no troops for them. The castle attacked first comes first; castles with no attack on their way come last.
 */
export function threatPlans(marches: readonly ReadBackMovement[], status: AutoStationStatus | null, station: StationMode,
    castles: readonly AccountCastle[], now: number): ThreatPlan[] {
    const attacks = new Map<string, ReadBackMovement[]>()
    for (const march of marches.filter(m => m.side === "incoming" && !m.byGame && m.arrivesAt > now).sort((a, b) => a.arrivesAt - b.arrivesAt)) {
        const key = placeKey(march.kingdom, march.to)
        attacks.set(key, [...attacks.get(key) ?? [], march])
    }
    const named = (kingdom: number, at: Point) => castles.find(c => c.kingdom === kingdom && c.x === at.x && c.y === at.y)?.name ?? null
    const plans: ThreatPlan[] = (station === "on" ? status?.threats ?? [] : []).map(threat => ({
        castle: { kingdom: threat.kingdom, name: threat.name, x: threat.x, y: threat.y },
        attacks: attacks.get(placeKey(threat.kingdom, threat)) ?? [],
        plan: { kind: "station", threat },
    }))
    const planned = new Set(plans.map(p => placeKey(p.castle.kingdom, p.castle)))
    for (const [key, list] of attacks) {
        if (planned.has(key)) continue
        const { kingdom, to } = list[0]!
        plans.push({ castle: { kingdom, name: named(kingdom, to) ?? to.name, x: to.x, y: to.y }, attacks: list, plan: { kind: station === "on" ? "noPlan" : station } })
    }
    const landing = (plan: ThreatPlan) => plan.attacks[0]?.arrivesAt ?? Infinity
    return plans.sort((a, b) => landing(a) - landing(b))
}

/** The bot catalog's status line for a threat, so the map says it in the words of Auto Station's status pill. */
export function planSentence(threat: StationThreat): { key: string; params: Record<string, string> } {
    const castle = threat.name
    const at = (time: number) => new Date(time).toISOString()
    switch (threat.phase) {
        case "threatened": return { key: "statusStationThreat", params: { castle, at: at(threat.leavesAt ?? threat.landsAt ?? Date.now()) } }
        case "evacuating": return { key: "statusStationEvacuating", params: { castle } }
        case "stationed": case "restored": case "recalling":
            return threat.recallAt === null ? { key: "statusStationed", params: { castle } } : { key: "statusStationRecalling", params: { castle, at: at(threat.recallAt) } }
        case "gated": return { key: "statusStationGated", params: { castle } }
        case "unprotected": return { key: "statusStationUnprotected", params: { castle } }
        case "empty": return { key: "statusStationEmpty", params: { castle } }
    }
}

export type WhyKey = Exclude<StationPhase, "stationed" | "restored"> | "stationedWaiting" | "stationedRecall"

/** Which reason the map gives for a threat's plan. */
export function whyOf({ phase, attacks, recallAt }: StationThreat): WhyKey {
    if (phase === "stationed" || phase === "restored") return attacks === 0 && recallAt !== null ? "stationedRecall" : "stationedWaiting"
    return phase
}

/** How long before the landing the troops leave, in one unit: seconds under two minutes, minutes under two hours, else hours. */
export function leadTime(ms: number): { value: number; unit: "second" | "minute" | "hour" } {
    const seconds = Math.max(0, Math.round(ms / 1000))
    if (seconds < 120) return { value: seconds, unit: "second" }
    if (seconds < 7200) return { value: Math.round(seconds / 60), unit: "minute" }
    return { value: Math.round(seconds / 3600), unit: "hour" }
}

export type ModuleCard = { module: ModuleDef; plugins: { key: string; report: PluginState }[] }

/** A card for each module with a plugin that is on and has said what it is doing, in the sidebar's order. */
export const moduleCards = (states: PluginStates, settings: PluginSettings): ModuleCard[] =>
    MODULES.flatMap(module => {
        const plugins = module.plugins.flatMap(key => settings[key]?.enabled && states[key] ? [{ key, report: states[key] }] : [])
        return plugins.length ? [{ module, plugins }] : []
    })
