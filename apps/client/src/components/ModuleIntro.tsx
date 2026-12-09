import { useTranslation } from "react-i18next"
import "../pages/module.css"

export function ModuleIntro({ module }: { module: string }) {
    const { t } = useTranslation("client")
    return <p className="gge-module-intro">{t(`modules.${module}.description`)}</p>
}
