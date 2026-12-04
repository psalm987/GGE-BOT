import { expect, test } from "vitest"
import { itemBlock, itemLabel, itemOptionFilter, itemOptionLabel, itemSearchText } from "../src/item-names.ts"

const t = (key: string, params: Record<string, string | number>) => `${key.replace("plugins.variant.", "").replace("plugins.item.", "")}${Object.values(params).map(v => ` ${v}`).join("")}`

test("an item without a variant is its name, and its level when it has one", () => {
    expect(itemLabel("Ram", { level: null, variant: null }, t)).toBe("Ram")
    expect(itemLabel("Ram", { level: 0, variant: null }, t)).toBe("Ram")
    expect(itemLabel("Ram", { level: 3, variant: null }, t)).toBe("Ram level 3")
})

test("the variant follows the name and level in brackets", () => {
    expect(itemLabel("Scaling ladder", { level: null, variant: { kind: "jade", tier: 2 } }, t)).toBe("Scaling ladder (jade 2)")
    expect(itemLabel("Hurling rocks", { level: 0, variant: { kind: "battleground" } }, t)).toBe("Hurling rocks (battleground)")
    expect(itemLabel("Warwagon", { level: 3, variant: { kind: "version", step: 2 } }, t)).toBe("Warwagon level 3 (version 2)")
})

test("a bonus is named in plain words, and both attack fields read alike", () => {
    expect(itemLabel("Rage banner", { level: null, variant: { kind: "bonus", bonus: "ragePointBonus", value: 2 } }, t)).toBe("Rage banner (rage 2)")
    expect(itemLabel("Skeleton warrior", { level: null, variant: { kind: "bonus", bonus: "meleeAttack", value: 109 } }, t)).toBe("Skeleton warrior (attack 109)")
    expect(itemLabel("Archer", { level: null, variant: { kind: "bonus", bonus: "rangeAttack", value: 80 } }, t)).toBe("Archer (attack 80)")
})

test("two Warwagons of one level differ by the code on the option", () => {
    const first = itemOptionLabel(itemLabel("Warwagon", { level: 3, variant: null }, t), 403)
    const second = itemOptionLabel(itemLabel("Warwagon", { level: 3, variant: null }, t), 1403)
    expect(first).toBe("Warwagon level 3 #403")
    expect(first).not.toBe(second)
})

test("typing a name, a level, #403 or 403 finds the item", () => {
    const warwagon = { label: itemOptionLabel("Warwagon Level 3", 403) }
    const horn = { label: itemOptionLabel("War horn Level 1", 77) }
    for (const input of ["warwagon", "WARWAGON level 3", "level 3", "#403", "403", "war 3"])
        expect(itemOptionFilter(input, warwagon), input).toBe(true)
    for (const input of ["horn", "#77", "level 2", "#404"])
        expect(itemOptionFilter(input, warwagon), input).toBe(false)
    expect(itemOptionFilter("horn", horn)).toBe(true)
    expect(itemOptionFilter("", horn)).toBe(true)
})

test("an item the column's plugin can't get is greyed out with the reason, and an item it can get is not", () => {
    const ruby = { blocked: { make: "rubies" as const, buy: "notSold" as const } }
    const ladder = { blocked: { make: null, buy: null } }
    expect(itemBlock(ruby, "make")).toBe("rubies")
    expect(itemBlock(ruby, "buy")).toBe("notSold")
    expect(itemBlock(ladder, "make")).toBeUndefined()
    expect(itemBlock(ruby, undefined), "a column that names no source greys nothing").toBeUndefined()
})

test("an item named in another language is found by its English name too", () => {
    const label = itemOptionLabel("Torre della gloria livello 3", 258)
    const tower = { label, search: itemSearchText(label, "Glory tower") }
    for (const input of ["torre gloria", "glory tower", "Glory", "258"])
        expect(itemOptionFilter(input, tower), input).toBe(true)
    expect(itemOptionFilter("ram", tower)).toBe(false)
    expect(itemSearchText("Ram #611", "Ram"), "an English name is not repeated").toBe("Ram #611")
})
