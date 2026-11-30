import { describe, expect, test } from "vitest"
import { DISCORD_EVENTS, DiscordEventAlerts, discordEventAlerts, discordEventById } from "../src/discord-events.ts"
import { EventStarted } from "../src/worker-messages.ts"

describe("the events a player can be alerted to", () => {
    test("each game event id and each key is listed once", () => {
        expect(new Set(DISCORD_EVENTS.map(e => e.id)).size).toBe(DISCORD_EVENTS.length)
        expect(new Set(DISCORD_EVENTS.map(e => e.key)).size).toBe(DISCORD_EVENTS.length)
    })

    test("the main events alert by default and the player's own choices win", () => {
        const defaults = discordEventAlerts(undefined)
        expect(Object.keys(defaults).sort()).toEqual(DISCORD_EVENTS.map(e => e.key).sort())
        expect(defaults.nomad).toBe(true)
        expect(defaults.samurai).toBe(true)
        expect(defaults.berimondInvasion).toBe(true)
        expect(defaults.stormIslands).toBe(true)
        expect(discordEventAlerts({ nomad: false })).toMatchObject({ nomad: false, samurai: true })
    })

    test("a stored value that is not a choice is ignored", () => {
        expect(discordEventAlerts({ nomad: "yes", gone: true })).toEqual(discordEventAlerts({}))
        expect(discordEventAlerts("nonsense")).toEqual(discordEventAlerts({}))
    })

    test("a save must name every event", () => {
        expect(DiscordEventAlerts.safeParse(discordEventAlerts({})).success).toBe(true)
        expect(DiscordEventAlerts.safeParse({ nomad: true }).success).toBe(false)
    })

    test("an event is found by the game's id", () => {
        expect(discordEventById(102)?.key).toBe("stormIslands")
        expect(discordEventById(99999)).toBeUndefined()
    })
})

describe("a worker's EventStarted message", () => {
    test("needs a whole event id and an end time", () => {
        expect(EventStarted.safeParse({ eventId: 72, endsAt: 1_800_000_000_000, atLogin: false }).success).toBe(true)
        expect(EventStarted.safeParse({ eventId: "72", endsAt: 1, atLogin: false }).success).toBe(false)
        expect(EventStarted.safeParse({ eventId: 72, endsAt: 1 }).success).toBe(false)
    })
})
