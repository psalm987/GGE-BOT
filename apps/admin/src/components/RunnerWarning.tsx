import { useQuery } from "@tanstack/react-query"
import { Alert } from "antd"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { orpc } from "../api.ts"

export const STALE_AFTER_S = 60

export const overviewQuery = () => ({ ...orpc.overview.queryOptions(), refetchInterval: 10_000 })

/** Seconds since the runner last reported, counting up between refetches; null when it never did. */
export function useRunnerAge(beatAt: Date | undefined) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    return beatAt ? Math.max(0, Math.round((now - beatAt.getTime()) / 1000)) : null
}

/** Shows once the runner stops reporting: until it is back, nothing an admin changes reaches a bot. */
export function RunnerWarning() {
    const { t } = useTranslation("admin")
    const overview = useQuery(overviewQuery())
    const age = useRunnerAge(overview.data?.runner?.beatAt)
    if (!overview.data || (age !== null && age <= STALE_AFTER_S))
        return null
    return <Alert type="warning" showIcon role="alert" style={{ marginBottom: 16 }} title={t("overview.stale")}
        description={age === null ? t("overview.noBeat") : t("overview.lastBeat", { count: age })} />
}
