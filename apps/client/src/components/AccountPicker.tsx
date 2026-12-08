import { useQuery } from "@tanstack/react-query"
import { Select } from "antd"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router"
import type { ModuleDef, PublicAccount } from "@gge/contracts"
import { orpc } from "../api.ts"

const LAST_ACCOUNT = "gge.lastAccount"
const remembered = () => { try { return localStorage.getItem(LAST_ACCOUNT) } catch { return null } }
const remember = (id: string) => { try { localStorage.setItem(LAST_ACCOUNT, id) } catch { /* the pick just isn't remembered */ } }

/** The account to show: the one in the address, else the last one picked, else the first. */
export function useAccountChoice(accounts: PublicAccount[] | undefined) {
    const [params, setParams] = useSearchParams()
    const wanted = params.get("account")
    const account = accounts?.find(a => a.id === wanted) ?? accounts?.find(a => a.id === remembered()) ?? accounts?.[0]
    useEffect(() => {
        if (!account) return
        remember(account.id)
        if (wanted !== account.id) setParams(current => { current.set("account", account.id); return current }, { replace: true })
    }, [account, wanted, setParams])
    return { account, choose: (id: string) => setParams(current => { current.set("account", id); return current }, { replace: true }) }
}

/** The select that picks which account a page is about. */
export function AccountPicker({ accounts, account, onPick }: { accounts: PublicAccount[]; account: PublicAccount | undefined; onPick: (id: string) => void }) {
    const { t } = useTranslation("client")
    const servers = useQuery(orpc.servers.list.queryOptions())
    const serverLabel = new Map(servers.data?.map(s => [s.id, s.label]))
    if (!account) return null
    return (
        <div className="gge-module-picker">
            <label htmlFor="module-account">{t("module.account")}</label>
            <Select id="module-account" value={account.id} onChange={onPick}
                options={accounts.map(a => ({ value: a.id, label: `${a.name} · ${serverLabel.get(a.serverId) ?? a.serverId}${a.externalEvent ? ` · ${t("module.event")}` : ""}` }))} />
        </div>
    )
}

/** What the module does, and the account its page is about. */
export function ModuleHead({ module, accounts, account, onPick }: { module: ModuleDef; accounts: PublicAccount[]; account: PublicAccount | undefined; onPick: (id: string) => void }) {
    const { t } = useTranslation("client")
    return (
        <div className="gge-module-head">
            <p className="gge-module-intro">{t(`modules.${module.id}.description`)}</p>
            <AccountPicker accounts={accounts} account={account} onPick={onPick} />
        </div>
    )
}
