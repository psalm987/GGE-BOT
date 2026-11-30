import { Tag, Typography } from "antd"
import { useTranslation } from "react-i18next"
import type { PublicAccount } from "@gge/contracts"
import { gateView, type GateStays } from "../gate-costs.ts"
import type { OptionValues } from "../plugin-values.ts"

const STAYS: Record<GateStays, string> = { unknown: "gates.stays.unknown", overCap: "gates.stays.overCap", short: "gates.stays.short" }

/** What opening each castle's gates costs now, the player's rubies and Auto Station's cap, under the plugin's status. */
export function GateCosts({ status, options }: { status: PublicAccount["status"]; options: OptionValues }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const number = new Intl.NumberFormat(i18n.language)
    const view = gateView(status, options)
    return (
        <section className="gge-gates" aria-labelledby="gge-gates-title">
            <Typography.Title level={5} id="gge-gates-title" className="gge-display" style={{ margin: 0 }}>{t("gates.title")}</Typography.Title>
            <Typography.Text>{view.length ? t(`gates.on.${view.length}`) : t("gates.off")}</Typography.Text>
            <dl className="gge-gates-figures">
                <div><dt>{t("gates.rubies")}</dt><dd>{view.rubies === null ? t("gates.unknown") : number.format(view.rubies)}</dd></div>
                <div><dt>{t("gates.cap")}</dt><dd>{number.format(view.cap)}</dd></div>
            </dl>
            {view.castles.length === 0
                ? <Typography.Text type="secondary">{t("gates.noCastles")}</Typography.Text>
                : (
                    <ul className="gge-gates-castles">
                        {view.castles.map(castle => (
                            <li key={castle.key}>
                                <span className="gge-gates-castle">{castle.name}</span>
                                <span>{t("gates.count", { times: castle.count === null ? t("gates.unknown") : number.format(castle.count) })}</span>
                                {castle.sixHours !== null && castle.twelveHours !== null
                                    && <span>{t("gates.costs", { six: number.format(castle.sixHours), twelve: number.format(castle.twelveHours) })}</span>}
                                {castle.stays && <Tag color={castle.stays === "unknown" ? "default" : "orange"} style={{ marginInlineEnd: 0 }}>{t(STAYS[castle.stays])}</Tag>}
                            </li>
                        ))}
                    </ul>
                )}
            <Typography.Text type="secondary">{t("gates.weekly")} {tb("stationGateBerimond")}</Typography.Text>
        </section>
    )
}
