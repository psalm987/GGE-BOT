// Shrinks the drawings in src/art in place. Run `pnpm art` after adding or redrawing one.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { optimize } from "svgo"

const ART = join(import.meta.dirname, "../src/art")
// In drawing units, which are about one pixel on the page.
const TOLERANCE = 0.3

const distance = ([x, y], [ax, ay], [bx, by]) => {
    const [dx, dy] = [bx - ax, by - ay]
    const along = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0
    return Math.hypot(x - ax - along * dx, y - ay - along * dy)
}

/** Ramer–Douglas–Peucker: drops the points that sit within the tolerance of the line without them. */
function thin(points) {
    let [far, at] = [0, 0]
    for (let i = 1; i < points.length - 1; i++) {
        const d = distance(points[i], points[0], points.at(-1))
        if (d > far) [far, at] = [d, i]
    }
    return far <= TOLERANCE ? [points[0], points.at(-1)] : [...thin(points.slice(0, at + 1)).slice(0, -1), ...thin(points.slice(at))]
}

/** The shading is outlined with a point every few pixels. Curves and hand-drawn shapes are left alone. */
const thinShading = svg => svg.replace(/ d="((?:M[\d. -]+(?:L[\d. -]+)+Z)+)"/g, (_, d) => ` d="${d.split("Z").filter(Boolean).map(ring => {
    const points = ring.slice(1).split("L").map(point => point.trim().split(/\s+/).map(Number))
    return points.some(point => point.length !== 2) ? `${ring}Z` : `M${thin(points).map(point => point.join(" ")).join("L")}Z`
}).join("")}"`)

for (const file of readdirSync(ART).filter(name => name.endsWith(".svg"))) {
    const before = readFileSync(join(ART, file), "utf8")
    const { data } = optimize(thinShading(before), {
        multipass: true,
        floatPrecision: 1,
        plugins: [{
            name: "preset-default",
            // The page's styles, its scripts and the other drawings reach in by id, class and group, which SVGO can't see.
            params: { overrides: { cleanupIds: false, removeHiddenElems: false, removeUselessDefs: false, collapseGroups: false, moveGroupAttrsToElems: false, moveElemsAttrsToGroup: false, removeUnknownsAndDefaults: false } },
        }],
    })
    writeFileSync(join(ART, file), data)
    console.log(`${file}: ${before.length} to ${data.length} bytes`)
}
