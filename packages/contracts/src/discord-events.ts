import * as z from "zod"

/** `id` is the game's `EID` in the event list. Nomad and Khan share event 72, and Samurai and Daimyo share 80. */
export const DISCORD_EVENTS = [
    { id: 72, key: "nomad", name: "Nomad invasion", defaultOn: true },
    { id: 80, key: "samurai", name: "Samurai invasion", defaultOn: true },
    { id: 85, key: "berimondInvasion", name: "Berimond invasion", defaultOn: true },
    { id: 3, key: "berimondKingdom", name: "Berimond Kingdom", defaultOn: true },
    { id: 102, key: "stormIslands", name: "Storm Islands", defaultOn: true },
    { id: 103, key: "bloodcrows", name: "Bloodcrow invasion", defaultOn: true },
    { id: 71, key: "foreign", name: "Foreign invasion", defaultOn: true },
    { id: 4, key: "bladeCoast", name: "Blade Coast", defaultOn: true },
    { id: 60, key: "nobilityContest", name: "Nobility Contest", defaultOn: false },
    { id: 83, key: "grandNobilityPrize", name: "Grand Nobility Prize", defaultOn: false },
    { id: 127, key: "enchantedSnowglobe", name: "The Enchanted Snowglobe", defaultOn: false },
] as const

export type DiscordEventKey = (typeof DISCORD_EVENTS)[number]["key"]

export const discordEventById = (eventId: number) => DISCORD_EVENTS.find(event => event.id === eventId)

const shape = Object.fromEntries(DISCORD_EVENTS.map(event => [event.key, z.boolean()])) as Record<DiscordEventKey, z.ZodBoolean>

export const DiscordEventAlerts = z.object(shape)
export type DiscordEventAlerts = z.infer<typeof DiscordEventAlerts>

const DEFAULTS = Object.fromEntries(DISCORD_EVENTS.map(event => [event.key, event.defaultOn])) as DiscordEventAlerts

export const discordEventAlerts = (stored: unknown): DiscordEventAlerts => ({ ...DEFAULTS, ...DiscordEventAlerts.partial().catch({}).parse(stored) })
