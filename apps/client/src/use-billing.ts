import { useQuery } from "@tanstack/react-query"
import { orpc, queryClient } from "./api.ts"
import { useMe } from "./auth.tsx"

const REFRESH_MS = 5 * 60_000

/** Whether billing is live and what is for sale. Only a player with a confirmed email can ask. */
export function useBillingConfig() {
    const verified = !!useMe().data?.emailVerified
    return useQuery({ ...orpc.billing.config.queryOptions(), enabled: verified, refetchOnWindowFocus: true, refetchInterval: REFRESH_MS })
}

/** Whether game accounts need a licence for this user. False while billing is off, when players must see nothing of licences, and for admins. */
export function useNeedsLicences() {
    const me = useMe().data
    return useBillingConfig().data?.billingLive === true && me?.role !== "admin"
}

/** Refetches every view of the player's licences, points and accounts, after something changed them. */
export const refreshLicences = () => {
    for (const queryKey of [orpc.billing.key(), orpc.alerts.key(), orpc.accounts.list.queryKey()])
        void queryClient.invalidateQueries({ queryKey })
}

/** Players see the Licences page only once licences restrict them; admins always do, to try checkout first. */
export function useLicencesVisible() {
    const me = useMe().data
    const config = useBillingConfig()
    return me?.role === "admin" || !!config.data?.billingLive
}
