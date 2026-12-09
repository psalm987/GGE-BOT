import { useQuery } from "@tanstack/react-query"
import { App, Skeleton } from "antd"
import { createContext, useContext, useEffect, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useParams } from "react-router"
import type { PublicAccount } from "@gge/contracts"
import { orpc } from "./api.ts"
import { pollInterval, useRealtimeState } from "./realtime.ts"

const LAST_ACCOUNT = "gge.lastAccount"

export const lastAccountId = () => { try { return localStorage.getItem(LAST_ACCOUNT) } catch { return null } }
const rememberAccount = (id: string) => { try { localStorage.setItem(LAST_ACCOUNT, id) } catch {} }

export const findAccount = (accounts: readonly PublicAccount[] | undefined, id: string | undefined) =>
    accounts === undefined ? "loading" as const : accounts.find(account => account.id === id) ?? "unknown" as const

const Current = createContext<PublicAccount | null>(null)

export function useCurrentAccount(): PublicAccount {
    const account = useContext(Current)
    if (!account) throw new Error("useCurrentAccount is read outside a Command Center page")
    return account
}

export function CurrentAccount({ children }: { children: ReactNode }) {
    const { accountId } = useParams()
    const { t } = useTranslation("client")
    const { message } = App.useApp()
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), refetchInterval: pollInterval(useRealtimeState()) })
    const found = findAccount(accounts.data, accountId)
    const known = typeof found === "object"
    useEffect(() => { if (known) rememberAccount(found.id) }, [known, found])
    useEffect(() => { if (found === "unknown") message.warning(t("commandCenter.unknown")) }, [found, message, t])
    if (found === "loading") return <Skeleton active paragraph={{ rows: 8 }} />
    if (found === "unknown") return <Navigate to="/" replace />
    return <Current.Provider value={found}>{children}</Current.Provider>
}
