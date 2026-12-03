export type Tracker = {
    id: string
    name: string
    url: string
    /** "refused" when the site answers X-Frame-Options or frame-ancestors against other sites. A page can't read that header from another origin, so it is recorded here. */
    framing: "allowed" | "refused"
}

/** The tracker sites the Trackers page offers, as checked on 2026-12-03. The app sends them nothing of the player's. */
export const TRACKERS: readonly Tracker[] = [
    { id: "sa1", name: "GGE SA1", url: "https://gge.sa1.top/", framing: "allowed" },
    { id: "empire-rankings", name: "Empire rankings", url: "https://danadum.github.io/empire-rankings/", framing: "allowed" },
    { id: "gge-tracker", name: "GGE Tracker", url: "https://gge-tracker.com/players", framing: "refused" },
]

/** The origins a Content-Security-Policy `frame-src` must allow for the page's frames. */
export const FRAME_ORIGINS = [...new Set(TRACKERS.filter(t => t.framing === "allowed").map(t => new URL(t.url).origin))]

const STORAGE_KEY = "gge.tracker"
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">

/** The id of the tracker the player last picked, or the first one. */
export function readTracker(storage: Storage | undefined): string {
    try {
        const id = storage?.getItem(STORAGE_KEY)
        if (TRACKERS.some(t => t.id === id)) return id!
    } catch {}
    return TRACKERS[0]!.id
}

export function rememberTracker(storage: Storage | undefined, id: string) {
    try { storage?.setItem(STORAGE_KEY, id) } catch {}
}

export const browserStorage = (): Storage | undefined => { try { return localStorage } catch { return undefined } }
