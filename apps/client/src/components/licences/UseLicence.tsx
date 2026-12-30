import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Flex, Modal, Select, Skeleton, Typography } from "antd"
import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router"
import type { PublicAccount } from "@gge/contracts"
import { formatWhen } from "../../alert-banners.ts"
import { useSetDesiredState } from "../../account-state.ts"
import { orpc } from "../../api.ts"
import { accountsWithoutTime, unusedKinds } from "../../licence-model.ts"
import { refreshLicences } from "../../use-billing.ts"
import { useCodeError } from "./RedeemCodeCard.tsx"
import "./use-licence.css"

/** What is fixed before the form opens: the game account, one licence, or a code. The player picks the rest. */
export type LicenceUse = { accountId?: string; licenceId?: string; code?: string; /** Start the account's bot once it has the licence. */ start?: boolean }

/** Puts a licence on a game account, the one step that can't be undone, so it says so before the button. */
export function UseLicenceForm({ use, onDone, onCancel, onAddAccount }: { use: LicenceUse; onDone: (account: PublicAccount) => void; onCancel?: () => void; onAddAccount: () => void }) {
    const { message } = App.useApp()
    const { t, i18n } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const navigate = useNavigate()
    const codeError = useCodeError()
    const setState = useSetDesiredState()
    const accounts = useQuery(orpc.accounts.list.queryOptions())
    const picksLicence = !use.licenceId && !use.code
    const licences = useQuery({ ...orpc.billing.licences.queryOptions(), enabled: picksLicence })
    const [pickedAccount, setPickedAccount] = useState<string>()
    const [pickedLicence, setPickedLicence] = useState<string>()

    const mains = (accounts.data ?? []).filter(account => !account.isTwin)
    const without = accountsWithoutTime(mains)
    const accountId = use.accountId ?? pickedAccount ?? (without.length === 1 ? without[0]!.id : undefined)
    const account = accounts.data?.find(a => a.id === accountId)
    const kinds = unusedKinds(licences.data ?? [])
    const licenceId = use.licenceId ?? pickedLicence ?? kinds[0]?.licenceId

    const done = () => {
        refreshLicences()
        message.success(t("licences.use.done", { name: account!.name }))
        if (use.start)
            setState.mutate({ ids: [account!.id], state: "running" })
        onDone(account!)
    }
    const spend = useMutation(orpc.billing.useLicence.mutationOptions({ onSuccess: done, onError: refreshLicences }))
    const redeem = useMutation(orpc.billing.redeemCode.mutationOptions({ onSuccess: done }))
    const busy = spend.isPending || redeem.isPending
    const error = spend.error ?? redeem.error
    const submit = () => use.code ? redeem.mutate({ code: use.code, accountId: accountId! }) : spend.mutate({ licenceId: licenceId!, accountId: accountId! })

    const cancel = onCancel && <Button onClick={onCancel} disabled={busy}>{tc("action.cancel")}</Button>
    const instead = (text: string, action: ReactNode) => (
        <div className="gge-use-licence">
            <Typography.Text>{text}</Typography.Text>
            <Flex wrap gap={8} justify="flex-end">{cancel}{action}</Flex>
        </div>
    )
    if (accounts.isPending || (picksLicence && licences.isPending))
        return <Skeleton active paragraph={{ rows: 3 }} />
    if (!mains.length)
        return instead(t("licences.use.noAccounts"), <Button type="primary" onClick={onAddAccount}>{t("account.add")}</Button>)
    if (picksLicence && !kinds.length)
        return instead(t("licences.use.noneLeft"), <Button type="primary" onClick={() => { onCancel?.(); void navigate("/plan") }}>{t("licences.use.getOne")}</Button>)

    return (
        <form className="gge-use-licence" onSubmit={event => { event.preventDefault(); submit() }}>
            {error && <Alert type="error" showIcon role="alert" title={codeError(error)} />}
            {!use.accountId && (
                <div className="gge-field">
                    <label className="gge-field-label" htmlFor="licence-account">{t("licences.use.account")}</label>
                    <Select id="licence-account" size="large" value={accountId} onChange={setPickedAccount} disabled={busy} placeholder={t("licences.use.accountPlaceholder")}
                        showSearch={{ optionFilterProp: "title" }}
                        options={[...without, ...mains.filter(a => !without.includes(a))].map(a => ({
                            value: a.id, title: a.name, disabled: a.licence?.waiting === true,
                            label: !a.licence ? a.name : a.licence.waiting
                                ? t("licences.use.accountWaiting", { name: a.name })
                                : t("licences.use.accountUntil", { name: a.name, date: formatWhen(a.licence.endsAt, i18n.language, new Date()) }),
                        }))} />
                </div>
            )}
            {picksLicence && (kinds.length === 1 ? <Typography.Text>{t(`plan.source.${kinds[0]!.source}`)} · {t("licences.days", { count: kinds[0]!.days })}</Typography.Text> : (
                <div className="gge-field">
                    <label className="gge-field-label" htmlFor="licence-kind">{t("licences.use.licence")}</label>
                    <Select id="licence-kind" size="large" value={licenceId} onChange={setPickedLicence} disabled={busy}
                        options={kinds.map(kind => ({ value: kind.licenceId, label: `${t(`plan.source.${kind.source}`)} · ${t("licences.days", { count: kind.days })}${kind.count > 1 ? ` (${kind.count})` : ""}` }))} />
                </div>
            ))}
            <ul className="gge-use-licence-notes">
                <li>{account?.licence && !account.licence.waiting ? t("licences.use.queues") : t("licences.use.starts")}</li>
                <li>{t("licences.use.fixed")}</li>
                <li>{t("licences.use.banned")}</li>
            </ul>
            <Flex wrap gap={8} justify="flex-end">
                {cancel}
                <Button type="primary" htmlType="submit" loading={busy} disabled={!accountId || account?.licence?.waiting}>{use.start ? t("licences.use.submitStart") : t("licences.use.submit")}</Button>
            </Flex>
        </form>
    )
}

export function UseLicenceDialog({ use, onClose }: { use: LicenceUse | null; onClose: () => void }) {
    const { t } = useTranslation("client")
    const navigate = useNavigate()
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), enabled: !!use })
    const name = accounts.data?.find(a => a.id === use?.accountId)?.name
    return (
        <Modal open={!!use} onCancel={onClose} footer={null} destroyOnHidden title={name ? t("licences.use.titleFor", { name }) : t("licences.use.title")}>
            {use && <UseLicenceForm use={use} onDone={onClose} onCancel={onClose} onAddAccount={() => { onClose(); void navigate("/?add") }} />}
        </Modal>
    )
}
