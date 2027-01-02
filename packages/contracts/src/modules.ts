/**
 * Every icon of the game-icons.net set (npm @iconify-json/game-icons) that a module or a docs term picture uses. tools/icons
 * draws each one into the house badge and deletes any other badge.
 */
export const ICON_IDS = [
    "all-seeing-eye",
    "castle",
    "shopping-cart",
    "tarot-10-wheel-of-fortune",
    "overlord-helm",
    "bread",
    "envelope",
    "magic-portal",
    "crossed-axes",
    "stone-tower",
    "rank-3",
    "anvil",
    "sword-smithing",
    "cloaked-figure-on-horseback",
    "sinking-ship",
    "locked-fortress",
    "wolf-head",
    "viking-helmet",
    "raven",
    "battle-gear",
    "coins-pile",
    "gear-hammer",
    "imperial-crown",
    "swordman",
    "stone-wall",
    "mail-shirt",
    "tornado",
    "tower-bridge",
    "healing-shield",
    "stone-crafting",
    "steak",
    "banknote",
    "calendar",
    "siren",
    "open-treasure-chest",
    "sword-clash",
    "trumpet-flag",
    "cog",
    "erlenmeyer",
    "kraken-tentacle",
    "caravan",
    "shaking-hands",
    "huts-village",
    "wheelbarrow",
    "treasure-map",
    "sundial",
    "ringing-bell",
    "token",
    "two-coins",
    "locked-chest",
    "barrel",
    "ladder",
    "round-bottom-flask",
    "musket",
    "crown",
    "ticket",
    "hammer-nails",
    "horseshoe",
    "gems",
    "crown-coin",
    "dragon-head",
    "present",
    "fountain",
    "katana",
    "cut-diamond",
    "ballista",
    "flying-flag",
] as const
export type IconId = (typeof ICON_IDS)[number]

/** A bot-core plugin's file name without the extension. */
export type PluginKey = string

/** The sidebar's sections, in the order they appear. */
export const MODULE_GROUPS = ["overview", "account", "attacks", "shops", "bth", "outer-realms", "utility", "defense", "pvp", "discord", "settings"] as const
export type ModuleGroup = (typeof MODULE_GROUPS)[number]

export type ModuleDef = {
    /** The page's address: /m/<id>. */
    id: string
    group: ModuleGroup
    /** Position in the sidebar, within and across groups. */
    order: number
    icon: IconId
    /** "soon" is a page that says what the module will do and holds no settings. The client may preview the settings it will have, switched off (apps/client/src/previews), but the module still lists no plugins. */
    status: "live" | "soon"
    /** The plugins whose settings the page edits. Empty for a module that is "soon". */
    plugins: readonly PluginKey[]
    /**
     * How a page with several plugins lays them out: a tab for each, all of them one below another, or a panel for each
     * kingdom that opens and closes, with the kingdom's switch in its header.
     */
    tabs?: "per-plugin" | "sections" | "kingdoms"
    /** With `tabs` "kingdoms": the kingdom id of each plugin, in the order of `plugins`. */
    kingdoms?: readonly number[]
    /** A card of what holds for every plugin of the page: the account's daily attack cap, and settings that are still to come. */
    global?: {
        accountCap: true
        /** What each plugin of the page stands for, which the card's title and "Apply to all" name. */
        each: "kingdoms" | "events"
        /** The Number option that caps one plugin's attacks a day. The card warns when the plugins that are on ask for more between them than the account's cap. */
        dailyCapOption?: string
        soon: readonly string[]
    }
    /** What the page lists as still to come, below its settings. Each is `modules.<id>.soon.<item>.name` and `.description`. */
    soon?: readonly string[]
    /** Shown only where the catalog holds its plugin, which is a development stack's preview plugin. */
    devOnly?: true
    /** A live module whose page is its own screen instead of plugin settings. It has no plugins. */
    page?: "virtualPresets" | "liveView" | "liveMap"
}

const live = (id: string, group: ModuleGroup, icon: IconId, plugins: readonly PluginKey[], tabs?: ModuleDef["tabs"]) =>
    ({ id, group, icon, status: "live" as const, plugins, ...(tabs && { tabs }) })
const dev = (id: string, group: ModuleGroup, icon: IconId, plugins: readonly PluginKey[]) => ({ ...live(id, group, icon, plugins), devOnly: true as const })
const page = (id: string, group: ModuleGroup, icon: IconId, screen: NonNullable<ModuleDef["page"]>) =>
    ({ id, group, icon, status: "live" as const, plugins: [], page: screen })
const soon = (id: string, group: ModuleGroup, icon: IconId) => ({ id, group, icon, status: "soon" as const, plugins: [] })

/**
 * Every module page, in sidebar order, and what each one edits. The sidebar, the routes, the icons and the coverage test all
 * read this list. Names and texts are the `modules.<id>.*` keys of the client catalog. A plugin belongs to exactly one live module.
 */
