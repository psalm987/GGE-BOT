import { Trans, useTranslation } from "react-i18next"
import { legalUrl } from "../links.ts"

const link = (page: Parameters<typeof legalUrl>[0]) => <a href={legalUrl(page)} target="_blank" rel="noopener" />

/** What a player agrees to, at sign-up and when they are asked later. */
export function TermsStatement() {
    const { t } = useTranslation("client")
    return <Trans t={t} i18nKey="terms.agree" components={{ terms: link("terms"), privacy: link("privacy") }} />
}

export function LegalLinks() {
    const { t } = useTranslation("client")
    return (
        <nav aria-label={t("legal.label")} style={{ display: "flex", flexWrap: "wrap", gap: "4px 20px" }}>
            {(["terms", "refunds", "privacy"] as const).map(page => <a key={page} href={legalUrl(page)} target="_blank" rel="noopener">{t(`legal.${page}`)}</a>)}
        </nav>
    )
}
