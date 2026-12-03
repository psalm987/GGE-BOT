import type { FeedAction } from "@gge/contracts"
import { NO_FILTERS } from "@gge/ui/log-filter"
import { writeLogParams } from "./log-params.ts"

export type FeedTranslators = {
    /** The client catalog. */
    t: (key: string, params?: Record<string, unknown>) => string
    /** The bot catalog, which names plugins and overseers. */
    tb: (key: string) => string
    /** Whether the client catalog has a key. */
    has: (key: string) => boolean
    kingdomName: (kingdom: number) => string
}

/** What one entry of the live map's feed says the bot did, in the viewer's language. A dry run says what it would have done. */
export function feedSentence(action: FeedAction, { t, tb, has, kingdomName }: FeedTranslators): string {
    const said = (key: string, params: Record<string, unknown>) => t(`liveMap.feed.${key}${action.kind !== "refused" && action.dryRun ? "Dry" : ""}`, params)
    switch (action.kind) {
        case "attackSent":
            return said("attackSent", { x: action.x, y: action.y, kingdom: kingdomName(action.kingdom), troops: action.troops, tools: action.tools })
        case "stationed":
            return said("stationed", { castle: action.castle, destination: action.destination })
        case "recalled":
            return said("recalled", { castle: action.castle })
        case "gatesBought":
            return said("gatesBought", { castle: action.castle, rubies: action.rubies })
        case "bought":
            return said(`bought.${action.shop}`, { amount: action.amount, cost: action.cost, shop: action.plugin ? tb(action.plugin) : "", item: action.item ? tb(action.item) : "" })
        case "refused": {
            const or = (key: string, fallback: string) => has(key) ? key : fallback
            const text = t("overview.problems.refused", {
                action: t(or(`problems.action.${action.command}`, "problems.action.other")),
                reason: t(or(`problems.reason.${action.error}`, "problems.reason.other"), { error: action.error }),
            })
            return action.count > 1 ? t("liveMap.feed.repeated", { text, count: action.count }) : text
        }
    }
}

/** The Logs page on the entry's log line, among the account's lines with its tag; without a line, those lines alone. */
export function feedLink(accountId: string, action: FeedAction) {
    const params = writeLogParams({ ...NO_FILTERS, accountIds: [accountId], plugins: [action.log?.tag ?? action.tag] })
    if (action.log)
        params.set("line", String(action.log.id))
    return `/logs?${params}`
}
