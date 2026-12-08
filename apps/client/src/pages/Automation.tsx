import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Skeleton } from "antd"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router"
import { Icon, messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { AccountPicker, useAccountChoice } from "../components/AccountPicker.tsx"
import { AppLayout } from "../components/AppLayout.tsx"
import { AttackCount, AutomationGroups } from "../components/AutomationGroups.tsx"
import { pluginsToSave } from "../module-values.ts"
import { pluginFormValues } from "../plugin-values.ts"
import { pollInterval, useRealtimeState } from "../realtime.ts"
import "./module.css"

/** How often a running bot's problems are read again. */
const PROBLEMS_REFRESH_MS = 30_000

/** Every module as a card, grouped, for one account. A card's switch saves at once. */
export function Automation() {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const { message } = App.useApp()
    const navigate = useNavigate()
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), refetchInterval: pollInterval(useRealtimeState()) })
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const attackLimit = useQuery(orpc.plugins.attackLimit.queryOptions())
    const { account, choose } = useAccountChoice(accounts.data)
    const problems = useQuery({
        ...orpc.accounts.problems.queryOptions({ input: { id: account?.id ?? "" } }),
        enabled: Boolean(account), refetchInterval: account?.status?.actualState === "running" ? PROBLEMS_REFRESH_MS : false,
    })
    const save = useMutation(orpc.accounts.update.mutationOptions())
    /** The switches the player has moved and the server hasn't confirmed, which show as moved. */
    const [moved, setMoved] = useState<Record<string, boolean>>({})
    const [busy, setBusy] = useState(false)

    const values = useMemo(() => {
        const saved = pluginFormValues(catalog.data ?? [], account?.plugins)
        for (const [key, enabled] of Object.entries(moved)) if (saved[key]) saved[key] = { ...saved[key], enabled }
        return saved
    }, [catalog.data, account?.plugins, moved])
    const problemPlugins = useMemo(() => new Set(problems.data?.map(problem => problem.plugin)), [problems.data])

    async function toggle(key: string, enabled: boolean) {
        const entry = catalog.data?.find(e => e.key === key)
        if (!account || !entry) return
        setBusy(true)
        setMoved(current => ({ ...current, [key]: enabled }))
        try {
            const next = { ...pluginFormValues([entry], account.plugins)[key]!, enabled }
            await save.mutateAsync({ id: account.id, plugins: pluginsToSave(account.plugins, [entry], { [key]: next }) })
            await queryClient.invalidateQueries({ queryKey: orpc.accounts.list.key() })
        } catch (error) {
            message.error(t("automation.card.toggleFailed", { label: tb(key, { defaultValue: key }), error: messageOf(error) }))
        } finally {
            setMoved(({ [key]: _, ...rest }) => rest)
            setBusy(false)
        }
    }

    return (
        <AppLayout activeKey="automation" title={<span className="gge-module-title"><Icon icon="cog" size={28} /><span>{t("nav.automation")}</span></span>}>
            {accounts.isPending || catalog.isPending ? <Skeleton active paragraph={{ rows: 8 }} /> : (
                <div className="gge-module">
                    <div className="gge-module-head">
                        <p className="gge-module-intro">{t("automation.intro")}</p>
                        <AccountPicker accounts={accounts.data!} account={account} onPick={choose} />
                    </div>
                    {!account ? (
                        <Alert type="info" showIcon title={t("module.noAccounts")} action={<Link to="/?add=1"><Button size="small">{t("module.addAccount")}</Button></Link>} />
                    ) : (
                        <>
                            <AttackCount catalog={catalog.data!} values={values} limit={attackLimit.data ?? null} />
                            <AutomationGroups catalog={catalog.data!} values={values} account={account} problems={problemPlugins} attackLimit={attackLimit.data ?? null}
                                disabled={busy} onToggle={(key, on) => void toggle(key, on)} onOpenModule={id => void navigate(`/m/${id}?account=${account.id}`)} />
                        </>
                    )}
                </div>
            )}
        </AppLayout>
    )
}
