import { AimOutlined, MinusOutlined, PlusOutlined } from "@ant-design/icons"
import { Button } from "antd"
import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react"
import { useTranslation } from "react-i18next"
import { MARCH_LAYERS, castleLabels, marchAt, panView, zoomView, type KingdomMap, type MapMarch, type MarchStyle, type Point, type View } from "../live-map-model.ts"
import { groundArt, marchArt, placeArt, placeName } from "../map-art.ts"

/** The legend's castle: a crenellated keep with a door. */
const KEEP_PATH = "M-8 8V-4H-8V-8H-5V-5H-2V-8H2V-5H5V-8H8V8H2V3A2 2 0 0 0-2 3V8Z"
/** Each march style's dash pattern in screen pixels, so a style reads without its colour too. */
const DASHES: Record<MarchStyle, number[] | null> = {
    incoming: null, raid: [8, 3], attack: null, station: [8, 4], return: [3, 4], transfer: [1, 5], support: [10, 3, 2, 3], spy: [1, 4], allyAttacked: [12, 4], ownOther: [6, 6], other: [2, 6],
}
/** How many map units one tile of the ground picture covers. */
const GROUND_TILE = 60
/** A picture's width in screen pixels: it follows the zoom between the least and the most. */
const SIZES = { castle: { units: 9, least: 30, most: 64 }, place: { units: 5, least: 12, most: 44 }, army: { units: 5, least: 20, most: 40 } }
const sizeOf = ({ units, least, most }: { units: number; least: number; most: number }, unitsPerPixel: number) => Math.min(most, Math.max(least, units / unitsPerPixel))
const ZOOM_STEP = 1.5
const UNMEASURED_WIDTH = 600
const WHEEL_ZOOM = 0.002

const motionQuery = () => typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null
const watchMotion = (notify: () => void) => {
    const query = motionQuery()
    query?.addEventListener("change", notify)
    return () => query?.removeEventListener("change", notify)
}
export const useReducedMotion = () => useSyncExternalStore(watchMotion, () => motionQuery()?.matches ?? false, () => false)

export function MarchSwatch({ style }: { style: MarchStyle }) {
    const dash = DASHES[style]
    return (
        <svg className="gge-map-swatch" data-style={style} viewBox="0 0 24 8" width="24" height="8" aria-hidden>
            <line x1="1" y1="4" x2="23" y2="4" strokeWidth="2" strokeDasharray={dash?.join(" ")} />
        </svg>
    )
}

export function KeepSwatch({ attacked = false }: { attacked?: boolean }) {
    return (
        <svg className="gge-map-swatch" viewBox="-10 -10 20 20" width="16" height="16" aria-hidden>
            <path className="gge-map-keep" data-attacked={attacked || undefined} d={KEEP_PATH} />
        </svg>
    )
}

