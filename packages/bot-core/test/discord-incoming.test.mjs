import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { fakeDiscordHub } = require("./harness/fake-discord-hub.cjs")
const { PNG, settle, attack, loadAttackPlugin, loadWithMovementList, visibleArmy } = require("./harness/discord-attacks.cjs")
const en = require("../locales/en.json")
const ar = require("../locales/ar.json")

afterEach(() => vi.useRealTimers())

const RED = 0xed4245
const fieldNames = ["Defender", "Attacker", "Location", "Kingdom", "Coordinates", "Remaining Time", "Attack Size", "Troops inside castle"]
const fieldsOf = embed => Object.fromEntries(embed.fields.map(f => [f.name, f.value]))

const adaCastle = (units, overrides = {}) => ({ kingdomID: 0, id: 77, unitInventory: units, unitsSyncedAt: 1_799_999_940_000, ...overrides })
const unit = (amount, role = "melee") => ({ unitInfo: { role }, amount })
const withArmy = { canSeeArmy: true, left: [unit(10)], middle: [unit(5), unit(99, null)], right: [], courtyard: [] }
const adaAttack = (overrides = {}) =>
    attack({ targetAttack: { x: 3, y: 4, extraData: [77, , , , , , , "Ada's Keep"] }, ...overrides })

function loadIncoming(hub, options = { channelID: "1" }, castles = []) {
    const loaded = loadAttackPlugin("incomingAttacks", hub, options, castles)
    loaded.bot.playerInfo.playerID = 5
    return loaded
}

