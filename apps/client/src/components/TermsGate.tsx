import { useMutation } from "@tanstack/react-query"
import { Alert, Button, Typography } from "antd"
import { Trans, useTranslation } from "react-i18next"
import { Link } from "react-router"
import { LEGAL_VERSION } from "@gge/contracts"
import { messageOf, ParchmentCard } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { TermsStatement } from "./Legal.tsx"

const changedSince = (error: unknown) => (error as { data?: { code?: string } } | null)?.data?.code === "TERMS_VERSION_OLD"

/** Asks a player who hasn't accepted the current terms to do so. Their bots don't wait for it. */
export function TermsGate() {
    const { t } = useTranslation("client")
    const accept = useMutation(orpc.account.acceptTerms.mutationOptions({
        onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.auth.me.queryKey() }),
        onError: error => { if (changedSince(error)) location.reload() },
    }))
    return (
        <ParchmentCard title={t("termsGate.title")} style={{ maxWidth: 560 }}>
            {accept.error && <Alert type="error" showIcon title={messageOf(accept.error)} style={{ marginBottom: 16 }} role="alert" />}
            <Typography.Paragraph>{t("termsGate.body")}</Typography.Paragraph>
            <Typography.Paragraph strong><TermsStatement /></Typography.Paragraph>
            <Typography.Paragraph type="secondary">{t("terms.english")}</Typography.Paragraph>
            <Button type="primary" size="large" loading={accept.isPending} onClick={() => accept.mutate({ version: LEGAL_VERSION })} className="gge-press">{t("termsGate.accept")}</Button>
            <Typography.Paragraph type="secondary" style={{ margin: "16px 0 0" }}>
                <Trans t={t} i18nKey="termsGate.disagree" components={{ settings: <Link to="/settings" /> }} />
            </Typography.Paragraph>
        </ParchmentCard>
    )
}
