import { Tag } from "antd"
import { useTranslation } from "react-i18next"
import { MODULES, type ModuleGroup } from "@gge/contracts"
import { Icon } from "@gge/ui"
import "./module.css"

function EventWorld({ intro, group }: { intro?: string; group?: ModuleGroup }) {
    const { t } = useTranslation("client")
    return (
        <div className="gge-module">
            {intro && <p className="gge-module-intro">{t(intro)}</p>}
            {group && (
                <ul className="gge-auto-cards">
                    {MODULES.filter(module => module.group === group).map(module => (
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
            )}
        </div>
    )
}

export const BeyondTheHorizon = () => <EventWorld intro="eventWorlds.intro" group="bth" />
export const JadeDesert = () => <EventWorld intro="eventWorlds.jadeDesert.intro" />
export const OuterRealms = () => <EventWorld group="outer-realms" />
