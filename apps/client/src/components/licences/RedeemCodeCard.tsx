import { GiftOutlined } from "@ant-design/icons"
import { Button, Input, type InputRef } from "antd"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { CODE_INVALID, CODE_REVOKED, CODE_USED } from "@gge/contracts"
import { messageOf, ParchmentCard } from "@gge/ui"
import { codeComplete, maskCode } from "../../licence-model.ts"
import type { LicenceUse } from "./UseLicence.tsx"

const KNOWN = new Set([CODE_INVALID, CODE_USED, CODE_REVOKED])

/** Why a code wasn't redeemed, in words the player can act on. */
export function useCodeError() {
    const { t } = useTranslation("client")
    return (error: unknown) => {
        const { code, data } = error as { code?: string; data?: { code?: string } }
        if (data?.code && KNOWN.has(data.code))
            return t(`plan.redeem.error.${data.code}`)
        if (code === "TOO_MANY_REQUESTS")
            return t("plan.redeem.error.tooMany")
        return messageOf(error)
    }
}

/** A licence code from someone else, typed or pasted, and masked as it goes. The next step asks which game account it is for. */
export function RedeemCodeCard({ focus, onUse }: { focus: boolean; onUse: (use: LicenceUse) => void }) {
    const { t } = useTranslation("client")
    const [code, setCode] = useState("")
    const input = useRef<InputRef>(null)
    useEffect(() => { if (focus) input.current?.focus({ cursor: "end" }) }, [focus])

    return (
        <ParchmentCard id="redeem" title={t("plan.redeem.title")} style={{ height: "100%" }}>
            <form className="gge-field" onSubmit={e => { e.preventDefault(); if (codeComplete(code)) onUse({ code }) }}>
                <label className="gge-field-label" htmlFor="redeem-code">{t("plan.redeem.label")}</label>
                <Input id="redeem-code" ref={input} size="large" value={code} autoComplete="off" spellCheck={false} autoCapitalize="characters"
                    className="gge-code-input" placeholder="GGE-XXXX-XXXX-XXXX" maxLength={18} aria-describedby="redeem-hint"
                    onChange={e => setCode(maskCode(e.target.value))} />
                <div id="redeem-hint" className="gge-field-hint">{t("licences.redeemHint")}</div>
                <Button htmlType="submit" icon={<GiftOutlined />} size="large" disabled={!codeComplete(code)} style={{ marginTop: 8 }}>
                    {t("licences.redeemNext")}
                </Button>
            </form>
        </ParchmentCard>
    )
}
