import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { FeedAction, PublicAccount, ReadBack, ReadBackMovement } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { MarchRoute } from "../src/components/MarchRoute.tsx"
import { LiveMapView } from "../src/pages/LiveMap.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })
const AT = 1_800_000_000_000
const S = 1000

afterEach(() => vi.useRealTimers())

const KEEP = { kingdom: 0, id: 1001, name: "Ada's Keep", x: 100, y: 200, type: 1 }
const SANDS = { kingdom: 1, id: 3001, name: "Sand Keep", x: 40, y: 60, type: 12 }
const raid: ReadBackMovement = {
    id: 7, side: "incoming", kind: "attack", byGame: false, kingdom: 0, from: { type: 1, x: 300, y: 320, name: "Raider's Hold" }, to: { type: 1, x: 100, y: 200, name: "Ada's Keep" },
    sender: "Raider", troops: null, totalSeconds: 900, arrivesAt: AT + 600 * S, stationedUntil: null,
}
const sent: ReadBackMovement = { ...raid, id: 8, side: "own", from: raid.to, to: { type: 2, x: 160, y: 240, name: null }, sender: null, arrivesAt: AT + 120 * S }

const account = (over: Partial<NonNullable<PublicAccount["status"]>> = {}, autoStationOn = true): PublicAccount => ({
    id: "00000000-0000-4000-8000-000000000001", name: "Ada", serverId: 1, desiredState: "running", externalEvent: false, createdAt: new Date(AT),
    isTwin: false, entitled: true, licence: null, schedule: null, sleepingUntil: null,
    plugins: { autoStation: { enabled: autoStationOn, options: {} }, feast: { enabled: true, options: {} } },
    status: {
        actualState: "running", heartbeatAt: null, lastError: null, bannedUntil: null, castles: [KEEP, SANDS], commanders: null, gamePresets: [], resources: null, storeBalances: {},
        readBack: null, session: null, bladeCoast: null, overseers: null, rift: null, actions: [],
        pluginStates: { autoStation: { state: "running", reasonKey: "statusStationWatching", params: { count: 2 } }, feast: { state: "waiting", reasonKey: null, params: {} } },
        autoStation: {
            dryRun: false,
            threats: [{ kingdom: 0, castleId: 1001, name: "Ada's Keep", x: 100, y: 200, phase: "threatened", attacks: 1, landsAt: AT + 600 * S, leavesAt: AT + 540 * S, recallAt: null, troopsLeftHome: false }],
        },
        ...over,
    },
})
const readBack: ReadBack = { at: AT, castles: [], movements: [raid, sent], movementCount: 2, seen: [] }

const page = (shown: PublicAccount, wallClock = AT, reading = readBack) => {
    vi.useFakeTimers()
    vi.setSystemTime(wallClock)
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
            <MemoryRouter><LiveMapView account={shown} readBack={reading} /></MemoryRouter>
        </I18nextProvider>,
    )
}

describe("the Live map page", () => {
    test("opens on the kingdom under attack and draws its castles, not another kingdom's", () => {
        const html = page(account())
        expect(html).toContain("<svg")
        expect(html).toContain(">Ada&#x27;s Keep</text>")
        expect(html).not.toContain(">Sand Keep</text>")
        expect(html).toContain(client["plugins.kingdom.1"])
    })

    test("draws the attack on the account as a red arrow and every march with its countdown", () => {
        const html = page(account())
        expect(html).toContain('class="gge-map-arrow"')
        expect(html.match(/class="gge-map-march"/g)).toHaveLength(2)
        expect(html).toContain("Lands in 2:00")
        expect(html).toContain("Lands in 10:00")
    })

    test("says what Auto Station plans for the threatened castle, and why", () => {
        const html = page(account())
        expect(html).toContain(client["liveMap.threats.attackBy"].replace("{{sender}}", "Raider"))
        expect(html).toContain("Ada&#x27;s Keep is under attack. Its troops leave at")
        expect(html).toContain("That is 60 seconds before the first attack lands")
    })

    test("says Auto Station is off when the player switched it off", () => {
        const html = page(account({ autoStation: null }, false))
        expect(html).toContain(client["liveMap.plan.off"])
    })

    test("has a card for each module at work, in the plugin's own words", () => {
        const html = page(account())
        expect(html).toContain(client["modules.alert-autostation.name"])
        expect(html).toContain(client["modules.feast-equipment.name"])
        expect(html).toContain("Watching 2 castles for attacks by players.")
    })

    test("asks for the bot to be started before it shows any module's work", () => {
        const html = page(account({ actualState: "stopped" }))
        expect(html).toContain(client["liveMap.modules.botStopped"])
        expect(html).not.toContain(client["modules.shops.name"])
    })

    test("says the figures are the bot's last known while it is stopped", () => {
        const html = page(account({ actualState: "stopped" }), AT + 3600 * S)
        expect(html).toContain("The bot is stopped. These are the figures from its last run, an hour ago.")
        expect(html).not.toContain("Updated")
    })

    test("shows no live station plan for a stopped bot, even though its last run left one behind", () => {
        const html = page(account({ actualState: "stopped" }), AT + 3600 * S)
        expect(html).not.toContain("Its troops leave at")
        expect(html).not.toContain("That is 60 seconds before")
        expect(html).toContain(client["liveMap.plan.stopped"].replace("'", "&#x27;"))
    })

    test("freezes a stopped bot's march clocks where its last report left them", () => {
        const html = page(account({ actualState: "stopped" }), AT + 3600 * S)
        expect(html).toContain("Lands in 2:00")
        expect(html).toContain("Lands in 10:00")
    })

    test("says when the figures were updated while the bot runs", () => {
        const html = page(account(), AT + 30 * S)
        expect(html).toContain("Updated a few seconds ago.")
        expect(html).not.toContain("last run")
    })
})

