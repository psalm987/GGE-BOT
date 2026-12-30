import { Button, Typography } from "antd"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useNavigate, useSearchParams } from "react-router"
import { ParchmentCard } from "@gge/ui"
import { useMe } from "../auth.tsx"
import { AccountDrawer } from "../components/AccountDrawer.tsx"
import { RequireVerified } from "../components/EmailGate.tsx"
import { UseLicenceForm } from "../components/licences/UseLicence.tsx"
import { clearPendingCode, pendingCode, savePendingCode } from "../licence-model.ts"
import { useBillingConfig } from "../use-billing.ts"
import "./licences.css"

/**
 * A shared /redeem?code= link. The code is kept in this browser first, so it survives signing in, signing up and
 * confirming the email in another tab; then the player picks the game account it is for, adding one if they have none.
 */
export function Redeem() {
    const { t } = useTranslation("client")
    const me = useMe()
    const [params, setParams] = useSearchParams()
    const linked = params.get("code")
    const [code] = useState(() => {
        if (linked)
            savePendingCode(linked)
        return linked ?? pendingCode()
    })
    useEffect(() => {
        if (linked)
            setParams({}, { replace: true })
    }, [linked, setParams])

    if (me.isPending)
        return null
    if (!me.data)
        return <Navigate to="/login" replace state={{ from: "/redeem", notice: t("redeem.signInFirst") }} />
    if (!code)
        return <Navigate to="/plan?focus=redeem" replace />
    return <RequireVerified><Redeeming code={code} /></RequireVerified>
}

function Redeeming({ code }: { code: string }) {
    const { t } = useTranslation("client")
    const navigate = useNavigate()
    const config = useBillingConfig()
    const me = useMe().data
    const [adding, setAdding] = useState(false)
    // The saved code sends the player back here from every page, so leaving forgets it.
    const leave = (to: string) => { clearPendingCode(); void navigate(to) }

    if (config.isPending)
        return null
    const notLive = !config.data?.needsLicences && me?.role !== "admin"
    return (
        <ParchmentCard title={t("redeem.title")} style={{ maxWidth: 640, margin: "0 auto" }}>
            <Typography.Paragraph><code className="gge-code">{code}</code></Typography.Paragraph>
            {notLive ? (
                <>
                    <Typography.Paragraph role="alert">{t("redeem.notLive")}</Typography.Paragraph>
                    <Button size="large" onClick={() => leave("/")}>{t("redeem.toAccounts")}</Button>
                </>
            ) : (
                <UseLicenceForm use={{ code }} onDone={() => leave("/")} onCancel={() => leave("/plan?focus=redeem")} onAddAccount={() => setAdding(true)} />
            )}
            <AccountDrawer open={adding} onClose={() => setAdding(false)} />
        </ParchmentCard>
    )
}
