import { Alert, Select } from "antd"
import { useTranslation } from "react-i18next"
import { ParchmentCard } from "@gge/ui"

const PANELS = ["inCastle", "travelling", "wounded"] as const
const GROUPS = ["troops", "tools"] as const

/**
 * The per-castle In castle, Travelling and Wounded panels the live view will have, switched off and empty: with no castle
 * behind them there is nothing to count, and a made-up number could pass for the bot's own reading.
 */
export function LiveViewSoon() {
    const { t } = useTranslation("client")
    return (
        <ParchmentCard title={t("module.soon.tag")}>
            <div className="gge-live-soon">
                <Alert type="warning" showIcon title={t("liveView.soon.intro")} />
                <fieldset disabled className="gge-live-soon-panels">
                    <legend className="gge-live-units-head">{t("liveView.soon.castle")}</legend>
                    <Select disabled aria-label={t("liveView.soon.castle")} placeholder={t("liveView.soon.chooseCastle")} options={[]} style={{ maxWidth: 360 }} />
                    <div className="gge-live-soon-grid">
                        {PANELS.map(panel => (
                            <section key={panel} className="gge-live-soon-panel">
                                <h3 className="gge-display gge-live-kingdom-name">{t(`liveView.soon.${panel}`)}</h3>
                                {GROUPS.map(group => (
                                    <div key={group}>
                                        <h4 className="gge-live-units-head">{t(`liveView.soon.${group}`)}</h4>
                                        <p className="gge-live-soon-empty">{t("liveView.soon.empty")}</p>
                                    </div>
                                ))}
                            </section>
                        ))}
                    </div>
                </fieldset>
            </div>
        </ParchmentCard>
    )
}