describe("what the map says about a march", () => {
    test("names a target by what it is, with the soldiers on their way to it", () => {
        const html = page(account(), AT, { ...readBack, movements: [{ ...sent, troops: 1200 }], movementCount: 1 })
        expect(html).toContain(`${client["liveMap.place.tower0"]} (160:240)`)
        expect(html).toContain("Soldiers: 1,200")
    })

    test("says how many marches there are when the report couldn't carry them all", () => {
        expect(page(account(), AT, { ...readBack, movementCount: 64 })).toContain("Showing the first 2 of 64 marches.")
        expect(page(account())).not.toContain("Showing the first")
    })

    test("keeps the game's own attack out of the list of players' attacks", () => {
        const html = page(account({ autoStation: null }), AT, { ...readBack, movements: [{ ...raid, byGame: true, sender: null }], movementCount: 1 })
        expect(html).toContain(client["liveMap.legend.raid"])
        expect(html).toContain(client["liveMap.threats.none"])
    })

    test("draws a target the bot has seen, named, though no march is heading for it", () => {
        const html = page(account(), AT, { ...readBack, seen: [{ kingdom: 0, type: 27, x: 120, y: 210 }, { kingdom: 1, type: 27, x: 50, y: 50 }] })
        expect(html).toContain(`<title>${client["liveMap.place.nomadCamp"]} (120:210)</title>`)
        expect(html).not.toContain("(50:50)")
    })
})

describe("the feed of what the bot did", () => {
    test("offers attacks and everything else apart only when it holds both", () => {
        const attack: FeedAction = { kind: "attackSent", tag: "attackNomads", at: AT, dryRun: false, kingdom: 0, x: 1, y: 2, troops: 5, tools: 0, log: null }
        expect(page(account({ actions: [attack, gates] }))).toContain(client["liveMap.feed.rest"])
        expect(page(account({ actions: [attack] }))).not.toContain(client["liveMap.feed.rest"])
    })

    const gates: FeedAction = { kind: "gatesBought", tag: "autoStation", at: AT - 120 * S, dryRun: false, castle: "Ada's Keep", rubies: 1500, log: { id: 42, tag: "autoStation" } }
    const refused: FeedAction = { kind: "refused", tag: "attackKhan", at: AT - 3 * 3600 * S, command: "cra", error: "LORD_IS_USED", count: 1, log: null }
    const shown = account({ actions: [gates, refused] })

    test("says in plain words what the bot did, newest first, and how long ago", () => {
        const html = page(shown)
        const opened = html.indexOf("Opened the gates of Ada&#x27;s Keep for 1,500 rubies.")
        const refusal = html.indexOf("An attack was refused because the commander was still away.")
        expect(opened).toBeGreaterThan(-1)
        expect(refusal).toBeGreaterThan(opened)
        expect(html).toContain(">2 minutes ago</time>")
        expect(html).toContain(">3 hours ago</time>")
    })

    test("says an entry newer than the page's clock happened a few seconds ago, never that it will", () => {
        const html = page(account({ actions: [{ ...gates, at: AT + 2 * S }] }))
        expect(html).toContain(">a few seconds ago</time>")
        expect(html).not.toContain("in a few seconds")
    })

    test("links an entry to its log line, and one without a line to its script's lines", () => {
        const html = page(shown)
        expect(html).toMatch(new RegExp(`href="/a/${shown.id}/logs\\?tag=autoStation&amp;line=42"[^>]*>${client["liveMap.feed.log"]}</a>`))
        expect(html).toMatch(new RegExp(`href="/a/${shown.id}/logs\\?tag=attackKhan"[^>]*>${client["liveMap.feed.logs"]}</a>`))
    })

    test("says what a stopped bot did last, and that it is stopped", () => {
        const html = page(account({ actualState: "stopped", actions: [gates] }), AT + 3600 * S)
        expect(html).toContain(client["liveMap.feed.stopped"])
        expect(html).toContain("Opened the gates of Ada&#x27;s Keep")
        expect(page(shown)).not.toContain(client["liveMap.feed.stopped"])
    })

    test("says when the bot hasn't done anything yet", () => {
        expect(page(account())).toContain(client["liveMap.feed.empty"])
    })
})

describe("a march's route", () => {
    const from = { type: 1, x: 1, y: 2, name: "A" }
    const to = { type: 1, x: 3, y: 4, name: "B" }
    const route = async (lng: string) => {
        await i18n.changeLanguage(lng)
        try {
            return renderToStaticMarkup(<I18nextProvider i18n={i18n}><MarchRoute from={from} to={to} kingdom={0} /></I18nextProvider>)
        } finally { await i18n.changeLanguage("en") }
    }

    test("points right when the page reads left to right", async () => expect(await route("en")).toContain("→"))
    test("points left when the page reads right to left", async () => {
        const html = await route("ar")
        expect(html).toContain("←")
        expect(html).not.toContain("→")
    })
})
