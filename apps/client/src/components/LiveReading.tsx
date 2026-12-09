import { CaretRightFilled } from "@ant-design/icons"
import { Button } from "antd"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { PublicAccount, ReadBack } from "@gge/contracts"
import { CrestEmpty } from "@gge/ui"
import { useSetDesiredState } from "../account-state.ts"
import { useCurrentAccount } from "../current-account.tsx"
import { ModuleIntro } from "./ModuleIntro.tsx"
import "../pages/module.css"

export function LiveReading({ module, children }: { module?: string; children: (readBack: ReadBack, account: PublicAccount) => ReactNode }) {
    const { t } = useTranslation("client")
    const account = useCurrentAccount()
    const start = useSetDesiredState()
    const readBack = account.status?.readBack ?? null
    const wanted = account.desiredState === "running"
    return (
        <div className="gge-module">
            {module && <ModuleIntro module={module} />}
            {readBack ? children(readBack, account) : (
                <CrestEmpty
                    title={t("overview.emptyTitle")}
                    hint={wanted ? t("overview.emptyStarting") : account.entitled ? t("overview.emptyStopped") : t("overview.emptyLimit")}
                    action={!wanted && account.entitled && (
                        <Button type="primary" icon={<CaretRightFilled />} loading={start.isPending} onClick={() => start.mutate({ ids: [account.id], state: "running" })}>{t("overview.start")}</Button>
                    )} />
            )}
        </div>
    )
}
