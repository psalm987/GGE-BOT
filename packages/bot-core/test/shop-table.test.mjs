import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { OVERSEER_SERVICES, StoreCurrency, StoreShopId } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { SHOPS, SERVICES, trusts, tabOf } = require("../shopTable.js")

const eventShops = Object.entries(SHOPS).filter(([, shop]) => shop.event)
const codes = values => values.length ? values.map(value => `\`${value}\``).join(", ") : "none"
const trustedFor = (id, buyer) => Object.keys(SHOPS[id].trust).filter(currency => trusts(tabOf(id, currency), buyer))

test("the docs table of shops is the shop table, row for row", () => {
    const docs = readFileSync(new URL("../../../docs/protocol/kings-market.md", import.meta.url), "utf8")
    const table = docs.split("### Event shop command values")[1]?.split("\n##")[0] ?? ""
    const documented = table.split("\n").filter(line => line.startsWith("| ") && !/^\| (Shop|---)/.test(line))
        .map(line => line.split("|").slice(1, -1).map(text => text.trim()))
    expect(documented).toEqual(eventShops.map(([id, shop]) => [
        shop.label, String(shop.event), String(shop.BT), String(shop.TID), codes(shop.firstTabs ?? []), codes(trustedFor(id, "store")), codes(trustedFor(id, "automation")),
        shop.automation ? `\`${shop.automation.plugin}\` on \`${shop.automation.tab}\`` : "none",
    ]))
})

test("only the tabs a live purchase showed may be bought from: the Armourer's coins, the Khan tablets, the Master Blacksmith's gold for the Store, and the food overseer", () => {
    const trusted = buyer => eventShops.flatMap(([id]) => trustedFor(id, buyer).map(currency => `${id}.${currency}`))
    expect(trusted("store")).toEqual(["armourer.coins", "blacksmith.goldToken", "nomadKhan.khanTablet"])
    expect(trusted("automation")).toEqual(["armourer.coins", "nomadKhan.khanTablet"])
    expect(Object.keys(SERVICES).filter(id => trusts(SERVICES[id], "store"))).toEqual(["food"])
    expect(Object.keys(SERVICES).filter(id => trusts(SERVICES[id], "automation"))).toEqual([])
})

test("a tab the table leaves out is read-only, and a shop with no event has no tabs", () => {
    expect(tabOf("blacksmith", "silverToken")).toEqual({ shop: "blacksmith", currency: "silverToken", event: 116, BT: 0, TID: 116, trust: "readOnly" })
    expect(tabOf("blacksmith", "toString").trust).toBe("readOnly")
    expect(tabOf("kingsMarket", "rubies")).toBeUndefined()
    expect(tabOf("constructor", "rubies")).toBeUndefined()
})

test("the table has the Store's shops and the King's Market services of @gge/contracts, and no others", () => {
    expect(Object.keys(SHOPS).sort()).toEqual([...StoreShopId.options].sort())
    const kingsMarket = OVERSEER_SERVICES.filter(service => service.category != "globalEffect")
    expect(Object.keys(SERVICES).sort(), "an event boost is not sold in the King's Market").toEqual(kingsMarket.map(service => service.id).sort())
})

test("every currency the table names is a currency of @gge/contracts", () => {
    const named = eventShops.flatMap(([, shop]) => [...shop.firstTabs ?? [], ...Object.keys(shop.trust), ...shop.automation ? [shop.automation.tab] : []])
    for (const currency of named)
        expect(StoreCurrency.safeParse(currency).success, currency).toBe(true)
})
