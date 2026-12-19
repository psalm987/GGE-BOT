import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { StoreItem, StoreService } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { BuyForm, type BuyTarget } from "../src/store/BuyDialog.tsx"
import { itemArt } from "../src/store/item-art.ts"
import { ItemCard } from "../src/store/ItemCard.tsx"
import { HireForm, ServiceCard, hireBlock } from "../src/store/ServiceCard.tsx"
import { cardState, type TradePhase, type Unbuyable } from "../src/store/store-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })
const html = (node: React.ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>)
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim()

const item = (patch: Partial<StoreItem> = {}): StoreItem => ({ pid: 3021, amount: 100, price: 2_500, maxPerClick: null, ...patch })
const card = (patch: Partial<StoreItem> = {}, balance: number | undefined = 14_391, blocked?: Unbuyable) => {
    const it = item(patch)
    const state = cardState(it, balance, blocked)
    const art = itemArt({ pid: it.pid, name: "Silver pieces", price: it.price, shop: "blacksmith", currency: "goldToken" })
    return html(<ItemCard item={it} name="Silver pieces" art={art} currencyName="Gold pieces" currencyLook={{ icon: "two-coins" }} state={state} onOpen={() => undefined} />)
}

describe("an item card", () => {
    test("shows the amount, the name and the price, and is one button the player can name", () => {
        const markup = card()
        expect(markup).toMatch(/^<button type="button"/)
        expect(text(markup)).toBe("100× Silver pieces 2,500 Gold pieces")
        expect(markup).not.toContain("<img src=\"http")
    })
    test("an affordable card says nothing more, and one with limited stock says how many are left", () => {
        expect(card()).toContain('data-state="ready"')
        expect(text(card({ stock: 5, left: 1 }))).toContain("Only 1 left")
    })
    test("a card that costs more than the balance says how much is missing and stays a button", () => {
        const markup = card({}, 1_000)
        expect(markup).toContain('data-state="tooExpensive"')
        expect(text(markup)).toContain("Needs 1,500 more")
        expect(markup).toMatch(/^<button/)
        expect(markup).not.toContain("disabled")
    })
    test("a sold-out card says so, even when the player could pay", () => {
        const markup = card({ stock: 3, left: 0 })
        expect(markup).toContain('data-state="soldOut"')
        expect(text(markup)).toContain("Sold out")
    })
    test.each([
        ["unconfirmed", "Not available to buy from the app yet"],
        ["closed", "Not running now"],
        ["priceUnknown", "Price not known yet"],
    ] as const)("a tab that can't be bought from for %s says %s on every card, which stays readable", (reason, words) => {
        const markup = card({}, 14_391, reason)
        expect(markup).toContain('data-state="blocked"')
        expect(text(markup)).toContain(words)
        expect(text(markup)).toContain("Silver pieces")
    })
})

test("a stopped bot is said once by the page's banner, so its cards stay readable and say nothing more", () => {
    const markup = card({}, 14_391, "stopped")
    expect(markup).toContain('data-state="blocked"')
    expect(text(markup)).toBe("100× Silver pieces 2,500 Gold pieces")
})

const target = (patch: Partial<BuyTarget> = {}): BuyTarget => {
    const it = patch.item ?? item({ price: 2_500, maxPerClick: 100 })
    return {
        shop: "blacksmith", tab: "goldToken", item: it, name: "Silver pieces", currencyName: "Gold pieces", currencyLook: { icon: "two-coins" }, balance: 14_391, blocked: undefined,
        art: itemArt({ pid: it.pid, name: "Silver pieces", price: it.price, shop: "blacksmith", currency: "goldToken" }), ...patch,
    }
}
const form = (phase: TradePhase, patch: Partial<BuyTarget> = {}, quantity = 1) => html(
    <BuyForm target={target(patch)} quantity={quantity} phase={phase} onQuantity={() => undefined} onConfirm={() => undefined} onChange={() => undefined} onClose={() => undefined} />,
)
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(match => ({ label: text(match[1]!), disabled: /disabled/.test(match[0].slice(0, match[0].indexOf(">"))) }))

