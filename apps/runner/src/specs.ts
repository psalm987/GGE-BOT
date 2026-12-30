import { createHash } from "node:crypto"
import { and, eq, inArray } from "drizzle-orm"
import {
    NO_PROXY_FREE, ManualPlan, blocksInForce, TOO_MANY_ATTACK_PLUGINS, attackPluginLimit, effectivePluginConfig, enabledAttackPlugins, scheduleState, storedSchedule, withLatestItems,
    type OptionValue, type PluginCatalogEntry, type PluginSettings,
} from "@gge/contracts"
import { appSettings, botStatus, gameAccounts, latestItemVersions, loadStanding, ownerColumns, pluginBlocks, pluginSettings, servers, users, virtualPresets, type Db } from "@gge/db"
import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { enabledProxiesOf, type SpecProxy } from "./proxies.ts"

/** Each enabled plugin's options, and beside them where its file is and the catalog's `eventOnly`, which the bot acts on itself. */
export type WorkerPlugins = Record<string, Record<string, OptionValue> & { state: true; filename: string; eventOnly?: number }>

/** Everything needed to run one account, as the database wants it right now. */
export type BotSpec = {
    accountId: string
    ownerId: string
    name: string
    serverId: number
    serverLabel: string
    host: string
    zone: string
    externalEvent: boolean
    passwordSealed: Buffer
    plugins: WorkerPlugins
    /** The proxy the bot connects through; null connects directly. An event twin has its main's. */
    proxy: SpecProxy | null
    /**
     * Changes here need a fresh login: credentials, server, event mode, the proxy. A change to the set of plugins does
     * too, which the supervisor tells from `plugins`, since an event plugin that finished may be dropped without one.
     */
    restartKey: string
    /**
     * What the player chose: the login, and the plugins they turned on, also ones an admin blocked. Only a change here
     * ends a wait that protects the player, so a block or a proxy move doesn't log a bot in over them.
     */
    playerKey: string
    /** Changes here are pushed into the running worker. */
    optionsKey: string
    statusChannel: string | null
    /** Set when the account must not run, with the reason shown to the player. */
    refusal?: string
}

/** What the database wants at one moment. */
export type Wanted = {
    /** The accounts to run. */
    specs: Map<string, BotSpec>
    /** The wanted accounts that are outside their schedule. */
    sleeping: Set<string>
    /** The sleeping accounts whose status still shows an error from before they slept. */
    staleErrors: Set<string>
    /**
     * The next time a wanted account's schedule starts or stops it, or one of its owner's licences starts or ends.
     * Null when no schedule does within scheduleState's horizon and no licence does at all.
     */
    nextChange: Date | null
}

/**
 * How long to wait before a reconcile for the schedule edge at `nextChange`, a second late so the edge has passed.
 * Undefined when there is no edge within `withinMs`, which the periodic reconcile covers.
 */
export function edgeDelayMs(nextChange: Date | null, now: number, withinMs: number) {
    if (!nextChange)
        return undefined
    const delay = Math.max(0, nextChange.getTime() - now) + 1000
    return delay < withinMs ? delay : undefined
}

