import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { OVERSEER_SERVICES, STORE_CURRENCIES, StoreShopId } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { SHOPS, SERVICES, trusts } = require("../shopTable.js")

const rows = Object.entries(SHOPS).flatMap(([shop, { label, tabs }]) => tabs.map(tab => ({ shop, label, tab })))
const cell = value => value === undefined ? "not known" : String(value)
const code = value => value === undefined ? "not known" : `\`${value}\``
const status = (row, buyer) => trusts(row, buyer) ? "confirmed" : "unconfirmed"

test("the docs table of shop tabs is the shop table, row for row", () => {
    const docs = readFileSync(new URL("../../../docs/protocol/kings-market.md", import.meta.url), "utf8")
    const table = docs.split("### Event shop command values")[1]?.split("\n##")[0] ?? ""
    const documented = table.split("\n").filter(line => line.startsWith("| ") && !/^\| (Shop|---)/.test(line))
        .map(line => line.split("|").slice(1, -1).map(text => text.trim()))
    expect(documented).toEqual(rows.map(({ label, tab }) => [
        label, tab.id, tab.alwaysOpen ? "always open" : cell(tab.event), cell(tab.BT), cell(tab.TID), code(tab.priceField), code(tab.currency),
        status(tab, "store"), status(tab, "automation"),
    ]))
})

test("only the rows a live purchase showed may be bought from: the Armourer for coins, the gold tab for the Store, and the food overseer", () => {
    const trusted = buyer => rows.filter(({ tab }) => trusts(tab, buyer)).map(({ shop, tab }) => `${shop}.${tab.id}`)
    expect(trusted("store")).toEqual(["armourer.coins", "blacksmith.gold"])
    expect(trusted("automation")).toEqual(["armourer.coins"])
    expect(Object.keys(SERVICES).filter(id => trusts(SERVICES[id], "store"))).toEqual(["food"])
    expect(Object.keys(SERVICES).filter(id => trusts(SERVICES[id], "automation"))).toEqual([])
})

test("a row that may be bought from has everything a purchase reads and sends", () => {
    for (const { shop, tab } of rows.filter(({ tab }) => trusts(tab, "store"))) {
        expect([tab.BT, tab.TID, tab.priceField, tab.currency, tab.catalog].every(value => value !== undefined), `${shop}.${tab.id}`).toBe(true)
        expect(tab.alwaysOpen || Number.isInteger(tab.event), `${shop}.${tab.id}`).toBe(true)
    }
})

test("the table has the Store's shops and the King's Market services of @gge/contracts, and no others", () => {
    expect(Object.keys(SHOPS).sort()).toEqual([...StoreShopId.options].sort())
    const kingsMarket = OVERSEER_SERVICES.filter(service => service.category != "globalEffect")
    expect(Object.keys(SERVICES).sort(), "an event boost is not sold in the King's Market").toEqual(kingsMarket.map(service => service.id).sort())
})

test("the currencies the app shows balances for are the ones the table's tabs are paid in", () => {
    const paidIn = new Set(rows.map(({ tab }) => tab.currency).filter(Boolean))
    expect([...paidIn].sort()).toEqual([...STORE_CURRENCIES].sort())
})
