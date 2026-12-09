import { Grid, Modal } from "antd"
import { useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useParams } from "react-router"
import { MODULES, type ModuleDef } from "@gge/contracts"
import { useCurrentAccount } from "../current-account.tsx"
import { moduleHref, placeOfModule } from "../nav.ts"
import { ModuleView } from "../pages/Module.tsx"
import { useGuardedNavigate } from "./Shell.tsx"
import "./module-panel.css"

/** The route of a module's settings, `/a/:id/automation/:module`. A module that has a page of its own goes there. */
export function ModulePanelRoute() {
    const { module: id } = useParams()
    const account = useCurrentAccount()
    const module = MODULES.find(candidate => candidate.id === id)
    if (!module) return <Navigate to={`/a/${account.id}/automation`} replace />
    const place = placeOfModule(module)
    if (place) return <Navigate to={moduleHref(account.id, module)} replace />
    return <ModulePanel key={`${account.id}-${module.id}`} module={module} />
}

/**
 * A module's settings in a modal over the Automation page: full screen on a phone. The page's route holds it open, so a link,
 * Back and a reload all work. Closing goes back to the page, asking first when edits are unsaved, and puts the keyboard on the
 * gear that opened it.
 */
export function ModulePanel({ module }: { module: ModuleDef }) {
    const { t } = useTranslation("client")
    const account = useCurrentAccount()
    const go = useGuardedNavigate()
    const phone = !Grid.useBreakpoint().md
    const leaving = useRef(false)
    useEffect(() => () => {
        if (leaving.current) setTimeout(() => document.querySelector<HTMLElement>(`[data-module-gear="${module.id}"]`)?.focus(), 0)
    }, [module.id])
    const close = () => {
        leaving.current = true
        go(`/a/${account.id}/automation`)
    }
    return (
        <Modal open footer={null} closable={false} destroyOnHidden onCancel={close} title={t(`modules.${module.id}.name`)}
            width={phone ? "100vw" : "min(1080px, calc(100vw - 32px))"} centered={!phone} rootClassName="gge-panel-modal" classNames={{ header: "gge-sr-only" }}
            style={phone ? { top: 0, maxWidth: "100vw", margin: 0, paddingBottom: 0 } : undefined}>
            <ModuleView module={module} onClose={close} />
        </Modal>
    )
}
