import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Skeleton, Typography } from "antd"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import type { Schedule } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { AccountRuns } from "../components/AccountHistory.tsx"
import { AccountSettings } from "../components/AccountSettings.tsx"
import { SettingsFileCard } from "../components/SettingsFileCard.tsx"
import { ScheduleEditor, scheduleProblem } from "../components/ScheduleEditor.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { setUnsaved } from "../unsaved.ts"

export function AccountSettingsTab() {
    const account = useCurrentAccount()
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const [dirty, setDirty] = useState(false)
    // A loaded file replaces what the form started from, so the form starts again.
    const [loads, setLoads] = useState(0)
    const onDirty = useCallback((unsaved: boolean) => {
        setUnsaved(unsaved)
        setDirty(unsaved)
    }, [])
    if (!catalog.data) return <Skeleton active paragraph={{ rows: 6 }} />
    return (
        <>
            <AccountSettings key={loads} account={account} catalog={catalog.data} onDirty={onDirty} />
            <SettingsFileCard account={account} catalog={catalog.data} unsaved={dirty} onLoaded={() => setLoads(n => n + 1)} />
        </>
    )
}

export function ScheduleTab() {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const { message } = App.useApp()
    const account = useCurrentAccount()
    const [draft, setDraft] = useState<Schedule | null>(account.schedule)
    const dirty = JSON.stringify(draft) !== JSON.stringify(account.schedule)
    const problem = scheduleProblem(draft)
    useEffect(() => {
        setUnsaved(dirty)
        return () => setUnsaved(false)
    }, [dirty])
    const save = useMutation(orpc.accounts.update.mutationOptions({
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: orpc.accounts.list.key() })
            message.success(t("drawer.saved", { name: account.name }))
        },
    }))
    return (
        <div className="gge-module">
            {save.error && <Alert type="error" showIcon title={messageOf(save.error)} role="alert" />}
            <ScheduleEditor value={draft} onChange={setDraft} seed={account.id} />
            {problem && <Typography.Text type="danger" role="alert">{t("drawer.scheduleInvalid")}</Typography.Text>}
            <div>
                <Button type="primary" disabled={!dirty || Boolean(problem)} loading={save.isPending} className="gge-press"
                    onClick={() => save.mutate({ id: account.id, schedule: draft })}>{t("drawer.saveChanges")}</Button>
                {dirty && <Button style={{ marginInlineStart: 8 }} disabled={save.isPending} onClick={() => setDraft(account.schedule)}>{tc("action.cancel")}</Button>}
            </div>
        </div>
    )
}

export function RunHistoryTab() {
    return <AccountRuns accountId={useCurrentAccount().id} />
}
