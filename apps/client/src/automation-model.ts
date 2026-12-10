import type { ModuleDef, PluginCatalogEntry, PluginStates } from "@gge/contracts"
import { pillStateOf } from "./components/PluginPanels.tsx"
import type { PluginFormValues } from "./plugin-values.ts"

export type CardState = "error" | "problem" | "waiting" | "stopped" | "botStopped" | "running" | "quiet" | "off"
const URGENCY: readonly CardState[] = ["error", "problem", "waiting", "stopped", "botStopped", "running", "quiet", "off"]

export type ModuleCard = { on: number; state: CardState }

export type ModuleCardInput = {
    catalog: readonly PluginCatalogEntry[]
    values: PluginFormValues
    /** What each plugin last reported. Left out while the bot is stopped. */
    states: PluginStates | undefined
    botRunning: boolean
    /** The plugin keys the account's problems name. */
    problems: ReadonlySet<string>
}

export const cardNeedsAttention = (state: CardState) => state === "error" || state === "problem"

export function cardOf(module: ModuleDef, { catalog, values, states, botRunning, problems }: ModuleCardInput): ModuleCard | null {
    const entries = module.plugins.flatMap(key => catalog.find(entry => entry.key === key && !entry.hidden) ?? [])
    if (!entries.length) return null
    const running = entries.filter(entry => entry.force || values[entry.key]?.enabled)
    const reported = running.map((entry): CardState => {
        const state = pillStateOf(true, botRunning, states?.[entry.key])
        return state === "error" ? "error" : problems.has(entry.key) ? "problem" : state ?? "quiet"
    })
    return { on: running.length, state: URGENCY.find(candidate => reported.includes(candidate)) ?? "off" }
}

export function dotOf(card: ModuleCard | null): "attention" | "on" | null {
    if (!card?.on) return null
    return cardNeedsAttention(card.state) ? "attention" : "on"
}