describe("an incoming attack post", () => {
    test("is an embed with a red bar and the castle's eight details", async () => {
        vi.useFakeTimers({ toFake: ["Date"] })
        vi.setSystemTime(1_800_000_000_000)
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "online" }] })
        const { movementEvents } = loadIncoming(hub, { channelID: "1" }, [adaCastle([unit(1000), unit(250), unit(40, null)])])

        movementEvents.emit("outgoing", adaAttack({ ...withArmy, deltaTime: Date.now() }))
        await settle()

        const [embed] = hub.embeds("1")[0]
        expect(hub.contents("1")).toEqual(["Incoming on: Ada's Keep\n<@7> "])
        expect(hub.embeds("1")[0]).toHaveLength(1)
        expect(embed.title).toBe("Incoming Attack")
        expect(embed.color).toBe(RED)
        expect(embed.fields.map(f => f.name)).toEqual(fieldNames)
        expect(fieldsOf(embed)).toEqual({
            Defender: "Ada", Attacker: "Raider (Wolves)", Location: "Ada's Keep", Kingdom: "greatEmpire",
            Coordinates: "3:4", "Remaining Time": "<t:1800000100:R>", "Attack Size": "15", "Troops inside castle": "1250 (last read <t:1799999940:R>)",
        })
        expect(hub.sent("channelSend")[0].payload.files.map(f => f.name)).toEqual(["attack.png"])
    })

    test("says unknown for an army not yet seen and for troops in a castle that isn't the player's own", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub, { channelID: "1" }, [adaCastle([unit(1000)])])

        movementEvents.emit("outgoing", adaAttack({ targetOwner: { ownerID: 6, allianceID: 9, name: "Friend" } }))
        await settle()

        expect(fieldsOf(hub.embeds("1")[0][0])).toMatchObject({ "Attack Size": "Unknown", "Troops inside castle": "Unknown" })
    })

    test("says unknown for troops when the player's castle has no troop list yet, and 0 for a seen empty army", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub, { channelID: "1" }, [adaCastle(undefined)])

        movementEvents.emit("outgoing", adaAttack({ canSeeArmy: true }))
        await settle()

        expect(fieldsOf(hub.embeds("1")[0][0])).toMatchObject({ "Attack Size": "0", "Troops inside castle": "Unknown" })
    })

    test("shows the troop count alone when the castle's last read time is not known", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub, { channelID: "1" }, [adaCastle([unit(1000)], { unitsSyncedAt: undefined })])

        movementEvents.emit("outgoing", adaAttack())
        await settle()

        expect(fieldsOf(hub.embeds("1")[0][0])["Troops inside castle"]).toBe("1000")
    })

    test("falls back to the coordinates or Unknown for a name the game left empty, so Discord accepts every field", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", adaAttack({
            sourceOwner: { ownerID: 1, allianceID: 2, name: "", allianceName: "" },
            targetOwner: { ownerID: 5, allianceID: 9, name: "  " },
            targetAttack: { x: 3, y: 4, extraData: [77, , , , , , , ""] },
        }))
        await settle()

        const [embed] = hub.embeds("1")[0]
        expect(fieldsOf(embed)).toMatchObject({ Defender: "Unknown", Attacker: "Unknown", Location: "3:4" })
        expect(embed.fields.every(f => f.value.length > 0)).toBe(true)
        expect(hub.contents("1")).toEqual(["Incoming on: 3:4"])
    })

    test("shows markdown in a name literally", async () => {
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "**Ada**", presenceStatus: "online" }] })
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", adaAttack({
            sourceOwner: { ownerID: 1, allianceID: 2, name: "__Raider__ ~~x~~", allianceName: "[a](http://x) |s|" },
            targetOwner: { ownerID: 5, allianceID: 9, name: "**Ada**" },
            targetAttack: { x: 3, y: 4, extraData: [77, , , , , , , "> `Keep` *1*"] },
        }))
        await settle()

        expect(fieldsOf(hub.embeds("1")[0][0])).toMatchObject({
            Defender: "\\*\\*Ada\\*\\*",
            Attacker: "\\_\\_Raider\\_\\_ \\~\\~x\\~\\~ (\\[a\\]\\(http://x\\) \\|s\\|)",
            Location: "\\> \\`Keep\\` \\*1\\*",
        })
        expect(hub.contents("1")).toEqual(["Incoming on: \\> \\`Keep\\` \\*1\\*\n<@7> "])
    })

    test("a castle named like a mention cannot ping from the message text", async () => {
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "online" }] })
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", adaAttack({ targetAttack: { x: 3, y: 4, extraData: [77, , , , , , , "@everyone"] } }))
        await settle()

        expect(hub.contents("1")[0].split("\n")[0]).toBe("Incoming on: @​everyone")
    })

    test("a send Discord refuses is logged once and neither crashes the plugin nor blocks the next alert", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        const hub = fakeDiscordHub({ refuseSends: "Invalid Form Body" })
        const { movementEvents } = loadIncoming(hub)
        const raid = adaAttack()

        movementEvents.emit("outgoing", raid)
        await settle()
        Object.assign(raid, withArmy)
        movementEvents.emit("outgoing", raid)
        movementEvents.emit("ended", raid)
        await settle()

        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0][0]).toContain("Invalid Form Body")
        expect(hub.sent("messageEdit")).toEqual([])
        warn.mockRestore()
    })

    test("keeps the @everyone option in the message text", async () => {
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "online" }] })
        const { movementEvents } = loadIncoming(hub, { channelID: "1", mentionEveryone: true })

        movementEvents.emit("outgoing", adaAttack())
        await settle()

        expect(hub.contents("1")).toEqual(["Incoming on: Ada's Keep\n<@7>  @everyone"])
    })

    test("asks to ping its defender, and @everyone only when the player turned the option on", async () => {
        const members = [{ id: "7", displayName: "Ada", presenceStatus: "online" }]
        const on = fakeDiscordHub({ members })
        loadIncoming(on, { channelID: "1", mentionEveryone: true }).movementEvents.emit("outgoing", adaAttack())
        const off = fakeDiscordHub({ members })
        loadIncoming(off).movementEvents.emit("outgoing", adaAttack())
        await settle()

        expect(on.sent("channelSend")[0].payload.mentions).toEqual({ users: ["7"], everyone: true })
        expect(off.sent("channelSend")[0].payload.mentions).toEqual({ users: ["7"], everyone: false })
    })

    test("a defender missing from the channel pings nobody", async () => {
        const hub = fakeDiscordHub()
        loadIncoming(hub).movementEvents.emit("outgoing", adaAttack())
        await settle()

        expect(hub.sent("channelSend")[0].payload.mentions).toEqual({ users: [], everyone: false })
    })

    test("takes the defender's name without an event server suffix", async () => {
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "online" }] })
        const { movementEvents, bot } = loadIncoming(hub)
        bot.botConfig.externalEvent = true

        movementEvents.emit("outgoing", adaAttack({ targetOwner: { ownerID: 5, allianceID: 9, name: "Ada_ev3" } }))
        await settle()

        expect(hub.contents("1")).toEqual(["Incoming on: Ada's Keep\n<@7> "])
        expect(fieldsOf(hub.embeds("1")[0][0]).Defender).toBe("Ada")
    })

    test("names its fields in the bot's language", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents, bot } = loadIncoming(hub)
        bot.i18n.__ = key => ar[key] ?? key

        movementEvents.emit("outgoing", adaAttack())
        await settle()

        const [embed] = hub.embeds("1")[0]
        expect(embed.title).toBe(ar.incomingEmbedTitle)
        expect(embed.fields.map(f => f.name)).toEqual(
            ["incomingDefender", "incomingAttacker", "incomingLocation", "incomingKingdom", "incomingCoordinates", "incomingRemaining", "incomingAttackSize", "incomingTroops"].map(key => ar[key]))
        expect(embed.fields[0].name).not.toBe(en.incomingDefender)
    })

    test("is sent with its army picture when the army is visible, and gains it once the army is seen", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents, layouts } = loadIncoming(hub)
        const raid = adaAttack()

        movementEvents.emit("outgoing", raid)
        await settle()
        expect(hub.embeds("1")[0][0].image).toBeUndefined()

        Object.assign(raid, withArmy)
        movementEvents.emit("outgoing", raid)
        await settle()
        movementEvents.emit("outgoing", raid)
        await settle()

        const [edit] = hub.sent("messageEdit")
        expect(hub.sent("messageEdit")).toHaveLength(1)
        expect(edit.payload.files.map(f => [f.name, [...f.data]])).toEqual([["attack.png", PNG]])
        expect(hub.embeds("1")[0][0].image).toEqual({ url: "attachment://attack.png" })
        expect(fieldsOf(hub.embeds("1")[0][0])["Attack Size"]).toBe("15")
        expect(hub.contents("1")).toHaveLength(1)

        movementEvents.emit("outgoing", adaAttack({ canSeeArmy: true }))
        await settle()
        expect(hub.embeds("1")[1][0].image).toEqual({ url: "attachment://attack.png" })
        expect(hub.sent("channelSend")[1].payload.files.map(f => f.name)).toEqual(["attack.png"])
        expect(layouts).toHaveLength(2)
    })

    test("read from the game's movement list is the same embed, later gaining its picture", async () => {
        const hub = fakeDiscordHub()
        const gam = loadWithMovementList("incomingAttacks", hub, { channelID: "1" })

        gam()
        await settle()
        gam({ army: visibleArmy })
        await settle()

        expect(hub.contents("1")).toHaveLength(1)
        expect(hub.sent("channelSend")[0].payload.files).toBeUndefined()
        expect(hub.sent("messageEdit")).toHaveLength(1)
        expect(fieldsOf(hub.sent("channelSend")[0].payload.embeds[0])["Attack Size"]).toBe("Unknown")
        expect(fieldsOf(hub.embeds("1")[0][0])).toMatchObject({ Location: "Ada's Keep", Coordinates: "3:4", "Attack Size": "0" })
        expect(hub.embeds("1")[0][0].image).toEqual({ url: "attachment://attack.png" })
    })

    test("an attack between strangers, and one by the alliance itself, are not posted", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", attack({ targetOwner: { ownerID: 6, allianceID: 3, name: "Stranger" } }))
        movementEvents.emit("outgoing", attack({ sourceOwner: { ownerID: 1, allianceID: 9, name: "Friend" }, targetOwner: { ownerID: 6, allianceID: 9, name: "Pal" } }))
        await settle()

        expect(hub.sent("channelSend")).toEqual([])
    })

    test("a storm attack goes to the storm channel, or to the first channel when none is set", async () => {
        const hub = fakeDiscordHub({ channelIds: ["1", "2"] })
        loadIncoming(hub, { channelID: "1", stormChannelID: "2" }).movementEvents.emit("outgoing", adaAttack({ kingdomID: 4 }))
        await settle()

        expect(hub.contents("1")).toEqual([])
        expect(hub.embeds("2")).toHaveLength(1)
        expect(fieldsOf(hub.embeds("2")[0][0]).Kingdom).toBe("stormIslands")

        const other = fakeDiscordHub({ channelIds: ["1", "2"] })
        loadIncoming(other, { channelID: "1", stormChannelID: "" }).movementEvents.emit("outgoing", adaAttack({ kingdomID: 4 }))
        await settle()

        expect(other.embeds("1")).toHaveLength(1)
        expect(other.embeds("2")).toEqual([])
    })

    test("a target who is away is pinged again as the attack nears, until they come online", async () => {
        vi.useFakeTimers()
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "idle" }] })
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", adaAttack())
        await vi.advanceTimersByTimeAsync(1000)
        expect(hub.contents("1")).toHaveLength(1)

        await vi.advanceTimersByTimeAsync(34_000)
        expect(hub.contents("1").slice(1)).toEqual(["<@7> ", "<@7> "])
        expect(hub.sent("channelSend").slice(1).map(s => s.payload.mentions)).toEqual([{ users: ["7"] }, { users: ["7"] }])

        hub.members[0].presenceStatus = "online"
        await vi.advanceTimersByTimeAsync(66_000)
        expect(hub.contents("1")).toHaveLength(3)
    })

    test("a target who is online gets no reminders", async () => {
        vi.useFakeTimers()
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "dnd" }] })
        const { movementEvents } = loadIncoming(hub)

        movementEvents.emit("outgoing", adaAttack())
        await vi.advanceTimersByTimeAsync(100_000)

        expect(hub.contents("1")).toHaveLength(1)
    })

    test("an attack the game removes before it lands is marked cancelled, and its reminders stop", async () => {
        vi.useFakeTimers()
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "idle" }] })
        const { movementEvents } = loadIncoming(hub)
        const raid = adaAttack()

        movementEvents.emit("outgoing", raid)
        await vi.advanceTimersByTimeAsync(1000)
        const [posted] = hub.contents("1")

        movementEvents.emit("ended", raid)
        await vi.advanceTimersByTimeAsync(0)

        const [embed] = hub.embeds("1")[0]
        expect(hub.contents("1")).toEqual([posted])
        expect(embed.title).toBe("Attack cancelled")
        expect(embed.color).not.toBe(RED)
        expect(embed.fields.map(f => f.name)).not.toContain("Remaining Time")
        expect(fieldsOf(embed)).toMatchObject({ Defender: "Ada", Location: "Ada's Keep" })
        expect(hub.sent("messageEdit")).toHaveLength(1)

        await vi.advanceTimersByTimeAsync(200_000)
        expect(hub.contents("1")).toHaveLength(1)
    })

    test("an attack that lands is not marked cancelled", async () => {
        vi.useFakeTimers()
        const hub = fakeDiscordHub({ members: [{ id: "7", displayName: "Ada", presenceStatus: "online" }] })
        const { movementEvents } = loadIncoming(hub)
        const raid = adaAttack()

        movementEvents.emit("outgoing", raid)
        await vi.advanceTimersByTimeAsync(101_000)
        movementEvents.emit("ended", raid)
        await vi.advanceTimersByTimeAsync(1000)

        expect(hub.sent("messageEdit")).toEqual([])
        expect(hub.embeds("1")[0][0].color).toBe(RED)
    })

    test("fifty attacks at once are all posted", async () => {
        const hub = fakeDiscordHub()
        const { movementEvents } = loadIncoming(hub)

        for (let i = 0; i < 50; i++)
            movementEvents.emit("outgoing", adaAttack())
        await settle()
        await settle()

        expect(hub.embeds("1")).toHaveLength(50)
    })
})
