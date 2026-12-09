import { Tag } from "antd"
import { useTranslation } from "react-i18next"
import { MODULES } from "@gge/contracts"
import { Icon } from "@gge/ui"
import "../components/automation.css"
import "./module.css"

export function BeyondTheHorizon() {
    const { t } = useTranslation("client")
    return (
        <div className="gge-module">
            <p className="gge-module-intro">{t("eventWorlds.intro")}</p>
            <ul className="gge-auto-cards">
                {MODULES.filter(module => module.group === "bth").map(module => (
                    <li key={module.id}>
                        <article className="gge-auto-card" data-state="off" aria-label={t(`modules.${module.id}.name`)}>
                            <header className="gge-auto-card-head">
                                <Icon icon={module.icon} size={32} />
                                <h3 className="gge-auto-card-name gge-display">{t(`modules.${module.id}.name`)}</h3>
                                <Tag style={{ marginInlineEnd: 0 }}>{t("module.soon.tag")}</Tag>
                            </header>
                            <p className="gge-auto-card-text">{t(`modules.${module.id}.description`)}</p>
                        </article>
                    </li>
                ))}
            </ul>
        </div>
    )
}
