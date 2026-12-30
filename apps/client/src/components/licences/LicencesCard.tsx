import { CopyOutlined, DownloadOutlined, LinkOutlined } from "@ant-design/icons"
import { App, Button, Flex, Skeleton, Table, Tabs, Tag, Tooltip, Typography } from "antd"
import { useTranslation } from "react-i18next"
import type { Licence, LicenceState, PublicAccount } from "@gge/contracts"
import { CrestEmpty, ParchmentCard } from "@gge/ui"
import { formatWhen } from "../../alert-banners.ts"
import { codesCsv, groupLicences } from "../../licence-model.ts"
import { ScrollBox } from "./ScrollBox.tsx"
import type { LicenceUse } from "./UseLicence.tsx"

const STATE_COLOR: Record<LicenceState, string> = { unused: "gold", waiting: "blue", queued: "blue", running: "green", ended: "default", cancelled: "default" }

function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }))
    const link = Object.assign(document.createElement("a"), { href: url, download: name })
    link.click()
    URL.revokeObjectURL(url)
}

/** The player's licences: those to use or give away, those on their game accounts, and those that are over or given away. */
export function LicencesCard({ licences, accounts, admin, onUse }: { licences: Licence[] | undefined; accounts: PublicAccount[]; admin: boolean; onUse: (use: LicenceUse) => void }) {
    const { message } = App.useApp()
    const { t, i18n } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    if (!licences)
        return <ParchmentCard title={t("licences.title")} style={{ height: "100%" }}><Skeleton active paragraph={{ rows: 4 }} /></ParchmentCard>

    const now = new Date()
    const when = (date: Date) => formatWhen(date, i18n.language, now)
    const nameOf = new Map(accounts.map(account => [account.id, account.name]))
    const { unused, onAccounts, past } = groupLicences(licences)
    const codes = unused.filter(licence => licence.code)
    const copy = async (text: string, done: string) => {
        try {
            await navigator.clipboard.writeText(text)
            message.success(done)
        } catch {
            message.error(t("plan.codes.copyFailed"))
        }
    }
    const shareLink = (code: string) => `${window.location.origin}/redeem?code=${encodeURIComponent(code)}`
    const pagination = (rows: Licence[]) => rows.length > 10 ? { pageSize: 10 } : false as const
    const what = { title: t("licences.col.licence"), key: "what", render: (_: unknown, l: Licence) => <>{t(`plan.source.${l.source}`)} <Typography.Text type="secondary">· {t("licences.days", { count: l.days })}</Typography.Text></> }
    const time = {
        title: t("licences.col.time"), key: "time",
        render: (_: unknown, l: Licence) => l.startsAt && l.endsAt ? t("plan.current.range", { from: when(l.startsAt), to: when(l.endsAt) }) : l.state === "waiting" ? t("licences.startsAtSignIn") : "",
    }
    const state = { title: tc("field.status"), key: "state", width: 130, render: (_: unknown, l: Licence) => l.givenTo ? <Tag>{t("licences.givenTo", { name: l.givenTo })}</Tag> : <Tag color={STATE_COLOR[l.state]}>{t(`licences.state.${l.state}`)}</Tag> }
    const account = { title: t("licences.col.account"), key: "account", render: (_: unknown, l: Licence) => l.accountId && nameOf.get(l.accountId) || <Typography.Text type="secondary">{t("licences.accountRemoved")}</Typography.Text> }

    const unusedTab = unused.length === 0 ? <CrestEmpty title={t("licences.unused.emptyTitle")} hint={admin ? t("licences.adminHint") : t("licences.unused.emptyHint")} /> : (
        <>
            {codes.length > 0 && (
                <Flex wrap gap={8} justify="space-between" align="center" style={{ marginBottom: 12 }}>
                    <Typography.Text type="secondary">{t("licences.unused.share")}</Typography.Text>
                    <Flex wrap gap={8}>
                        <Button icon={<CopyOutlined />} onClick={() => void copy(codes.map(l => l.code).join("\n"), t("plan.codes.copiedAll", { count: codes.length }))}>{t("plan.codes.copyUnused")}</Button>
                        <Button icon={<DownloadOutlined />} onClick={() => download("neisebot-licence-codes.csv", codesCsv(codes, [t("plan.codes.col.code"), t("licences.col.days"), t("plan.codes.col.bought")]))}>{t("plan.codes.csv")}</Button>
                    </Flex>
                </Flex>
            )}
            {/* One column, so that the code and its buttons fit a phone by wrapping. */}
            <Table<Licence> rowKey="id" dataSource={unused} size="middle" showHeader={false} pagination={pagination(unused)}
                columns={[{
                    key: "licence",
                    render: (_, l) => (
                        <Flex wrap gap="4px 12px" align="center" justify="space-between">
                            <div>
                                {l.code && <div><code className="gge-code">{l.code}</code></div>}
                                {what.render(null, l)}
                            </div>
                            <Flex align="center" gap={4}>
                                {l.code && (
                                    <>
                                        <Tooltip title={t("plan.codes.copy")}><Button type="text" icon={<CopyOutlined />} aria-label={t("plan.codes.copyCode", { code: l.code })} onClick={() => void copy(l.code!, t("plan.codes.copied"))} /></Tooltip>
                                        <Tooltip title={t("plan.codes.copyLink")}><Button type="text" icon={<LinkOutlined />} aria-label={t("plan.codes.copyLinkFor", { code: l.code })} onClick={() => void copy(shareLink(l.code!), t("plan.codes.linkCopied"))} /></Tooltip>
                                    </>
                                )}
                                <Button type="primary" ghost onClick={() => onUse({ licenceId: l.id })}>{t("licences.unused.use")}</Button>
                            </Flex>
                        </Flex>
                    ),
                }]} />
        </>
    )
    const table = (rows: Licence[], columns: Parameters<typeof Table<Licence>>[0]["columns"], name: string, emptyTitle: string, emptyHint: string) => rows.length === 0
        ? <CrestEmpty title={emptyTitle} hint={emptyHint} />
        : <ScrollBox label={name}><Table<Licence> rowKey="id" dataSource={rows} size="middle" style={{ minWidth: 560 }} pagination={pagination(rows)} columns={columns} /></ScrollBox>
    const label = (text: string, count: number) => count ? `${text} (${count})` : text

    return (
        <ParchmentCard title={t("licences.title")} style={{ height: "100%" }}>
            <Tabs defaultActiveKey={unused.length || !onAccounts.length ? "unused" : "accounts"} items={[
                { key: "unused", label: label(t("licences.tab.unused"), unused.length), children: unusedTab },
                { key: "accounts", label: label(t("licences.tab.accounts"), onAccounts.length), children: table(onAccounts, [account, what, time, state], t("licences.tab.accounts"), t("licences.accounts.emptyTitle"), t("licences.accounts.emptyHint")) },
                { key: "past", label: label(t("licences.tab.past"), past.length), children: table(past, [what, time, state], t("licences.tab.past"), t("licences.past.emptyTitle"), t("licences.past.emptyHint")) },
            ]} />
        </ParchmentCard>
    )
}
