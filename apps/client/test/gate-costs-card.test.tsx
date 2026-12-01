import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { expect, test } from "vitest"
import type { PublicAccount } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { GateCosts } from "../src/components/GateCosts.tsx"

const i18n = createServerI18n({ en: { client, bot } })
const text = (status: PublicAccount["status"], options: Record<string, number>) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}><GateCosts status={status} options={options} /></I18nextProvider>,
).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ")

const status = {
    castles: [{ kingdom: 0, id: 1, name: "Ada's Keep", x: 1, y: 1, type: 1 }],
    resources: { food: null, mead: null, cash: null, gold: 12345, aquamarine: null, attackDailyCount: null, reportedAt: null },
    readBack: { castles: [{ kingdom: 0, id: 1, readAt: 0, stock: {}, openGate: { count: 2, sixHours: 2090, twelveHours: 3260 } }] },
} as unknown as PublicAccount["status"]

test("the status card reads the rubies, the cap, and each castle's open-gate count and prices", () => {
    const card = text(status, { stationGateFallback: 1, stationGateMaxRubies: 2000 })
    expect(card).toContain("Your rubies 12,345")
    expect(card).toContain("Most one opening may cost 2,000")
    expect(card).toContain("Ada's Keep Opened this week: 2 Next opening: 2,090 rubies for 6 hours, 3,260 for 12 hours")
    expect(card).toContain("Above your limit, so the gates stay shut")
    expect(card).toContain("the gates open for 6 hours")
})

test("before the bot has run it says the rubies aren't known and lists no castles", () => {
    const card = text(null, { stationGateFallback: 0, stationGateMaxRubies: 700 })
    expect(card).toContain("Your rubies not known yet")
    expect(card).toContain("Your castles show here once the bot has run.")
    expect(card).toContain("The gates stay shut.")
})