function useSize(element: React.RefObject<Element | null>) {
    const [size, setSize] = useState({ width: 0, height: 0 })
    useEffect(() => {
        if (!element.current) return
        const observer = new ResizeObserver(([entry]) => entry && setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
        observer.observe(element.current)
        return () => observer.disconnect()
    }, [element])
    return size
}

/** Moves each march's dot every frame, outside React. */
function useMarchMotion(marches: readonly MapMarch[], dots: React.RefObject<Map<number, SVGGElement>>, moving: boolean) {
    const latest = useRef(marches)
    latest.current = marches
    useEffect(() => {
        if (!moving) return
        let frame = requestAnimationFrame(function step() {
            const now = Date.now()
            for (const march of latest.current) {
                const { x, y } = marchAt(march, now)
                dots.current.get(march.id)?.setAttribute("transform", `translate(${x} ${y})`)
            }
            frame = requestAnimationFrame(step)
        })
        return () => cancelAnimationFrame(frame)
    }, [dots, moving])
}

function gridLines(view: View) {
    const step = 100
    const from = (start: number) => Math.ceil(start / step) * step
    const xs = [], ys = []
    for (let x = from(view.x); x < view.x + view.w; x += step) xs.push(x)
    for (let y = from(view.y); y < view.y + view.h; y += step) ys.push(y)
    return { xs, ys }
}

/**
 * One kingdom drawn on the game's own ground: its castles and the targets the bot knows at their places, each march as a
 * line with a figure that moves along it, and attacks on the account as red arrows. Drag or the arrow keys pan; the buttons, + and −, a pinch, or the wheel while
 * the map has focus or with Ctrl or Cmd held, zoom.
 */
export function MapBoard({ map, kingdom, now, live, label }: { map: KingdomMap; kingdom: number; now: number; live: boolean; label: string }) {
    const { t } = useTranslation("client")
    const svg = useRef<SVGSVGElement>(null)
    const ground = useId()
    const dots = useRef(new Map<number, SVGGElement>())
    const pointers = useRef(new Map<number, Point>())
    const [zoomed, setZoomed] = useState<View | null>(null)
    const { frame, bounds } = map
    const view = zoomed ? panView({ ...zoomed, w: Math.min(zoomed.w, bounds.w), h: Math.min(zoomed.h, bounds.h) }, 0, 0, bounds) : frame
    const viewRef = useRef(view)
    viewRef.current = view
    const { width, height } = useSize(svg)
    const reduced = useReducedMotion()
    useMarchMotion(map.marches, dots, live && !reduced && map.marches.some(m => m.arrivesAt > now))

    // The box can be wider than the view's shape, which then sits in its middle with more of the map on both sides.
    const unitsPerPixel = width > 0 && height > 0 ? Math.max(view.w / width, view.h / height) : view.w / UNMEASURED_WIDTH
    const shown = { w: Math.max(view.w, width * unitsPerPixel), h: Math.max(view.h, height * unitsPerPixel) }
    const all: View = { x: view.x + (view.w - shown.w) / 2, y: view.y + (view.h - shown.h) / 2, ...shown }
    const toMap = (clientX: number, clientY: number): Point => {
        const box = svg.current!.getBoundingClientRect()
        const current = viewRef.current
        const scale = Math.max(current.w / box.width, current.h / box.height)
        return { x: current.x + current.w / 2 + (clientX - box.left - box.width / 2) * scale, y: current.y + current.h / 2 + (clientY - box.top - box.height / 2) * scale }
    }
    const zoomBy = (factor: number, focus: Point = { x: view.x + view.w / 2, y: view.y + view.h / 2 }) =>
        setZoomed(current => zoomView(current ?? frame, factor, focus, bounds))
    const panBy = (dx: number, dy: number) => setZoomed(current => panView(current ?? frame, dx, dy, bounds))

    useEffect(() => {
        const element = svg.current
        if (!element) return
        const onWheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey && document.activeElement !== element) return
            event.preventDefault()
            const focus = toMap(event.clientX, event.clientY)
            setZoomed(current => zoomView(current ?? frame, Math.exp(-event.deltaY * WHEEL_ZOOM), focus, bounds))
        }
        element.addEventListener("wheel", onWheel, { passive: false })
        return () => element.removeEventListener("wheel", onWheel)
    })

    const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }
    const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
        const before = pointers.current.get(event.pointerId)
        if (!before) return
        const after = { x: event.clientX, y: event.clientY }
        const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1]
        if (other) {
            const spread = (a: Point) => Math.hypot(a.x - other.x, a.y - other.y)
            if (spread(before) > 0) zoomBy(spread(after) / spread(before), toMap((after.x + other.x) / 2, (after.y + other.y) / 2))
        } else
            panBy((before.x - after.x) * unitsPerPixel, (before.y - after.y) * unitsPerPixel)
        pointers.current.set(event.pointerId, after)
    }
    const onPointerEnd = (event: PointerEvent<SVGSVGElement>) => { pointers.current.delete(event.pointerId) }
    const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
        const step = view.w / 10
        const keys: Record<string, () => void> = {
            ArrowLeft: () => panBy(-step, 0), ArrowRight: () => panBy(step, 0), ArrowUp: () => panBy(0, -step), ArrowDown: () => panBy(0, step),
            "+": () => zoomBy(ZOOM_STEP), "=": () => zoomBy(ZOOM_STEP), "-": () => zoomBy(1 / ZOOM_STEP), "0": () => setZoomed(null),
        }
        const run = keys[event.key]
        if (!run) return
        event.preventDefault()
        run()
    }

    const { xs, ys } = gridLines(all)
    const arrow = 7 * unitsPerPixel
    const [castleSize, placeSize, armySize] = [SIZES.castle, SIZES.place, SIZES.army].map(size => sizeOf(size, unitsPerPixel)) as [number, number, number]
    const labels = castleLabels(map.castles, unitsPerPixel, castleSize / 2)
    return (
        <div className="gge-map-board">
            <svg ref={svg} className="gge-map" role="img" tabIndex={0} aria-label={label} aria-describedby="gge-map-hint"
                viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} preserveAspectRatio="xMidYMid meet"
                onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onKeyDown={onKeyDown}>
                <defs>
                    <pattern id={ground} width={GROUND_TILE} height={GROUND_TILE} patternUnits="userSpaceOnUse">
                        <image href={groundArt(kingdom)} width={GROUND_TILE} height={GROUND_TILE} preserveAspectRatio="none" />
                    </pattern>
                </defs>
                <rect className="gge-map-ground" x={all.x} y={all.y} width={all.w} height={all.h} />
                <rect x={all.x} y={all.y} width={all.w} height={all.h} fill={`url(#${ground})`} />
                <rect className="gge-map-shade" x={all.x} y={all.y} width={all.w} height={all.h} />
                <g className="gge-map-grid" strokeWidth={unitsPerPixel}>
                    {xs.map(x => <line key={`x${x}`} x1={x} y1={all.y} x2={x} y2={all.y + all.h} />)}
                    {ys.map(y => <line key={`y${y}`} x1={all.x} y1={y} x2={all.x + all.w} y2={y} />)}
                </g>
                {map.places.map(place => {
                    const art = placeArt(place.type, kingdom)
                    const name = placeName(place, kingdom, key => t(key))
                    return (
                        <g key={`${place.x}:${place.y}`} className="gge-map-place" transform={`translate(${place.x} ${place.y}) scale(${unitsPerPixel})`}>
                            <title>{name ? `${name} (${place.x}:${place.y})` : `${place.x}:${place.y}`}</title>
                            {art ? <image href={art} x={-placeSize / 2} y={-placeSize / 2} width={placeSize} height={placeSize} /> : <circle r={placeSize / 7} />}
                        </g>
                    )
                })}
                {map.marches.map(march => {
                    const angle = Math.atan2(march.to.y - march.from.y, march.to.x - march.from.x) * 180 / Math.PI
                    const dash = DASHES[march.style]
                    const at = marchAt(march, now)
                    return (
                        <g key={march.id} className="gge-map-march" data-style={march.style}>
                            <line className="gge-map-casing" x1={march.from.x} y1={march.from.y} x2={march.to.x} y2={march.to.y} strokeWidth={5 * unitsPerPixel} />
                            <line x1={march.from.x} y1={march.from.y} x2={march.to.x} y2={march.to.y}
                                strokeWidth={(march.style === "incoming" ? 3 : 2) * unitsPerPixel} strokeDasharray={dash?.map(d => d * unitsPerPixel).join(" ")} />
                            {march.style === "incoming" && (
                                <path className="gge-map-arrow" d={`M0 0L${-2 * arrow} ${-arrow}L${-2 * arrow} ${arrow}Z`}
                                    transform={`translate(${march.to.x} ${march.to.y}) rotate(${angle})`} />
                            )}
                            <g ref={dot => { if (dot) dots.current.set(march.id, dot); else dots.current.delete(march.id) }} transform={`translate(${at.x} ${at.y})`}>
                                <circle className="gge-map-dot" r={(march.style === "incoming" ? 5 : 4) * unitsPerPixel} strokeWidth={1.5 * unitsPerPixel} />
                                <image href={marchArt(march.style, march.kind)} x={-armySize / 2} y={-armySize} width={armySize} height={armySize} preserveAspectRatio="xMidYMax meet"
                                    transform={`scale(${march.to.x < march.from.x ? -unitsPerPixel : unitsPerPixel} ${unitsPerPixel})`} />
                            </g>
                        </g>
                    )
                })}
                {map.castles.map(castle => (
                    <g key={castle.id} className="gge-map-castle" transform={`translate(${castle.x} ${castle.y}) scale(${unitsPerPixel})`} data-attacked={castle.attacked || undefined}>
                        <title>{`${castle.name} (${castle.x}:${castle.y})`}</title>
                        {castle.attacked && <circle className="gge-map-alarm" r={castleSize / 2} />}
                        <image href={placeArt(castle.type, kingdom) ?? placeArt(1, kingdom)!} x={-castleSize / 2} y={-castleSize / 2} width={castleSize} height={castleSize} />
                        {labels.has(castle.id) && <text className="gge-map-name" y={labels.get(castle.id)}>{castle.name}</text>}
                    </g>
                ))}
            </svg>
            <div className="gge-map-tools">
                <p id="gge-map-hint" className="gge-map-hint">{t("liveMap.map.hint")}</p>
                <span className="gge-map-zoom">
                    <Button size="small" icon={<PlusOutlined />} aria-label={t("liveMap.map.zoomIn")} onClick={() => zoomBy(ZOOM_STEP)} />
                    <Button size="small" icon={<MinusOutlined />} aria-label={t("liveMap.map.zoomOut")} onClick={() => zoomBy(1 / ZOOM_STEP)} />
                    <Button size="small" icon={<AimOutlined />} aria-label={t("liveMap.map.fit")} onClick={() => setZoomed(null)} />
                </span>
            </div>
        </div>
    )
}

/** The marks that are on this map now, so the legend stays short. */
export function MapLegend({ map }: { map: KingdomMap }) {
    const { t } = useTranslation("client")
    const drawn = new Set(map.marches.map(march => march.style))
    return (
        <ul className="gge-map-legend" aria-label={t("liveMap.legend.title")}>
            <li><KeepSwatch />{t("liveMap.legend.castle")}</li>
            {map.castles.some(castle => castle.attacked) && <li><KeepSwatch attacked />{t("liveMap.legend.attacked")}</li>}
            {[...MARCH_LAYERS].reverse().filter(style => drawn.has(style)).map(style => <li key={style}><MarchSwatch style={style} />{t(`liveMap.legend.${style}`)}</li>)}
        </ul>
    )
}
