import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, test, vi } from "vitest"
import { palettes } from "../src/palette.ts"
import { resolveTheme } from "../src/theme-mode.ts"

type Listener = () => void

function device(initialDark: boolean, saved?: string, blocked = false) {
    const storage = new Map<string, string>(saved ? [["gge.theme", saved]] : [])
    const listeners: Listener[] = []
    const query = {
        matches: initialDark,
        addEventListener: (_: string, listener: Listener) => { listeners.push(listener) },
    }
    const meta = { content: "", setAttribute(_: string, value: string) { this.content = value } }
    const html = { dataset: {} as Record<string, string> }
    const reach = <T,>(use: () => T) => { if (blocked) throw new Error("SecurityError"); return use() }
    const globals = {
        localStorage: {
            getItem: (key: string) => reach(() => storage.get(key) ?? null),
            setItem: (key: string, value: string) => reach(() => { storage.set(key, value) }),
            removeItem: (key: string) => reach(() => storage.delete(key)),
        },
        matchMedia: () => query,
        document: { documentElement: html, querySelector: () => meta },
    }
    return {
        storage, html, meta, globals,
        setDeviceDark(dark: boolean) { query.matches = dark; listeners.forEach(listener => listener()) },
    }
}

afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
})

async function boot(dark: boolean, saved?: string, blocked = false) {
    const d = device(dark, saved, blocked)
    for (const [key, value] of Object.entries(d.globals)) vi.stubGlobal(key, value)
    vi.resetModules()
    const mode = await import("../src/theme-mode.ts")
    return { ...d, mode }
}

test("a saved choice wins over the device, and Auto resolves to the device", () => {
    expect(resolveTheme("dark", false)).toBe("dark")
    expect(resolveTheme("light", true)).toBe("light")
    expect(resolveTheme("auto", true)).toBe("dark")
    expect(resolveTheme("auto", false)).toBe("light")
})

describe("the theme store", () => {
    test("the page is painted at startup, even when the first-paint script did not run", async () => {
        const dark = await boot(true)
        expect(dark.html.dataset.theme).toBe("dark")
        expect(dark.meta.content).toBe(palettes.dark.ground)
        const light = await boot(false, "light")
        expect(light.html.dataset.theme).toBe("light")
    })

    test("blocked storage on a dark device paints and resolves dark, and a pick holds for the session", async () => {
        const { html, meta, mode } = await boot(true, undefined, true)
        expect(html.dataset.theme).toBe("dark")
        expect(meta.content).toBe(palettes.dark.ground)
        expect(mode.getTheme()).toEqual({ choice: "auto", theme: "dark" })
        mode.setThemeChoice("light")
        expect(html.dataset.theme).toBe("light")
        expect(mode.getTheme()).toEqual({ choice: "light", theme: "light" })
    })

    test("picking Dark or Light is saved, applied and survives a reload", async () => {
        const first = await boot(false)
        first.mode.setThemeChoice("dark")
        expect(first.html.dataset.theme).toBe("dark")
        expect(first.storage.get("gge.theme")).toBe("dark")
        expect(first.meta.content).toBe(palettes.dark.ground)

        const reloaded = await boot(false, first.storage.get("gge.theme"))
        expect(reloaded.mode.getTheme()).toEqual({ choice: "dark", theme: "dark" })

        reloaded.mode.setThemeChoice("light")
        expect(reloaded.html.dataset.theme).toBe("light")
        expect(reloaded.storage.get("gge.theme")).toBe("light")
        expect(reloaded.meta.content).toBe(palettes.light.ground)
    })

    test("Auto forgets the saved choice and follows the device as it changes", async () => {
        const { html, storage, setDeviceDark, mode } = await boot(false, "dark")
        mode.setThemeChoice("auto")
        expect(storage.has("gge.theme")).toBe(false)
        expect(html.dataset.theme).toBe("light")
        setDeviceDark(true)
        expect(html.dataset.theme).toBe("dark")
        setDeviceDark(false)
        expect(html.dataset.theme).toBe("light")
    })

    test("a saved Light stays light when the device turns dark", async () => {
        const { mode, setDeviceDark } = await boot(false, "light")
        setDeviceDark(true)
        expect(mode.getTheme()).toEqual({ choice: "light", theme: "light" })
    })

    test("a saved value that is not a choice counts as Auto", async () => {
        const { html, setDeviceDark } = await boot(false, "sepia")
        setDeviceDark(true)
        expect(html.dataset.theme).toBe("dark")
    })
})

describe.each(["client", "admin"])("the %s page's first-paint script", app => {
    const html = readFileSync(new URL(`../../../apps/${app}/index.html`, import.meta.url), "utf8")
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!).find(code => code.includes("gge.theme"))!

    test("sits in the head, ahead of the first paint", () => {
        expect(html.indexOf(script)).toBeLessThan(html.indexOf("<body>"))
    })

    test.each([
        ["dark", false, "dark"],
        ["light", true, "light"],
        [undefined, true, "dark"],
        [undefined, false, "light"],
        ["sepia", true, "dark"],
    ])("saved %s, device dark %s, paints %s", (saved, deviceDark, expected) => {
        const d = device(deviceDark, saved)
        runInNewContext(script, d.globals)
        expect(d.html.dataset.theme).toBe(expected)
        expect(d.meta.content).toBe(palettes[expected as "dark" | "light"].ground)
    })

    test.each([[true, "dark"], [false, "light"]] as const)("blocked storage on a device that is dark: %s still paints %s", (deviceDark, expected) => {
        const d = device(deviceDark, undefined, true)
        expect(() => runInNewContext(script, d.globals)).not.toThrow()
        expect(d.html.dataset.theme).toBe(expected)
        expect(d.meta.content).toBe(palettes[expected].ground)
    })

    test("leaves no globals on the page", () => {
        const context: Record<string, unknown> = { ...device(true).globals }
        const before = Object.keys(context)
        runInNewContext(script, context)
        expect(Object.keys(context)).toEqual(before)
    })
})

describe("the theme select's stylesheet", () => {
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
    const media = (query: string) => [...css.matchAll(new RegExp(`@media ${query.replace(/[()]/g, "\\$&")} \\{([\\s\\S]*?)\\n\\}`, "g"))].map(m => m[1]).join("\n")

    test("uses 16px type on phones, so iOS does not zoom the page on focus", () => {
        expect(media("(max-width: 575.98px)")).toMatch(/\.gge-theme-switch select \{[^}]*font-size: 16px/)
    })

    test("keeps the chosen word visible in forced-colors mode", () => {
        expect(media("(forced-colors: active)")).toMatch(/\.gge-theme-switch select \{[^}]*color: ButtonText/)
    })
})
