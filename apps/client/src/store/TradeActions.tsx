import { Alert, Button, Spin } from "antd"
import { useTranslation } from "react-i18next"
import type { TradePhase } from "./store-model.ts"

function refusalKey(reason: Extract<TradePhase, { step: "refused" }>["reason"]) {
    switch (reason) {
        case "unknown": case "notSold": return "store.refusal.notSold"
        case "unconfirmed": case "closed": case "priceUnknown": return `store.block.${reason}`
        case "balanceUnknown": return "store.balanceUnknown"
        default: return `store.refusal.${reason}`
    }
}

export function TradeResult({ phase, currencyName }: { phase: TradePhase; currencyName?: string }) {
    const { t } = useTranslation("client")
    switch (phase.step) {
        case "idle": return null
        case "waiting": return <div className="gge-store-wait" role="status"><Spin size="small" /> {t("store.trade.waiting")}</div>
        case "done": return (
            <Alert type="success" showIcon role="status"
                title={phase.balanceAfter === undefined ? t("store.trade.done") : t("store.trade.doneBalance", { balance: phase.balanceAfter, currencyName: currencyName ?? "" })} />
        )
        case "refused": return <Alert type="warning" showIcon role="alert" title={t(refusalKey(phase.reason))} description={<>{t("store.trade.nothingBought")} {phase.code && <code>{phase.code}</code>}</>} />
        case "unknown": return <Alert type="warning" showIcon role="alert" title={t("store.trade.unknown")} />
        case "failed": return <Alert type="error" showIcon role="alert" title={phase.message} description={t("store.trade.failedHint")} />
    }
}

type ActionsProps = { phase: TradePhase; confirmLabel: string; blocked?: string; onConfirm: () => void; onChange: () => void; onClose: () => void }

export function TradeActions({ phase, confirmLabel, blocked, onConfirm, onChange, onClose }: ActionsProps) {
    const { t } = useTranslation("client")
    const settled = phase.step === "done" || phase.step === "unknown"
    return (
        <div className="gge-store-actions">
            {blocked && phase.step === "idle" && <p className="gge-store-reason" role="note">{blocked}</p>}
            <Button size="large" onClick={onClose} disabled={phase.step === "waiting"}>{settled ? t("store.trade.close") : t("store.trade.cancel")}</Button>
            {phase.step === "refused" && <Button size="large" type="primary" onClick={onChange}>{t("store.trade.change")}</Button>}
            {phase.step === "failed" && <Button size="large" type="primary" onClick={onConfirm}>{t("store.retry")}</Button>}
            {(phase.step === "idle" || phase.step === "waiting") && (
                <Button size="large" type="primary" onClick={onConfirm} loading={phase.step === "waiting"} disabled={Boolean(blocked) || phase.step === "waiting"}>{confirmLabel}</Button>
            )}
        </div>
    )
}