/** `proxyRequired` refuses to run an account that has no proxy instead of connecting it directly. */
export async function loadSpecs(db: Db, registry: PluginRegistry, now = new Date(), { proxyRequired = false } = {}): Promise<Wanted> {
    const wanted = await db
        .select({ account: gameAccounts, server: servers, attackPluginCap: users.attackPluginCap, statusChannel: users.discordStatusChannel, owner: ownerColumns, actualState: botStatus.actualState })
        .from(gameAccounts)
        .innerJoin(users, eq(users.id, gameAccounts.ownerId))
        .innerJoin(servers, eq(servers.id, gameAccounts.serverId))
        .leftJoin(botStatus, eq(botStatus.accountId, gameAccounts.id))
        .where(and(eq(gameAccounts.desiredState, "running"), eq(users.status, "active")))
    // The API already refuses to start an account that may not run, but its time can end, and a demotion, a lowered limit
    // or a direct SQL edit can leave it wanted, so the runner checks again here. Before the schedule, so a sleeping
    // account keeps its place.
    const { entitled, mainOf, nextChange: licenceChange } = await loadStanding(db, [...new Map(wanted.map(r => [r.owner.id, r.owner])).values()], now)
    const allowed = wanted.filter(r => entitled.has(r.account.id))
        .map(r => ({ ...r, ...scheduleState(storedSchedule(r.account.schedule), now, r.account.id) }))
    const asleep = allowed.filter(r => !r.active)
    const sleeping = new Set(asleep.map(r => r.account.id))
    const staleErrors = new Set(asleep.filter(r => r.actualState === "error").map(r => r.account.id))
    const edges = [...allowed.map(r => r.nextChange), ...licenceChange.values()].flatMap(at => at ? [at.getTime()] : [])
    const nextChange = edges.length ? new Date(Math.min(...edges)) : null
    const rows = allowed.filter(r => r.active)
    const ids = rows.map(r => r.account.id)
    const settings = ids.length ? await db.select().from(pluginSettings).where(inArray(pluginSettings.accountId, ids)) : []
    const latest = ids.length ? await latestItemVersions(db) : new Map<number, number>()

    const blocked = blocksInForce(await db.select().from(pluginBlocks))

    const ownerIds = [...new Set(rows.map(r => r.account.ownerId))]
    const presets = ownerIds.length ? await db.select().from(virtualPresets).where(inArray(virtualPresets.ownerId, ownerIds)) : []

    const [defaults] = await db.select({ attackPluginCap: appSettings.attackPluginCap }).from(appSettings)
    const proxyHolder = (accountId: string) => mainOf.get(accountId) ?? accountId
    const proxyOf = await enabledProxiesOf(db, ids.map(proxyHolder))

    const specs = new Map<string, BotSpec>()
    for (const { account, server, attackPluginCap, statusChannel } of rows) {
        const saved: PluginSettings = withLatestItems(registry.catalog, Object.fromEntries(settings
            .filter(s => s.accountId === account.id)
            .map(s => [s.pluginKey, { enabled: s.enabled, options: s.options as Record<string, OptionValue> }])), latest)
        const plugins: WorkerPlugins = {}
        const plans = new Map(presets.filter(p => p.ownerId === account.ownerId).map(p => [p.id, p.plan]))
        const chosen = effectivePluginConfig(registry.catalog, saved)
        for (const [key, config] of Object.entries(chosen)) {
            if (blocked.has(key))
                continue
            const filename = registry.filenames.get(key)
            const eventOnly = registry.catalog.find(entry => entry.key === key)?.eventOnly
            if (filename)
                plugins[key] = { ...withPresetPlans(registry.catalog, key, config, plans), filename, ...(eventOnly !== undefined && { eventOnly }) }
        }
        const proxy = proxyOf.get(proxyHolder(account.id)) ?? null
        specs.set(account.id, {
            accountId: account.id,
            ownerId: account.ownerId,
            name: account.name,
            serverId: server.id,
            serverLabel: server.label,
            host: server.wsHost,
            zone: server.zone,
            externalEvent: account.externalEvent,
            passwordSealed: account.passwordSealed,
            plugins,
            proxy,
            restartKey: JSON.stringify([
                account.name, server.id, server.wsHost, server.zone, account.externalEvent, sha256(account.passwordSealed),
                proxy && [proxy.id, sha256(proxy.urlSealed)],
            ]),
            playerKey: JSON.stringify([account.name, server.id, account.externalEvent, sha256(account.passwordSealed), Object.keys(chosen).sort()]),
            optionsKey: JSON.stringify(plugins),
            statusChannel,
            ...(proxyRequired && !proxy && { refusal: NO_PROXY_FREE }),
            ...overCap(registry, saved, attackPluginLimit(attackPluginCap ?? defaults?.attackPluginCap ?? "8")),
        })
    }
    return { specs, sleeping, staleErrors, nextChange }
}

/**
 * Swaps each Waves option that names a virtual preset for that preset's plan. A preset that is gone, or whose stored plan no
 * longer parses, stays a `virtual` reference, which the bot reads as a deleted preset and stops the plugin for.
 */
function withPresetPlans<T extends Record<string, OptionValue>>(catalog: PluginCatalogEntry[], key: string, config: T, plans: Map<string, unknown>): T {
    const swapped: Record<string, OptionValue> = {}
    for (const def of catalog.find(entry => entry.key === key)?.options ?? []) {
        if (def.type !== "Waves")
            continue
        const value = config[def.key] as { kind?: string; presetId?: string } | undefined
        if (value?.kind !== "virtual")
            continue
        const plan = ManualPlan.safeParse(plans.get(value.presetId!))
        if (plan.success)
            swapped[def.key] = plan.data
    }
    return { ...config, ...swapped }
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

function overCap(registry: PluginRegistry, saved: PluginSettings, limit: number | null) {
    const enabled = enabledAttackPlugins(registry.catalog, saved)
    return limit !== null && enabled > limit ? { refusal: TOO_MANY_ATTACK_PLUGINS } : {}
}
