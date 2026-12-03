import { AimOutlined, MinusOutlined, PlusOutlined } from "@ant-design/icons"
import { Button } from "antd"
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react"
import { useTranslation } from "react-i18next"
import { MARCH_LAYERS, marchAt, panView, zoomView, type KingdomMap, type MapMarch, type MarchStyle, type Point, type View } from "../live-map-model.ts"

/** A castle in our own drawing: a crenellated keep with a door, 20 units square around its middle. */
const KEEP_PATH = "M-8 8V-4H-8V-8H-5V-5H-2V-8H2V-5H5V-8H8V8H2V3A2 2 0 0 0-2 3V8Z"
/** Each march style's dash pattern in screen pixels, so a style reads without its colour too. */
const DASHES: Record<MarchStyle, number[] | null> = {
    incoming: null, attack: null, station: [8, 4], return: [3, 4], transfer: [1, 5], support: [10, 3, 2, 3], other: [2, 6],
}
const ZOOM_STEP = 1.5
const WHEEL_ZOOM = 0.002

const motionQuery = () => typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null
const watchMotion = (notify: () => void) => {
    const query = motionQuery()
    query?.addEventListener("change", notify)
    return () => query?.removeEventListener("change", notify)
}
/** Whether the player asked their system for less motion. */
export const useReducedMotion = () => useSyncExternalStore(watchMotion, () => motionQuery()?.matches ?? false, () => false)

/** A march style's line, as the legend and the march list show it. */
export function MarchSwatch({ style }: { style: MarchStyle }) {
    const dash = DASHES[style]
    return (
        <svg className="gge-map-swatch" data-style={style} viewBox="0 0 24 8" width="24" height="8" aria-hidden>
            <line x1="1" y1="4" x2="23" y2="4" strokeWidth="2" strokeDasharray={dash?.join(" ")} />
        </svg>
    )
}

/** The keep as the legend shows it, attacked or not. */
export function KeepSwatch({ attacked = false }: { attacked?: boolean }) {
    return (
        <svg className="gge-map-swatch" viewBox="-10 -10 20 20" width="16" height="16" aria-hidden>
            <path className="gge-map-keep" data-attacked={attacked || undefined} d={KEEP_PATH} />
        </svg>
    )
}

/** The width the element is drawn at, in pixels, kept current as the page resizes. */
function useWidth(element: React.RefObject<Element | null>) {
    const [width, setWidth] = useState(0)
    useEffect(() => {
        if (!element.current) return
        const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
        observer.observe(element.current)
        return () => observer.disconnect()
    }, [element])
    return width
}

/**
 * Moves each march's dot every frame, outside React: the page re-renders once a second for the clocks, and a frame
 * here only sets a transform on each dot.
 */
function useMarchMotion(marches: readonly MapMarch[], dots: React.RefObject<Map<number, SVGGElement>>, moving: boolean) {
    useEffect(() => {
        if (!moving) return
        let frame = requestAnimationFrame(function step() {
            const now = Date.now()
            for (const march of marches) {
                const { x, y } = marchAt(march, now)
                dots.current.get(march.id)?.setAttribute("transform", `translate(${x} ${y})`)
            }
            frame = requestAnimationFrame(step)
        })
        return () => cancelAnimationFrame(frame)
    }, [marches, dots, moving])
}

/** Grid lines every 100 map units across the view, for a sense of distance. */
function gridLines(view: View) {
    const step = 100
    const from = (start: number) => Math.ceil(start / step) * step
    const xs = [], ys = []
    for (let x = from(view.x); x < view.x + view.w; x += step) xs.push(x)
    for (let y = from(view.y); y < view.y + view.h; y += step) ys.push(y)
    return { xs, ys }
}

/**
 * One kingdom drawn as a plane: its castles at their places, each march as a line with a dot that moves along it, and
 * attacks on the account as red arrows. Drag or the arrow keys pan; the buttons, + and −, a pinch, or the wheel while
 * the map has focus or with Ctrl held, zoom.
 */
