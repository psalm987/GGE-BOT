import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { expect, test } from "vitest"
import type { RiftStatus } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { RiftCard } from "../src/components/RiftCard.tsx"

const i18n = createServerI18n({ en: { client, bot } })
const html = (status: RiftStatus | null) => renderToStaticMarkup(<I18nextProvider i18n={i18n}><RiftCard status={status} /></I18nextProvider>)
const text = (status: RiftStatus | null) => html(status).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ")

const status: RiftStatus = {
    bossId: 3, active: true, level: 2, health: 65, points: 1200, needed: 2000, onlyLevelRewards: true,
    levels: [
        { level: 1, minPoints: 500, riftCoins: 10, troops: 1000, lootBox: false },
        { level: 2, minPoints: 2000, riftCoins: 25, troops: 0, lootBox: true },
        { level: 3, minPoints: 5000, riftCoins: 0, troops: 3000, lootBox: false },
    ],
}

test("with no report yet it says the boss shows once the bot has seen one", () => {
    expect(text(null)).toContain(client["rift.card.unseen"])
    expect(html(null)).not.toContain("<table")
})

test("the card names the boss in the bot's words, the level, the health and the points against the need", () => {
    const card = text(status)
    expect(card).toContain("Legendary Dragon")
    expect(card).toContain("Level 2")
    expect(card).toContain("65%")
    expect(card).toContain("1,200 of 2,000")
    expect(card).toContain(client["rift.card.onlyLevelRewards"])
})

test("the ladder lists every level with its rewards and marks where the player stands", () => {
    const rows = html(status).match(/<tr data-you[^>]*>.*?<\/tr>|<tr>.*?<\/tr>/g)!.slice(1)
    expect(rows).toHaveLength(3)
    expect(rows[0]).not.toContain("ant-tag")
    expect(rows[1]).toContain(client["rift.ladder.current"])
    expect(rows[1]).toContain(client["rift.ladder.yes"])
    expect(rows[2]).toContain(client["rift.ladder.notYet"])
    expect(rows[2]).toContain("3,000")
})

test("when no boss is up the card says the bot waits", () => {
    expect(text({ ...status, active: false, level: null, needed: null, health: 0, points: 0 })).toContain(client["rift.card.waiting"])
})

test("a boss the catalog doesn't name shows by its number", () => {
    expect(text({ ...status, bossId: 77 })).toContain("#77")
})
