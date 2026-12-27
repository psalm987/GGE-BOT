import { useQuery, keepPreviousData } from "@tanstack/react-query"
import { Alert, Segmented, Skeleton } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { WheelPeriod, type Wheel } from "@gge/contracts"
import { messageOf, ParchmentCard } from "@gge/ui"
import { orpc } from "../api.ts"
import { useStoreArt } from "../store/store-art.ts"
import { WinningsView } from "./WinningsView.tsx"
import "./wheel-winnings.css"

const REFRESH_MS = 15_000

/** The Winnings tab of the Wheel spin page: everything the account's wheels won since the bot began to count. */
export function WheelWinnings({ accountId, running }: { accountId: string; running: boolean }) {
    const { t } = useTranslation("client")
    const [period, setPeriod] = useState<WheelPeriod>("all")
    const [wheel, setWheel] = useState<Wheel | "both">("both")
    const art = useStoreArt()
    const { data, error } = useQuery({
        ...orpc.accounts.wheelWinnings.queryOptions({ input: { id: accountId, period, ...(wheel !== "both" && { wheel }) } }),
        refetchInterval: running ? REFRESH_MS : false,
        placeholderData: keepPreviousData,
    })
    return (
        <ParchmentCard>
            <div className="gge-win-body">
                {(data?.since ?? null) !== null && (
                    <div className="gge-win-filters">
                        <Segmented<WheelPeriod> aria-label={t("wheelWins.period.label")} value={period} onChange={setPeriod}
                            options={WheelPeriod.options.map(value => ({ value, label: t(`wheelWins.period.${value}`) }))} />
                        {data!.wheels.length > 1 && (
                            <Segmented<Wheel | "both"> aria-label={t("wheelWins.wheel.label")} value={wheel} onChange={setWheel}
                                options={(["both", "affluence", "classic"] as const).map(value => ({ value, label: t(`wheelWins.wheel.${value}`) }))} />
                        )}
                    </div>
                )}
                {data ? <WinningsView winnings={data} art={art} base={import.meta.env.BASE_URL} />
                    : error ? <Alert type="error" showIcon title={messageOf(error)} />
                    : <Skeleton active paragraph={{ rows: 6 }} />}
                <p className="gge-win-note">{t("wheelWins.note")}</p>
            </div>
        </ParchmentCard>
    )
}
