import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import { MODULES } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { buildNav, pathOf } from "../src/nav.ts"
import { TrackersView } from "../src/pages/Trackers.tsx"
import { FRAME_ORIGINS, TRACKERS, readTracker, rememberTracker } from "../src/trackers.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client } })
const labels = { client: (key: string) => client[key as keyof typeof client] ?? key, common: (key: string) => key }
const allKeys = new Set(MODULES.flatMap(m => m.plugins))

const view = (selected: string) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}><TrackersView selected={selected} onSelect={() => undefined} /></I18nextProvider>,
)
const memory = (initial?: string) => {
    const data = new Map<string, string>(initial ? [["gge.tracker", initial]] : [])
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
}

describe("the Trackers sidebar item", () => {
    test("is the first item inside the Utilities group, as a link to /trackers", () => {
        const nav = buildNav(labels, true, allKeys)
        expect(nav.some(item => item.key === "trackers")).toBe(false)
        const utility = nav.find(item => item.key === "group:utility")!
        expect(utility.children![0]).toMatchObject({ key: "trackers", label: "Trackers", href: "/trackers" })
        expect(utility.children![0]!.children).toBeUndefined()
        expect(pathOf("trackers")).toBe("/trackers")
    })
})

describe("the three tracker sites", () => {
    test("are GGE SA1, Empire rankings and GGE Tracker, at their own addresses", () => {
        expect(TRACKERS.map(t => [t.name, t.url])).toEqual([
            ["GGE SA1", "https://gge.sa1.top/"],
            ["Empire rankings", "https://danadum.github.io/empire-rankings/"],
            ["GGE Tracker", "https://gge-tracker.com/players"],
        ])
    })

    test("name exactly the origins a frame-src needs: the sites that allow framing", () => {
        expect(FRAME_ORIGINS).toEqual(["https://gge.sa1.top", "https://danadum.github.io"])
    })
})

describe("the Trackers page", () => {
    test("shows the three names as choices, the chosen one pressed", () => {
        const html = view("empire-rankings")
        for (const t of TRACKERS) expect(html).toContain(t.name)
        expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
        expect(html).toMatch(/aria-pressed="true"[^>]*>(?:<span>)?Empire rankings/)
    })

    test("frames a site that allows it, sandboxed, without a referrer and with a title", () => {
        const html = view("sa1")
        const tag = html.match(/<iframe\b[^>]*>/)![0]
        expect(tag).toContain('src="https://gge.sa1.top/"')
        expect(tag).toContain('sandbox="allow-scripts allow-same-origin allow-popups"')
        expect(tag).toContain('referrerPolicy="no-referrer"')
        expect(tag).toContain('title="GGE SA1, shown inside GGE Command"')
        expect(html).not.toContain("does not allow other sites to show it")
    })

    test("offers a new-tab link under the frame, for a site that stays blank", () => {
        expect(view("sa1")).toMatch(/<a\b[^>]*href="https:\/\/gge\.sa1\.top\/"[^>]*target="_blank"[\s\S]*Open GGE SA1 in a new tab/)
    })

    test("frames Empire rankings at its address", () => {
        expect(view("empire-rankings")).toContain('src="https://danadum.github.io/empire-rankings/"')
    })

    test("shows a note and a new-tab button, and no frame, for a site that refuses framing", () => {
        const html = view("gge-tracker")
        expect(html).not.toContain("<iframe")
        expect(html).toContain("does not allow other sites to show it")
        expect(html).toMatch(/<a\b[^>]*href="https:\/\/gge-tracker\.com\/players"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>[\s\S]*Open GGE Tracker in a new tab/)
    })
})

describe("the remembered choice", () => {
    test("is read back, and a missing or unknown one falls back to the first site", () => {
        expect(readTracker(memory("gge-tracker"))).toBe("gge-tracker")
        expect(readTracker(memory())).toBe("sa1")
        expect(readTracker(memory("gone"))).toBe("sa1")
    })

    test("is stored when picked", () => {
        const storage = memory()
        rememberTracker(storage, "empire-rankings")
        expect(readTracker(storage)).toBe("empire-rankings")
    })

    test("never throws when the browser blocks storage", () => {
        const blocked = { getItem: () => { throw new Error("blocked") }, setItem: () => { throw new Error("blocked") } }
        expect(readTracker(blocked)).toBe("sa1")
        expect(() => rememberTracker(blocked, "sa1")).not.toThrow()
    })
})
