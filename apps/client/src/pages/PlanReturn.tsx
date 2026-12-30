import { CheckCircleFilled, ClockCircleFilled, CloseCircleFilled } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Button, Skeleton, Typography } from "antd"
import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate, useSearchParams } from "react-router"
import { messageOf, palette, ParchmentCard } from "@gge/ui"
import { orpc } from "../api.ts"
import { UseLicenceDialog, type LicenceUse } from "../components/licences/UseLicence.tsx"
import { accountsWithoutTime, returnState } from "../licence-model.ts"
import { refreshLicences } from "../use-billing.ts"
import "./licences.css"

/** Where Paystack sends the buyer back. It asks the API, which asks Paystack, how the payment went; the browser's word counts for nothing. */
export function PlanReturn() {
    const { t } = useTranslation("client")
    const navigate = useNavigate()
    const reference = useSearchParams()[0].get("reference") ?? ""
    const outcome = useQuery({ ...orpc.billing.confirm.queryOptions({ input: { reference } }), enabled: !!reference, retry: false, staleTime: 0 })
    const state = outcome.data && returnState(outcome.data)
    useEffect(() => { if (state === "delivered") refreshLicences() }, [state])

    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), enabled: state === "delivered" })
    const without = accountsWithoutTime(accounts.data ?? [])
    const [use, setUse] = useState<LicenceUse | null>(null)

    const toPlan = <Button type="primary" size="large" onClick={() => navigate("/plan")}>{t("licences.toPage")}</Button>
    const again = <Button size="large" loading={outcome.isFetching} onClick={() => void outcome.refetch()}>{t("planReturn.checkAgain")}</Button>
    const screen = (icon: ReactNode, title: string, body: ReactNode, actions: ReactNode) => (
        <div className="gge-return" role="status">
            {icon}
            <Typography.Title level={3} className="gge-display" style={{ margin: 0 }}>{title}</Typography.Title>
            <Typography.Paragraph style={{ margin: 0 }}>{body}</Typography.Paragraph>
            <div className="gge-return-actions">{actions}</div>
        </div>
    )

    let content: ReactNode
    if (!reference)
        content = screen(<CloseCircleFilled style={{ color: palette.crimson }} />, t("planReturn.missingTitle"), t("planReturn.missingBody"), toPlan)
    else if (outcome.isPending)
        content = <div className="gge-return" role="status" aria-busy><Typography.Text>{t("planReturn.checking")}</Typography.Text><Skeleton active paragraph={{ rows: 2 }} /></div>
    else if (outcome.error)
        content = screen(<CloseCircleFilled style={{ color: palette.crimson }} />, t("planReturn.errorTitle"), messageOf(outcome.error), <>{again}{toPlan}</>)
    else if (state === "delivered") {
        const { licences, points } = outcome.data.delivered!
        content = screen(
            <CheckCircleFilled style={{ color: palette.emerald }} />,
            t("planReturn.paidTitle"),
            <>
                {t("licences.return.ready", { count: licences })}
                {points > 0 && <> {t("planReturn.paidPoints", { count: points })}</>}
                {without.length > 0 && <> {t("licences.return.pick")}</>}
            </>,
            <>
                {without.map(account => <Button key={account.id} size="large" onClick={() => setUse({ accountId: account.id, start: true })}>{t("licences.useOn", { name: account.name })}</Button>)}
                {toPlan}
            </>,
        )
    } else if (state === "waiting")
        content = screen(<ClockCircleFilled style={{ color: palette.amber }} />, t("planReturn.waitingTitle"), t("planReturn.waitingBody"), <>{again}{toPlan}</>)
    else if (state === "refunded")
        content = screen(<CloseCircleFilled style={{ color: palette.muted }} />, t("planReturn.refundedTitle"), t("licences.return.refunded"), toPlan)
    else
        content = screen(<CloseCircleFilled style={{ color: palette.crimson }} />, t("planReturn.failedTitle"), t("licences.return.failed"), <>{again}{toPlan}</>)

    return (
        <>
            <ParchmentCard style={{ maxWidth: 640, margin: "0 auto" }}>{content}</ParchmentCard>
            <UseLicenceDialog use={use} onClose={() => setUse(null)} />
        </>
    )
}