export function MapBoard({ map, now, label }: { map: KingdomMap; now: number; label: string }) {
    const { t } = useTranslation("client")
    const svg = useRef<SVGSVGElement>(null)
    const dots = useRef(new Map<number, SVGGElement>())
    const pointers = useRef(new Map<number, Point>())
    const [zoomed, setZoomed] = useState<View | null>(null)
    const { frame } = map
    const view = zoomed ? panView({ ...zoomed, w: Math.min(zoomed.w, frame.w), h: Math.min(zoomed.h, frame.h) }, 0, 0, frame) : frame
    const viewRef = useRef(view)
    viewRef.current = view
    const width = useWidth(svg)
    const reduced = useReducedMotion()
    useMarchMotion(map.marches, dots, !reduced && map.marches.some(m => m.arrivesAt > now))

    /** Map units in one screen pixel, so marks keep their size on screen at every zoom. */
    const px = width > 0 ? view.w / width : view.w / 600
    const toMap = (clientX: number, clientY: number): Point => {
        const box = svg.current!.getBoundingClientRect()
        const current = viewRef.current
        return { x: current.x + (clientX - box.left) / box.width * current.w, y: current.y + (clientY - box.top) / box.height * current.h }
    }
    const zoomBy = (factor: number, focus: Point = { x: view.x + view.w / 2, y: view.y + view.h / 2 }) =>
        setZoomed(current => zoomView(current ?? frame, factor, focus, frame))
    const panBy = (dx: number, dy: number) => setZoomed(current => panView(current ?? frame, dx, dy, frame))

    useEffect(() => {
        const element = svg.current
        if (!element) return
        const onWheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey && document.activeElement !== element) return
            event.preventDefault()
            const focus = toMap(event.clientX, event.clientY)
            setZoomed(current => zoomView(current ?? frame, Math.exp(-event.deltaY * WHEEL_ZOOM), focus, frame))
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
            panBy((before.x - after.x) * px, (before.y - after.y) * px)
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

    const { xs, ys } = gridLines(view)
    const arrow = 7 * px
    return (
        <div className="gge-map-board">
            <svg ref={svg} className="gge-map" role="img" tabIndex={0} aria-label={label} aria-describedby="gge-map-hint"
                viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} preserveAspectRatio="xMidYMid meet"
                onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onKeyDown={onKeyDown}>
                <rect className="gge-map-ground" x={view.x} y={view.y} width={view.w} height={view.h} />
                <g className="gge-map-grid" strokeWidth={px}>
                    {xs.map(x => <line key={`x${x}`} x1={x} y1={view.y} x2={x} y2={view.y + view.h} />)}
                    {ys.map(y => <line key={`y${y}`} x1={view.x} y1={y} x2={view.x + view.w} y2={y} />)}
                </g>
                {map.marches.map(march => {
                    const angle = Math.atan2(march.to.y - march.from.y, march.to.x - march.from.x) * 180 / Math.PI
                    const dash = DASHES[march.style]
                    const at = marchAt(march, now)
                    return (
                        <g key={march.id} className="gge-map-march" data-style={march.style}>
                            <line x1={march.from.x} y1={march.from.y} x2={march.to.x} y2={march.to.y}
                                strokeWidth={(march.style === "incoming" ? 3 : 2) * px} strokeDasharray={dash?.map(d => d * px).join(" ")} />
                            {march.style === "incoming" && (
                                <path className="gge-map-arrow" d={`M0 0L${-2 * arrow} ${-arrow}L${-2 * arrow} ${arrow}Z`}
                                    transform={`translate(${march.to.x} ${march.to.y}) rotate(${angle})`} />
                            )}
                            <g ref={dot => { if (dot) dots.current.set(march.id, dot); else dots.current.delete(march.id) }} transform={`translate(${at.x} ${at.y})`}>
                                <circle className="gge-map-dot" r={(march.style === "incoming" ? 5 : 4) * px} strokeWidth={1.5 * px} />
                            </g>
                        </g>
                    )
                })}
                {map.castles.map(castle => (
                    <g key={castle.id} className="gge-map-castle" transform={`translate(${castle.x} ${castle.y}) scale(${px})`} data-attacked={castle.attacked || undefined}>
                        <title>{`${castle.name} (${castle.x}:${castle.y})`}</title>
                        {castle.attacked && <circle className="gge-map-alarm" r="14" />}
                        <path className="gge-map-keep" data-attacked={castle.attacked || undefined} d={KEEP_PATH} />
                        <text className="gge-map-name" y="20">{castle.name}</text>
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

/** What each mark on the map means. */
export function MapLegend() {
    const { t } = useTranslation("client")
    return (
        <ul className="gge-map-legend" aria-label={t("liveMap.legend.title")}>
            <li><KeepSwatch />{t("liveMap.legend.castle")}</li>
            <li><KeepSwatch attacked />{t("liveMap.legend.attacked")}</li>
            {[...MARCH_LAYERS].reverse().map(style => <li key={style}><MarchSwatch style={style} />{t(`liveMap.legend.${style}`)}</li>)}
        </ul>
    )
}
