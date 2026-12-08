import { CaretRightFilled, EllipsisOutlined, PauseOutlined, SettingOutlined } from "@ant-design/icons"
import { Button, Checkbox, Dropdown, Popconfirm, Tag, Tooltip, Typography } from "antd"
import dayjs from "dayjs"
import relativeTime from "dayjs/plugin/relativeTime"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { PublicAccount } from "@gge/contracts"
import { palette, SigilStatus } from "@gge/ui"
import type { AccountCardModel } from "../dashboard-model.ts"

dayjs.extend(relativeTime)

export type AccountCardActions = {
    onSelect: (selected: boolean) => void
    onStart: () => void
    onStop: () => void
    onSettings: () => void
    onEdit: () => void
    onTwin: () => void
    onRemove: () => void
}

/** One account in the roster: its state, a few figures, and what the owner can do with it. */
export function AccountCard({ account, model, serverLabel, planHint, selected, removing, actions }: {
    account: PublicAccount
    model: AccountCardModel
    serverLabel: string
    planHint: string | undefined
    selected: boolean
    removing?: boolean
    actions: AccountCardActions
}) {
    const { t, i18n } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const [confirmRemove, setConfirmRemove] = useState(false)
    const { name } = account
    const number = new Intl.NumberFormat(i18n.language)
    const items = [
        { key: "edit", label: t("dashboard.edit", { name }), onClick: actions.onEdit },
        ...(model.canTwin ? [{ key: "twin", label: <Tooltip title={t("dashboard.twinTip")} placement="left">{t("account.addTwinFor", { name })}</Tooltip>, onClick: actions.onTwin }] : []),
        { key: "remove", label: t("dashboard.card.remove", { name }), danger: true, onClick: () => setConfirmRemove(true) },
    ]

    return (
        <article className="gge-account-card" data-attention={model.attention || undefined} data-selected={selected || undefined} aria-label={name}>
            <header className="gge-account-card-head">
                <Checkbox className="gge-account-card-select" checked={selected} aria-label={t("dashboard.card.select", { name })} onChange={e => actions.onSelect(e.target.checked)} />
                <div className="gge-account-card-title">
                    <Typography.Text strong className="gge-account-card-name">{name}</Typography.Text>
                    <span className="gge-account-card-sub">
                        <Typography.Text type="secondary">{serverLabel}</Typography.Text>
                        {account.externalEvent && <Tag className="gge-account-card-event" variant="outlined">{t("dashboard.event")}</Tag>}
                    </span>
                </div>
                <Popconfirm open={confirmRemove} placement="bottomRight" title={t("dashboard.removeConfirm", { count: 1 })} description={t("dashboard.removeBody")}
                    okText={tc("action.remove")} okButtonProps={{ danger: true, loading: removing }}
                    onConfirm={() => { setConfirmRemove(false); actions.onRemove() }} onCancel={() => setConfirmRemove(false)}>
                    <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items }}>
                        <Button type="text" icon={<EllipsisOutlined />} className="gge-account-card-more" aria-label={t("dashboard.card.more", { name })} />
                    </Dropdown>
                </Popconfirm>
            </header>

            <div className="gge-account-card-status">
                {model.overPlan ? (
                    <Tooltip title={planHint}>
                        <Tag tabIndex={0} variant="outlined" style={{ color: palette.amber, borderColor: palette.amber, background: "transparent", fontWeight: 500 }}>{t("dashboard.overPlan")}</Tag>
                    </Tooltip>
                ) : <SigilStatus state={account.status?.actualState} detail={account.status?.lastError} sleepingUntil={account.sleepingUntil} />}
            </div>

            <dl className="gge-account-card-stats">
                <div><dt>{t("dashboard.col.plugins")}</dt><dd>{number.format(model.pluginsOn)}</dd></div>
                <div><dt>{t("dashboard.card.attacksToday")}</dt><dd>{model.attacksToday === null ? "—" : number.format(model.attacksToday)}</dd></div>
                <div>
                    <dt>{t("dashboard.col.lastSeen")}</dt>
                    <dd>{model.lastSeen ? <Tooltip title={dayjs(model.lastSeen).format("D MMM YYYY HH:mm:ss")}>{dayjs(model.lastSeen).fromNow()}</Tooltip> : "—"}</dd>
                </div>
            </dl>

            <footer className="gge-account-card-actions">
                {model.running
                    ? <Button icon={<PauseOutlined />} aria-label={t("dashboard.stopAccount", { name })} onClick={actions.onStop}>{tc("action.stop")}</Button>
                    : (
                        <Tooltip title={model.canStart ? undefined : t("dashboard.overPlanStart", { hint: planHint })}>
                            <Button type="primary" ghost icon={<CaretRightFilled />} disabled={!model.canStart} aria-label={t("dashboard.startAccount", { name })} onClick={actions.onStart}>{tc("action.start")}</Button>
                        </Tooltip>
                    )}
                <Link to={`/automation?account=${account.id}`} className="gge-account-card-link" aria-label={t("dashboard.card.automationFor", { name })}>{t("dashboard.card.automation")}</Link>
                <Tooltip title={t("dashboard.settings", { name })}>
                    <Button icon={<SettingOutlined />} aria-label={t("dashboard.settings", { name })} onClick={actions.onSettings} />
                </Tooltip>
            </footer>
        </article>
    )
}
