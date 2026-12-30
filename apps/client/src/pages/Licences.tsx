import { useQuery } from "@tanstack/react-query"
import { Alert, Col, Row } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useSearchParams } from "react-router"
import { orpc } from "../api.ts"
import { useMe } from "../auth.tsx"
import { BillingHistory } from "../components/licences/BillingHistory.tsx"
import { BuyCard } from "../components/licences/BuyCard.tsx"
import { LicencesCard } from "../components/licences/LicencesCard.tsx"
import { PointsCard } from "../components/licences/PointsCard.tsx"
import { RedeemCodeCard } from "../components/licences/RedeemCodeCard.tsx"
import { UseLicenceDialog, type LicenceUse } from "../components/licences/UseLicence.tsx"
import { useBillingConfig } from "../use-billing.ts"
import "./licences.css"

/**
 * The player's licences: the ones they have, more to buy, a code to enter and points to spend, with history below.
 * On a phone the cards stack in this order: licences, buying, code, points.
 */
export function Licences() {
    const { t } = useTranslation("client")
    const admin = useMe().data?.role === "admin"
    const config = useBillingConfig()
    const focus = useSearchParams()[0].get("focus")
    const [use, setUse] = useState<LicenceUse | null>(null)
    const open = admin || !!config.data?.needsLicences
    const licences = useQuery({ ...orpc.billing.licences.queryOptions(), enabled: open })
    const accounts = useQuery(orpc.accounts.list.queryOptions())
    const points = useQuery({ ...orpc.billing.points.queryOptions({ input: { limit: 50 } }), enabled: open })
    const purchases = useQuery({ ...orpc.billing.myPurchases.queryOptions(), enabled: open })

    if (config.data && !open)
        return <Navigate to="/" replace />

    return (
        <>
            {admin && config.data && !config.data.billingLive && (
                <Alert type="info" showIcon title={t("plan.adminPreview")} style={{ marginBottom: 16 }} />
            )}
            <Row gutter={[16, 16]} className="gge-licences">
                <Col xs={24} lg={16}><LicencesCard licences={licences.data} accounts={accounts.data ?? []} admin={!config.data?.needsLicences} onUse={setUse} /></Col>
                <Col xs={24} lg={8}><BuyCard config={config.data} /></Col>
                <Col xs={24} lg={12}><RedeemCodeCard focus={focus === "redeem"} onUse={setUse} /></Col>
                <Col xs={24} lg={12}><PointsCard points={points.data} focus={focus === "points"} /></Col>
                <Col span={24}>
                    <BillingHistory purchases={purchases.data ?? []} points={points.data?.history ?? []} loading={purchases.isPending || points.isPending} />
                </Col>
            </Row>
            <UseLicenceDialog use={use} onClose={() => setUse(null)} />
        </>
    )
}
