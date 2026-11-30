import { createRequire } from "node:module"
import { MessageChannel, Worker } from "node:worker_threads"
import { afterEach, expect, test, vi } from "vitest"
import { DiscordHub } from "../src/discord-hub.ts"
import { FakeDiscord, verifiedEverywhere } from "./fixtures/fake-discord.ts"

const require = createRequire(import.meta.url)
const pluginWorker = require.resolve("@gge/bot-core/test/harness/discord-worker.cjs")
const Action = require("@gge/bot-core/actions.json") as Record<string, number>

let worker: Worker | undefined
let hub: DiscordHub | undefined

afterEach(async () => {
    await worker?.terminate()
    await hub?.stop()
})

test("a bot's chat plugin bridges game chat and a Discord channel through the runner's one client", async () => {
    const client = new FakeDiscord()
    const channel = client.channel("1")
    const created = vi.fn(() => client)
    hub = new DiscordHub({ ownership: verifiedEverywhere, token: "token", createClient: created, logger: { log() {}, warn() {}, error() {} } })
    hub.start()

    const { port1: control, port2 } = new MessageChannel()
    const fromBot: { type: string; cmd?: string; params?: unknown; files?: string[] }[] = []
    control.on("message", message => fromBot.push(message))
    const bot = worker = new Worker(pluginWorker, {
        workerData: { name: "TheBot", plugins: { chat: { channelID: "1" } }, plugin: "plugins/discord/chat.js", ggeConfig: { discordHub: true }, control: port2 },
        transferList: [port2],
    })
    bot.on("message", ([type, payload]: [number, unknown]) => {
        if (type === Action.Discord)
            hub!.request(bot, "owner-1", payload)
    })

    // The plugin listens to the game only once it has the channel, so the line is repeated until it lands.
    await vi.waitFor(() => {
        control.postMessage({ type: "game", cmd: "acm", data: { CM: { PN: "Bob", MT: "to arms" } } })
        expect(channel.log.length).toBeGreaterThan(0)
    }, { timeout: 10_000, interval: 100 })
    expect(channel.log[0]).toMatchObject({ content: "Bob: to arms", author: { id: "999" } })

    channel.receive("on my way", { id: "501", bot: false, displayName: "Ada" }, { nickname: "Countess", displayHexColor: "#aa00ff" })
    await vi.waitFor(() => expect(fromBot.filter(m => m.type === "sent")).toHaveLength(1))
    expect(fromBot.find(m => m.type === "sent")).toEqual({ type: "sent", cmd: "acm", params: { M: "<color=#aa00ff>Countess<color>:  on my way" } })

    control.postMessage({ type: "discordModules" })
    await vi.waitFor(() => expect(fromBot.find(m => m.type === "discordModules")).toEqual({ type: "discordModules", files: [] }))
    expect(created).toHaveBeenCalledTimes(1)

    control.close()
})

const attackOnAda = {
    M: [{ M: { MID: 42, T: 0, KID: 0, OID: 1, SID: 1, TID: 5, TT: 600, PT: 100, HBW: -1,
        TA: [1, 3, 4, 5, 0, 0, 0, 0, 0, 0, "Ada's Keep"], SA: [1, 0, 0, 1, 0, 0, 0, 0, 0, 0, "Wolf Den"] } }],
    O: [{ OID: 1, N: "Raider", AID: 2, AN: "Wolves" }, { OID: 5, N: "Ada", AID: 9, AN: "Lambs" }],
}

test.each([
    { mentionEveryone: false, pinged: ["7"] },
    { mentionEveryone: true, pinged: ["7", "everyone"] },
])("an incoming attack alert pings its defender through the runner's client, and @everyone only when asked ($mentionEveryone)", async ({ mentionEveryone, pinged }) => {
    const client = new FakeDiscord()
    const channel = client.channel("1")
    channel.members.set("7", { id: "7", displayName: "Ada", presence: { status: "online" } })
    hub = new DiscordHub({ ownership: verifiedEverywhere, token: "token", createClient: () => client, logger: { log() {}, warn() {}, error() {} } })
    hub.start()

    const { port1: control, port2 } = new MessageChannel()
    const bot = worker = new Worker(pluginWorker, {
        workerData: {
            name: "TheBot", plugins: { incomingAttacks: { channelID: "1", mentionEveryone } }, plugin: "plugins/discord/incomingAttacks.js",
            ggeConfig: { discordHub: true }, playerInfo: { playerID: 99, alliance: { id: 9 } }, control: port2,
        },
        transferList: [port2],
    })
    bot.on("message", ([type, payload]: [number, unknown]) => {
        if (type === Action.Discord)
            hub!.request(bot, "owner-1", payload)
    })

    control.postMessage({ type: "game", cmd: "gam", data: attackOnAda, result: 0 })
    await vi.waitFor(() => expect(channel.log).toHaveLength(1), { timeout: 10_000, interval: 100 })

    expect(channel.log[0]!.content).toContain("<@7>")
    expect(channel.log[0]!.embeds).toHaveLength(1)
    expect(channel.log[0]!.pinged).toEqual(pinged)

    control.close()
})
