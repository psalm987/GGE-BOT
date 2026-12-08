import { MODULES, type ModuleDef, type ModuleGroup, type PluginCatalogEntry, type PluginStates } from "@gge/contracts"
import { pillStateOf, type PillState } from "./components/PluginPanels.tsx"
import type { PluginFormValues } from "./plugin-values.ts"

/** The module groups the Automation page lists, in the order it lists them. The other groups hold pages with no plugins, or modules that are still to come. */
export const AUTOMATION_GROUPS = ["attacks", "pvp", "shops", "utility", "account", "discord"] as const satisfies readonly ModuleGroup[]
export type AutomationGroupId = (typeof AUTOMATION_GROUPS)[number] | "soon"

/** What a card says about its plugins that are on, most urgent first. "problem" is a plugin that is on and has an entry in the account's problems. */
export type CardState = "error" | "problem" | "waiting" | "stopped" | "botStopped" | "running" | "quiet" | "off"
const URGENCY: readonly CardState[] = ["error", "problem", "waiting", "stopped", "botStopped", "running", "quiet", "off"]

export type AutomationPlugin = { key: string; force: boolean; on: boolean; state: PillState | null; problem: boolean }

/** One module's card. `plugins` holds the plugins the player can see, and `configurable` says whether any has options to edit. A module that is still to come has neither. */
export type AutomationCard = { module: ModuleDef; plugins: AutomationPlugin[]; on: number; state: CardState; configurable: boolean }

/** One section of the page. `on`, `attention` and `off` count the group's cards and add up to them: a card needs attention when it is on and in an error or has a problem. */
export type AutomationGroup = { id: AutomationGroupId; cards: AutomationCard[]; on: number; attention: number; off: number; startsOpen: boolean }

export type AutomationInput = {
    catalog: readonly PluginCatalogEntry[]
    values: PluginFormValues
    /** What each plugin last reported. Left out while the bot is stopped. */
    states: PluginStates | undefined
    botRunning: boolean
    /** The plugin keys the account's problems name. */
    problems: ReadonlySet<string>
}

export const cardNeedsAttention = (state: CardState) => state === "error" || state === "problem"

function cardOf(module: ModuleDef, { catalog, values, states, botRunning, problems }: AutomationInput): AutomationCard | null {
    const entries = module.plugins.flatMap(key => catalog.find(entry => entry.key === key && !entry.hidden) ?? [])
    if (!entries.length) return null
    const plugins = entries.map((entry): AutomationPlugin => {
        const on = entry.force || Boolean(values[entry.key]?.enabled)
        return { key: entry.key, force: entry.force, on, state: pillStateOf(on, botRunning, states?.[entry.key]), problem: on && problems.has(entry.key) }
    })
    const running = plugins.filter(plugin => plugin.on)
    const reported = running.map((plugin): CardState => plugin.state === "error" ? "error" : plugin.problem ? "problem" : plugin.state ?? "quiet")
    const state = URGENCY.find(candidate => reported.includes(candidate)) ?? "off"
    return { module, plugins, on: running.length, state, configurable: entries.some(entry => entry.options.length > 0) }
}

/**
 * The Automation page's sections: the groups of live modules in page order, each with its cards and counts, and a closed
 * "soon" group last. A group with no card is left out. A module whose plugins the catalog hides, or does not hold, has no card.
 */
export function automationGroups(input: AutomationInput): AutomationGroup[] {
    const groups = AUTOMATION_GROUPS.flatMap((id): AutomationGroup[] => {
        const cards = MODULES.filter(module => module.group === id && module.status === "live").flatMap(module => cardOf(module, input) ?? [])
        if (!cards.length) return []
        const switchedOn = cards.filter(card => card.on > 0)
        const attention = switchedOn.filter(card => cardNeedsAttention(card.state)).length
        return [{ id, cards, on: switchedOn.length - attention, attention, off: cards.length - switchedOn.length, startsOpen: switchedOn.length > 0 }]
    })
    const soon = MODULES.filter(module => module.status === "soon").map((module): AutomationCard => ({ module, plugins: [], on: 0, state: "off", configurable: false }))
    return soon.length ? [...groups, { id: "soon", cards: soon, on: 0, attention: 0, off: soon.length, startsOpen: false }] : groups
}
