import { BookOutlined, CloseOutlined } from "@ant-design/icons"
import { Button, Segmented } from "antd"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ModuleDef } from "@gge/contracts"
import { Icon } from "@gge/ui"
import { docsModuleUrl } from "../links.ts"
import type { FooterState, Invalid, PanelMode } from "../panel-model.ts"
import { useOptionWords } from "./PluginOptionField.tsx"
import "./module-panel.css"

/** The top of a module's settings: its icon, name and one-line description, and the controls that go with them. Every control is optional. */
export function PanelHeader({ module, mode, onMode, enable, onClose }: {
    module: ModuleDef
    /** Left out for a module with nothing advanced, so there is nothing to switch. */
    mode?: PanelMode
    onMode?: (mode: PanelMode) => void
    /** The switch of a module with one plugin. */
    enable?: ReactNode
    onClose?: () => void
}) {
    const { t } = useTranslation("client")
    return (
        <header className="gge-panel-head">
            <Icon icon={module.icon} size={40} />
            <div className="gge-panel-heading">
                <h2 className="gge-panel-name gge-display">{t(`modules.${module.id}.name`)}</h2>
                <p className="gge-panel-text">{t(`modules.${module.id}.description`)}</p>
            </div>
            <div className="gge-panel-tools">
                {enable}
                {mode && onMode && <Segmented<PanelMode> className="gge-panel-mode" value={mode} onChange={onMode} aria-label={t("panel.mode")}
                    options={[{ value: "simple", label: t("panel.simple") }, { value: "advanced", label: t("panel.advanced") }]} />}
                {module.status === "live" && !module.devOnly && (
                    <Button className="gge-panel-guide" icon={<BookOutlined />} href={docsModuleUrl(module.id)} target="_blank" rel="noopener noreferrer">{t("panel.guide")}</Button>
                )}
                {onClose && <Button className="gge-panel-close" icon={<CloseOutlined />} aria-label={t("panel.close")} onClick={onClose} />}
            </div>
        </header>
    )
}

/** What the footer says of the settings: which one blocks a save, how many changes wait, or that none do. */
export function FooterText({ state }: { state: FooterState }) {
    const { t } = useTranslation("client")
    if (state.kind === "invalid") return <InvalidField field={state.field} />
    if (state.kind === "changes") return <>{t("panel.footer.changes", { count: state.count })}</>
    return <>{t("panel.footer.clean")}</>
}

function InvalidField({ field }: { field: Invalid }) {
    const { t } = useTranslation("client")
    const words = useOptionWords(field.plugin)
    return <>{t("panel.footer.invalid", { field: words.label(field.def) })}</>
}

/** The bar at the foot of the panel, always shown: what the settings say, Cancel, and Save changes. */
export function PanelFooter({ state, saving, onCancel, onSave, cancelDisabled }: {
    state: FooterState; saving: boolean; onCancel: () => void; onSave: () => void; cancelDisabled?: boolean
}) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    return (
        <footer className="gge-panel-foot">
            <span className="gge-panel-foot-text" role="status" data-state={state.kind}><FooterText state={state} /></span>
            <div className="gge-panel-foot-actions">
                <Button onClick={onCancel} disabled={saving || cancelDisabled}>{tc("action.cancel")}</Button>
                <Button type="primary" className="gge-press" loading={saving} disabled={state.kind !== "changes"} onClick={onSave}>{t("panel.save")}</Button>
            </div>
        </footer>
    )
}
