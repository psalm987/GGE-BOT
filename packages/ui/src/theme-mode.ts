import { useSyncExternalStore } from "react"
import { palettes, type ThemeName } from "./palette.ts"

export type ThemeChoice = ThemeName | "auto"

export const THEME_CHOICES: readonly ThemeChoice[] = ["dark", "light", "auto"]
export const THEME_KEY = "gge.theme"
const DARK_QUERY = "(prefers-color-scheme: dark)"

export const isThemeChoice = (value: unknown): value is ThemeChoice => THEME_CHOICES.includes(value as ThemeChoice)

export const resolveTheme = (choice: ThemeChoice, deviceIsDark: boolean): ThemeName => choice === "auto" ? (deviceIsDark ? "dark" : "light") : choice

type Snapshot = { choice: ThemeChoice; theme: ThemeName }

const deviceQuery = () => typeof matchMedia === "function" ? matchMedia(DARK_QUERY) : undefined

function readChoice(): ThemeChoice {
    try {
        const saved = localStorage.getItem(THEME_KEY)
        return isThemeChoice(saved) ? saved : "auto"
    } catch {
        return "auto"
    }
}

function snapshot(choice: ThemeChoice): Snapshot {
    return { choice, theme: resolveTheme(choice, deviceQuery()?.matches ?? false) }
}

let current = snapshot(readChoice())
const listeners = new Set<() => void>()

function apply({ theme }: Snapshot) {
    if (typeof document === "undefined") return
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", palettes[theme].ground)
}

function refresh(choice: ThemeChoice) {
    const next = snapshot(choice)
    if (next.choice === current.choice && next.theme === current.theme) return
    current = next
    apply(next)
    listeners.forEach(listener => listener())
}

apply(current)

export function setThemeChoice(choice: ThemeChoice) {
    try {
        if (choice === "auto") localStorage.removeItem(THEME_KEY)
        else localStorage.setItem(THEME_KEY, choice)
    } catch {
        // storage can be blocked; the choice still holds until the page closes
    }
    refresh(choice)
}

deviceQuery()?.addEventListener("change", () => refresh(current.choice))
if (typeof addEventListener === "function") {
    addEventListener("storage", event => {
        if (event.key === THEME_KEY || event.key === null) refresh(readChoice())
    })
}

export const getTheme = (): Snapshot => current

const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** The person's choice and the theme it resolves to now. Auto follows the device live. */
export function useTheme(): Snapshot & { setChoice: (choice: ThemeChoice) => void } {
    const state = useSyncExternalStore(subscribe, getTheme, getTheme)
    return { ...state, setChoice: setThemeChoice }
}
