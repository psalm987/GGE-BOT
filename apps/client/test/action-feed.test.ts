import { describe, expect, test } from "vitest"
import type { FeedAction } from "@gge/contracts"
import { readFocusLine, readLogParams } from "../src/log-params.ts"
import { feedLink, feedSentence, type FeedTranslators } from "../src/action-feed.ts"

const at = 1_800_000_000_000
const ACCOUNT = "7c9e6679-7425-40de-944b-e07fc1f90ae7"

const words: FeedTranslators = {
    t: (key, params) => params ? `${key}${JSON.stringify(params)}` : key,
    tb: key => `bot:${key}`,
    has: key => key !== "problems.reason.SOMETHING_NEW",
    kingdomName: kingdom => `kingdom ${kingdom}`,
}

const attack: FeedAction = { kind: "attackSent", tag: "sharedBarronAttackLogic", at, dryRun: false, kingdom: 1, x: 610, y: 600, troops: 320, tools: 20, log: { id: 42, tag: "sharedBarronAttackLogic" } }
const refused = (count: number, error = "LORD_IS_USED"): FeedAction => ({ kind: "refused", tag: "attackKhan", at, command: "cra", error, count, log: null })

describe("an entry's sentence", () => {
    test.each<[string, FeedAction, string]>([
        ["an attack names its target, kingdom and army", attack,
            'liveMap.feed.attackSent{"x":610,"y":600,"kingdom":"kingdom 1","troops":320,"tools":20}'],
        ["a station names the castle and where the troops went", { kind: "stationed", tag: "autoStation", at, dryRun: false, castle: "Keep", destination: "Ally (12:34)", log: null },
            'liveMap.feed.stationed{"castle":"Keep","destination":"Ally (12:34)"}'],
        ["a recall names the castle", { kind: "recalled", tag: "autoStation", at, dryRun: false, castle: "Keep", log: null },
            'liveMap.feed.recalled{"castle":"Keep"}'],
        ["gates name the castle and the rubies", { kind: "gatesBought", tag: "autoStation", at, dryRun: false, castle: "Keep", rubies: 450, log: null },
            'liveMap.feed.gatesBought{"castle":"Keep","rubies":450}'],
        ["an event shop purchase names the shop by its plugin", { kind: "bought", tag: "eventShops", at, dryRun: false, shop: "eventShop", plugin: "eventShopSamurai", item: null, amount: 2, cost: 200, log: null },
            'liveMap.feed.bought.eventShop{"amount":2,"cost":200,"shop":"bot:eventShopSamurai","item":""}'],
        ["an overseer names the service", { kind: "bought", tag: "overseers", at, dryRun: false, shop: "overseer", plugin: null, item: "overseerNameFood", amount: 1, cost: 600, log: null },
            'liveMap.feed.bought.overseer{"amount":1,"cost":600,"shop":"","item":"bot:overseerNameFood"}'],
        ["the armourer says how many tools for how many coins", { kind: "bought", tag: "armourer", at, dryRun: false, shop: "armourer", plugin: null, item: null, amount: 1000, cost: 220_000, log: null },
            'liveMap.feed.bought.armourer{"amount":1000,"cost":220000,"shop":"","item":""}'],
        ["a dry run says what the bot would have done", { kind: "recalled", tag: "autoStation", at, dryRun: true, castle: "Keep", log: null },
            'liveMap.feed.recalledDry{"castle":"Keep"}'],
        ["a refusal says in the Problems list's words what was asked and why the game refused it", refused(1),
            'overview.problems.refused{"action":"problems.action.cra","reason":"problems.reason.LORD_IS_USED{\\"error\\":\\"LORD_IS_USED\\"}"}'],
        ["a refusal with no words of its own takes the general ones", refused(1, "SOMETHING_NEW"),
            'overview.problems.refused{"action":"problems.action.cra","reason":"problems.reason.other{\\"error\\":\\"SOMETHING_NEW\\"}"}'],
    ])("%s", (_, action, sentence) => {
        expect(feedSentence(action, words)).toBe(sentence)
    })

    test("a refusal that came several times in a row says how many", () => {
        expect(feedSentence(refused(3), words)).toBe(`liveMap.feed.repeated${JSON.stringify({ text: feedSentence(refused(1), words), count: 3 })}`)
    })
})

describe("an entry's link", () => {
    test("opens its account's Logs on its line, among the lines with that tag", () => {
        const url = new URL(feedLink(ACCOUNT, attack), "http://app.test")
        expect(url.pathname).toBe(`/a/${ACCOUNT}/logs`)
        expect(readLogParams(url.searchParams)).toMatchObject({ plugins: ["sharedBarronAttackLogic"] })
        expect(readFocusLine(url.searchParams)).toBe(42)
    })

    test("without a line, opens the account's lines from the script that did it", () => {
        const url = new URL(feedLink(ACCOUNT, refused(1)), "http://app.test")
        expect(url.pathname).toBe(`/a/${ACCOUNT}/logs`)
        expect(readLogParams(url.searchParams)).toMatchObject({ plugins: ["attackKhan"] })
        expect(readFocusLine(url.searchParams)).toBeUndefined()
    })
})

describe("the Logs page's line", () => {
    test.each([["12", 12], ["", undefined], ["abc", undefined], ["-3", undefined], ["1.5", undefined]])("reads %j as %s", (line, id) => {
        expect(readFocusLine(new URLSearchParams({ line }))).toBe(id)
    })
})