export const MODULES: readonly ModuleDef[] = [
    page("live-view", "overview", "all-seeing-eye", "liveView"),
    page("live-map", "overview", "treasure-map", "liveMap"),
    soon("castle-manager", "account", "castle"),
    live("wheel-spin", "account", "tarot-10-wheel-of-fortune", ["wheelSpin"]),
    live("overseers", "account", "overlord-helm", ["overseers"]),
    live("food-manager", "account", "bread", ["foodManager"]),
    live("messages", "account", "envelope", ["chat"]),
    live("berimond", "attacks", "crossed-axes", ["berimondKingdom"]),
    live("rift-raid", "attacks", "magic-portal", ["attackRift"]),
    {
        ...live("towers", "attacks", "stone-tower",
            ["attackBarronsGreatEmpire", "attackBarronsBurningSands", "attackBarronsEverWinterGlacier", "attackBarronsFirePeaks"], "kingdoms"),
        kingdoms: [0, 1, 2, 3],
        global: { accountCap: true as const, each: "kingdoms" as const, dailyCapOption: "maxPerDay", soon: ["lootPriority", "stopAfterDefeat", "speedBonus"] },
    },
    live("leveller", "attacks", "rank-3", ["attackLeveller"]),
    {
        ...live("nom-sam-daimyo", "attacks", "cloaked-figure-on-horseback", ["attackNomads", "attackSamurai", "attackDaimyo"], "per-plugin"),
        global: { accountCap: true as const, each: "events" as const, soon: ["stopAfterDefeat"] },
    },
    live("storms", "attacks", "sinking-ship", ["attackStormForts", "meadReplaceStorm", "foodSendStorm"], "per-plugin"),
    live("fortress", "attacks", "locked-fortress",
        ["attackFortressesBurningSands", "attackFortressesEverWinterGlacier", "attackFortressesFirePeaks"], "per-plugin"),
    live("khan", "attacks", "wolf-head", ["attackKhan"]),
    live("green-berimond", "attacks", "viking-helmet", ["attackBerimondInvasion"]),
    live("invasion-events", "attacks", "raven", ["attackForeign", "attackBloodcrows"], "per-plugin"),
    live("blade-coast", "attacks", "kraken-tentacle", ["bladeCoast"]),
    page("virtual-presets", "attacks", "battle-gear", "virtualPresets"),
    live("shops", "shops", "shopping-cart", ["eventShopBlacksmith", "buyTools", "eventShopNomadKhan", "eventShopSamurai"], "per-plugin"),
    soon("coin-farmer", "bth", "coins-pile"),
    soon("bth-blacksmith", "bth", "gear-hammer"),
    soon("influence-farming", "bth", "imperial-crown"),
    soon("recruiter", "bth", "swordman"),
    soon("equipment-manager", "bth", "mail-shirt"),
    soon("mp-builder", "bth", "tower-bridge"),
    soon("outer-realms", "outer-realms", "flying-flag"),
    live("recruit-tools-heal", "utility", "healing-shield", ["recruitTools", "healTroops"], "per-plugin"),
    live("refinery-toolsmith", "utility", "stone-crafting", ["toolsmith", "refineryToolsmith"], "per-plugin"),
    live("daily-chores", "utility", "calendar", ["loginBonus", "resourceCarts", "mercenaryMissions", "taxCollector", "helpRequests"], "sections"),
    live("troop-transfer", "utility", "caravan", ["troopTransfer"]),
    live("alliance-donations", "utility", "shaking-hands", ["allianceDonation", "colossusEventDonate"], "per-plugin"),
    live("native-village", "utility", "huts-village", ["nativeVillage"]),
    live("send-resources", "utility", "wheelbarrow", ["sendResources"]),
    live("castle-builder", "utility", "stone-wall", ["build", "buildSupply", "repairBuildings"], "per-plugin"),
    live("feast-equipment", "utility", "steak", ["feast", "sellStoredEquipment"], "per-plugin"),
    live("alert-autostation", "defense", "siren", ["autoStation"]),
    live("asset-monitor", "defense", "open-treasure-chest", ["assetMonitor"]),
    live("attack-castle-lords", "pvp", "sword-clash", ["attackCastleLords"]),
    live("discord-attacks", "discord", "sword-clash", ["incomingAttacks", "outgoingAttacks"], "per-plugin"),
    live("discord-events", "discord", "trumpet-flag", ["fortress", "aquaIsland", "aquaTower"], "per-plugin"),
    dev("dev-preview", "settings", "erlenmeyer", ["devSettingsPreview"]),
].map((module, index) => ({ ...module, order: (index + 1) * 10 }))

/**
 * Module pages that were merged into another. Each old address leads to the module that holds its plugin now, on that
 * plugin's tab when the module lays its plugins out in tabs. Offer buyer was a "soon" page with no plugin, so it has no tab.
 */
export const MODULE_REDIRECTS: Readonly<Record<string, { module: string; tab?: PluginKey }>> = {
    "armourer": { module: "shops", tab: "buyTools" },
    "blacksmith-event-shops": { module: "shops", tab: "eventShopBlacksmith" },
    "auto-feast": { module: "feast-equipment", tab: "feast" },
    "equip-sell": { module: "feast-equipment", tab: "sellStoredEquipment" },
    "offer-buyer": { module: "shops" },
}

/**
 * The plugin that buys automatically in each Store shop. They make up the "shops" module, which the Store edits: each
 * shop's settings and each item's refill are set on its Store page, not on an Automation page.
 */
export const STORE_PLUGINS = {
    blacksmith: "eventShopBlacksmith",
    armourer: "buyTools",
    nomadKhan: "eventShopNomadKhan",
    samurai: "eventShopSamurai",
} as const satisfies Readonly<Record<string, PluginKey>>

/**
 * The plugins that hold an account's own settings: the pause between attacks, the daily cap, the time skips, the shutoff timer,
 * the commander map and the gge-tracker.com consent.
 * They belong to no module. The account's side panel edits them on its Account settings tab.
 */
export const ACCOUNT_SETTINGS_PLUGINS: readonly PluginKey[] = ["attack", "skips", "shutoffTimer", "commander", "ggeTracker"]

/** The module whose page edits a plugin, if any. */
export const moduleOfPlugin = (key: PluginKey): ModuleDef | undefined => MODULES.find(module => module.plugins.includes(key))