describe("the Buy dialog", () => {
    test("idle: a quantity stepper, the cost against the balance, Cancel and a Buy that can be pressed", () => {
        const markup = form({ step: "idle" }, {}, 3)
        expect(text(markup)).toContain("Cost 7,500 / 14,391")
        expect(markup).toContain('aria-label="Quantity"')
        expect(markup).toContain('aria-valuenow="3"')
        const [cancel, buy] = buttons(markup).slice(-2)
        expect(cancel).toEqual({ label: "Cancel", disabled: false })
        expect(buy).toEqual({ label: "Buy", disabled: false })
    })
    test("the slider reaches the most the balance pays for, the per-click limit and the stock allow", () => {
        expect(form({ step: "idle" }, {})).toContain('aria-valuemax="5"')
        expect(form({ step: "idle" }, { balance: 1_000_000 })).toContain('aria-valuemax="100"')
        expect(form({ step: "idle" }, { balance: 1_000_000, item: item({ price: 10, maxPerClick: 100, stock: 8, left: 4 }) })).toContain('aria-valuemax="4"')
    })
    test("waiting: a spinner with words, and nothing can be pressed", () => {
        const markup = form({ step: "waiting" })
        expect(text(markup)).toContain("Waiting for the game")
        expect(markup).toContain("ant-spin")
        expect(buttons(markup).slice(-2).every(button => button.disabled)).toBe(true)
        expect(markup).toContain('aria-valuenow="1"')
    })
    test("bought: the new balance, and only Close is left to press", () => {
        const markup = form({ step: "done", balanceAfter: 11_891 })
        expect(text(markup)).toContain("Bought. New balance: 11,891 Gold pieces")
        expect(buttons(markup).slice(-1)).toEqual([{ label: "Close", disabled: false }])
        expect(text(markup)).not.toContain("Buy")
    })
    test.each([
        ["priceMoved", "The price changed. Refreshing the shop shows the new price."],
        ["stockShort", "There isn't enough stock left for that many packs."],
        ["balanceShort", "Not enough to pay for it."],
        ["closed", "Not running now"],
        ["balanceUnknown", "Balance not known yet"],
        ["unknown", "The shop doesn't sell this now."],
    ] as const)("refused for %s: the game's reason in plain words, that nothing was bought, and a way to change the order", (reason, words) => {
        const markup = form({ step: "refused", reason })
        expect(text(markup)).toContain(words)
        expect(text(markup)).toContain("Nothing was bought.")
        expect(buttons(markup).slice(-1)[0]!.label).toBe("Change the order")
    })
    test("a refusal that carries the game's error code shows it", () => {
        expect(text(form({ step: "refused", reason: "refused", code: "ERR_NO_STOCK" }))).toContain("The game refused the purchase. Nothing was bought. ERR_NO_STOCK")
    })
    test("unknown: says to check the balance, and offers no way to buy again", () => {
        const markup = form({ step: "unknown" })
        expect(text(markup)).toContain("Outcome unknown. Check the balance before trying again.")
        expect(buttons(markup).slice(-1)).toEqual([{ label: "Close", disabled: false }])
        expect(markup).not.toContain("Change the order")
        expect(buttons(markup).map(button => button.label)).not.toContain("Buy")
        expect(buttons(markup).map(button => button.label)).not.toContain("Retry")
    })
    test("a request that failed to send offers Retry, which sends the same request again", () => {
        const markup = form({ step: "failed", message: "Network down" })
        expect(text(markup)).toContain("Network down")
        expect(text(markup)).toContain("same request")
        expect(buttons(markup).slice(-1)[0]!.label).toBe("Retry")
    })
    test.each([
        ["a stopped bot", { blocked: "stopped" as const }, "Bot is stopped"],
        ["a tab that isn't confirmed", { blocked: "unconfirmed" as const }, "Not available to buy from the app yet"],
        ["a balance that can't pay for one pack", { balance: 100 }, "Not enough to pay for even one pack."],
        ["a sold-out package", { item: item({ stock: 2, left: 0 }) }, "Sold out"],
    ])("Buy is off for %s, and the reason is beside it", (_, patch, reason) => {
        const markup = form({ step: "idle" }, patch)
        expect(text(markup)).toContain(reason)
        expect(buttons(markup).slice(-1)[0]).toEqual({ label: "Buy", disabled: true })
    })
})

const service = (patch: Partial<StoreService> = {}): StoreService => ({ service: "food", price: 625, durationDays: 7, canBuy: true, ...patch })

