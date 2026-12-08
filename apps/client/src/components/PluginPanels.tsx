import { CheckCircleFilled, ClockCircleOutlined, MinusCircleOutlined, PauseCircleOutlined, WarningFilled } from "@ant-design/icons"
import { Switch, Tag } from "antd"
import { type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { PluginRunState, PluginState } from "@gge/contracts"
import { palette } from "@gge/ui"

/** What the status pill shows: a plugin's own report, or why it can't be running. */
export type PillState = PluginRunState | "off" | "botStopped"
export type PluginPill = { state: PillState; reason: string | null }

const PILLS: Record<PillState, { color: string; icon: ReactNode }> = {
    running: { color: palette.emerald, icon: <CheckCircleFilled /> },
    waiting: { color: palette.amber, icon: <ClockCircleOutlined /> },
    stopped: { color: palette.muted, icon: <MinusCircleOutlined /> },
    error: { color: palette.crimson, icon: <WarningFilled /> },
    off: { color: palette.muted, icon: <PauseCircleOutlined /> },
    botStopped: { color: palette.muted, icon: <MinusCircleOutlined /> },
}

/** The state the pill shows for a plugin, or null while it runs and hasn't said anything yet. */
export function pillStateOf(enabled: boolean, botRunning: boolean, report: PluginState | undefined): PillState | null {
    if (!enabled) return "off"
    if (!botRunning) return "botStopped"
    return report?.state ?? null
}

/** The pill for a plugin, or null while it runs and hasn't said anything yet. */
export function usePluginPill(enabled: boolean, botRunning: boolean, report: PluginState | undefined): PluginPill | null {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const state = pillStateOf(enabled, botRunning, report)
    if (state === "off") return { state, reason: t("plugins.reason.off") }
    if (state === "botStopped") return { state, reason: t("plugins.reason.botStopped") }
    if (!report || !state) return null
    // A status names a kingdom by its id, which reads as the kingdom's name in the reader's language.
    const { kingdom } = report.params
    const params = kingdom === undefined ? report.params
        : { ...report.params, kingdom: t(`plugins.kingdom.${kingdom}`, { defaultValue: t("plugins.kingdom.other", { id: kingdom }) }) }
    return { state, reason: report.reasonKey ? tb(report.reasonKey, { ...params, defaultValue: report.reasonKey }) : null }
}

export function PluginStatusPill({ state }: { state: PillState }) {
    const { t } = useTranslation("client")
    const pill = PILLS[state]
    return (
        <Tag icon={pill.icon} variant="outlined"
            style={{ color: pill.color, borderColor: pill.color, background: "transparent", fontWeight: 500, marginInlineEnd: 0 }}>
            {t(`plugins.state.${state}`)}
        </Tag>
    )
}

export function BreaksPeaceTag() {
    const { t } = useTranslation("client")
    return (
        <Tag icon={<WarningFilled style={{ color: palette.crimson }} />} variant="outlined"
            style={{ color: palette.crimson, borderColor: palette.crimson, background: "transparent", fontWeight: 500, marginInlineEnd: 0 }}>
            {t("plugins.breaksPeace")}
        </Tag>
    )
}

/** An enable switch that can't be turned on while the account is at its attack plugin limit; it can always be turned off. */
export function AttackAwareSwitch({ label, blockTurningOn, checked, onChange, disabled }: {
    label: string; blockTurningOn: boolean; checked?: boolean; onChange?: (v: boolean) => void; disabled?: boolean
}) {
    const { t } = useTranslation("client")
    return <Switch size="small" aria-label={t("plugins.enable", { label })} checked={checked} onChange={onChange}
        disabled={disabled || (blockTurningOn && !checked)} title={blockTurningOn && !checked ? t("plugins.attackLimitReached") : undefined} />
}