describe("a King's Market service", () => {
    const card = (s: StoreService, balance: number | undefined = 14_391, blocked?: Unbuyable) =>
        html(<ServiceCard service={s} balance={balance} blocked={blocked} onOpen={() => undefined} />)
    test("shows its name, effect, duration, ruby price and Hire", () => {
        const words = text(card(service()))
        expect(words).toContain("Food overseer")
        expect(words).toContain("Raises what the castles produce")
        expect(words).toContain("7 days")
        expect(words).toContain("625 Rubies")
        expect(words).toContain("Hire")
    })
    test("a running service shows its time left and offers Extend", () => {
        const words = text(card(service({ runningSeconds: 2 * 86_400 + 3600 })))
        expect(words).toContain("2d 1h left")
        expect(words).toContain("Extend")
    })
    test("the food overseer, whose price the game doesn't give yet, says so and can't be hired", () => {
        const s = service({ price: undefined, canBuy: false, reason: "priceUnknown" })
        expect(text(card(s, 14_391, "priceUnknown"))).toContain("Price not known yet")
        expect(hireBlock(s, 14_391, "priceUnknown")).toBe("priceUnknown")
    })
    test("too few rubies is its own reason", () => {
        expect(hireBlock(service(), 100, undefined)).toBe("short")
        expect(text(card(service(), 100))).toContain("Not enough rubies")
        expect(hireBlock(service(), 14_391, undefined)).toBeUndefined()
    })
})

describe("the Hire confirm", () => {
    const confirm = (phase: TradePhase, patch: Partial<Parameters<typeof HireForm>[0]> = {}) => html(
        <HireForm service={service()} name="Food overseer" balance={14_391} block={undefined} phase={phase} onConfirm={() => undefined} onChange={() => undefined} onClose={() => undefined} {...patch} />,
    )
    test("says what it spends in rubies and asks for a confirm", () => {
        const markup = confirm({ step: "idle" })
        expect(text(markup)).toContain("Spends 625 rubies / 14,391")
        expect(buttons(markup).slice(-2)).toEqual([{ label: "Cancel", disabled: false }, { label: "Hire", disabled: false }])
    })
    test("while a reason holds, Hire is off and the reason is shown", () => {
        const markup = confirm({ step: "idle" }, { block: "stopped" })
        expect(text(markup)).toContain("Bot is stopped")
        expect(buttons(markup).slice(-1)[0]).toEqual({ label: "Hire", disabled: true })
    })
    test("an unknown outcome tells the player to check the balance and leaves only Close", () => {
        const markup = confirm({ step: "unknown" })
        expect(text(markup)).toContain("Check the balance before trying again")
        expect(buttons(markup).slice(-1)).toEqual([{ label: "Close", disabled: false }])
    })
})

describe("the game's pictures", () => {
    const pictured = (look: Partial<BuyTarget> = {}) => {
        const it = item()
        const art = { ...itemArt({ pid: it.pid, name: "Silver pieces", price: it.price, shop: "blacksmith", currency: "goldToken" }), picture: "/store-art/Collectable_Currency_SilverToken.webp" }
        return { it, art, currencyLook: { icon: "two-coins" as const, picture: "/store-art/Collectable_Currency_GoldToken.webp" }, ...look }
    }
    test("a card shows the package's picture and its price's currency from the app's own folder, without the glyph's frame", () => {
        const { it, art, currencyLook } = pictured()
        const markup = html(<ItemCard item={it} name="Silver pieces" art={art} currencyName="Gold pieces" currencyLook={currencyLook} state={cardState(it, 14_391, undefined)} onOpen={() => undefined} />)
        expect(markup).toContain('src="/store-art/Collectable_Currency_SilverToken.webp"')
        expect(markup).toContain('src="/store-art/Collectable_Currency_GoldToken.webp"')
        expect(markup).not.toMatch(/gge-store-art-(common|rare|epic|legendary)/)
        expect(text(markup)).toBe("100× Silver pieces 2,500 Gold pieces")
    })
    test("the Buy dialog shows the same pictures", () => {
        const { art, currencyLook } = pictured()
        const markup = form({ step: "idle" }, { art, currencyLook })
        expect(markup).toContain('src="/store-art/Collectable_Currency_SilverToken.webp"')
        expect(markup).toContain('src="/store-art/Collectable_Currency_GoldToken.webp"')
    })
})
