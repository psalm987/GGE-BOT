import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Flex, Input, Segmented, Select, Table, Tag, Typography } from "antd"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import { REPORT_KINDS, type BanRow, type BanShares } from "@gge/contracts"
import { CrestEmpty, ParchmentCard } from "@gge/ui"
import { orpc } from "../api.ts"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { AdminTable } from "../components/AdminTable.tsx"
import { AttackCount, BannedAccount, banLength, when } from "../components/ban-text.tsx"
import { PLUGIN, ROW_ID, SERVER, useListParams } from "../components/useListParams.ts"

const FILTERS = { kind: REPORT_KINDS, plugin: PLUGIN, server: SERVER, proxy: ROW_ID }

/** Each plugin's and proxy's share of the bans beside its share of the accounts running now, so a plugin everyone uses doesn't stand out. */
function Shares({ shares }: { shares: BanShares }) {
    const { t } = useTranslation("admin")
    const share = (n: number, of: number) => t("bans.share", { share: of ? n / of : 0, n })
    const table = (title: string, rows: { key: string; name: string; bans: number; running: number }[]) => (
        <Table size="small" pagination={{ pageSize: 6, size: "small", hideOnSinglePage: true, showSizeChanger: false }} dataSource={rows} style={{ flex: "1 1 360px" }} scroll={{ x: 340 }}
            columns={[
                { title, dataIndex: "name" },
                { title: t("bans.ofBans"), dataIndex: "bans", align: "right", render: (n: number) => share(n, shares.bans) },
                { title: t("bans.ofRunning"), dataIndex: "running", align: "right", render: (n: number) => share(n, shares.running) },
            ]} />
    )
    return (
        <ParchmentCard title={t("bans.sharesTitle")}>
            <Typography.Paragraph type="secondary">{t("bans.sharesIntro", { n: shares.bans })}</Typography.Paragraph>
            <Flex wrap gap={16}>
                {table(t("problems.plugin"), shares.plugins.map(p => ({ ...p, name: p.key })))}
                {shares.proxies.length > 0 && table(t("accounts.proxy"), shares.proxies.map(p => ({ ...p, key: p.id, name: p.label })))}
            </Flex>
        </ParchmentCard>
    )
}

export function Bans() {
    const { t, i18n } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const list = useListParams(FILTERS)
    const { plugin, server, proxy } = list.values
    const kind = list.values.kind ?? "banned", removed = kind === "removed"
    const serverId = server ? Number(server) : undefined
    const bans = useQuery(orpc.bans.list.queryOptions({
        input: { kind, search: list.search || undefined, serverId, plugin, proxyId: proxy, limit: list.size, offset: list.offset },
        placeholderData: keepPreviousData,
    }))
    const servers = useQuery(orpc.servers.list.queryOptions({ staleTime: Infinity }))
    const proxies = useQuery(orpc.proxies.list.queryOptions())
    const total = bans.data?.total ?? 0
    const { clampTo } = list
    useEffect(() => { if (bans.data && !bans.isPlaceholderData) clampTo(bans.data.total) }, [bans.data, bans.isPlaceholderData, clampTo])
    const filtered = Boolean(list.search || plugin || server || proxy)
    const unknown = <Typography.Text type="secondary" style={{ whiteSpace: "nowrap" }}>{t("bans.unknown")}</Typography.Text>

    return (
        <AdminPage title={t("nav.bans")}>
            {bans.error && <QueryError error={bans.error} onRetry={() => void bans.refetch()} />}
            {bans.data?.shares && <div style={{ marginBottom: 16 }}><Shares shares={bans.data.shares} /></div>}
            <Segmented aria-label={t("nav.bans")} style={{ marginBottom: 16 }} value={kind} onChange={value => list.setFilter("kind", value === "banned" ? undefined : value)}
                options={[{ value: "banned", label: t("nav.bans") }, { value: "removed", label: t("bans.removedTitle") }]} />
            <ParchmentCard title={removed ? t("bans.removedTitle") : t("nav.bans")} extra={
                <Flex wrap gap={8}>
                    <Input allowClear placeholder={t("accounts.search")} aria-label={t("accounts.search")} style={{ width: 220, maxWidth: "100%" }} value={list.draft} onChange={e => list.setDraft(e.target.value)} />
                    <Select allowClear showSearch={{ optionFilterProp: "label" }} placeholder={tc("field.server")} aria-label={tc("field.server")} style={{ width: 150 }} value={serverId}
                        options={servers.data?.map(({ id, label }) => ({ value: id, label }))} onChange={value => list.setFilter("server", value === undefined ? undefined : String(value))} />
                    <Select allowClear showSearch placeholder={t("problems.plugin")} aria-label={t("problems.plugin")} style={{ width: 180 }} value={plugin}
                        options={bans.data?.plugins.map(value => ({ value, label: value }))} onChange={value => list.setFilter("plugin", value)} />
                    <Select allowClear placeholder={t("accounts.proxy")} aria-label={t("accounts.proxy")} style={{ width: 150 }} value={proxy}
                        options={proxies.data?.map(({ id, label }) => ({ value: id, label }))} onChange={value => list.setFilter("proxy", value)} />
                </Flex>
            }>
                {bans.data && total === 0 ? (
                    <CrestEmpty title={removed ? t("bans.removedTitle") : t("bans.emptyTitle")} hint={filtered ? t("list.tryDifferent") : removed ? t("bans.removedHint") : t("bans.emptyHint")} />
                ) : (
                    <AdminTable<BanRow> rowKey="key" loading={bans.isPending || bans.isPlaceholderData} dataSource={bans.data?.items} scroll={{ x: 1080 }}
                        pagination={{ current: list.page, pageSize: list.size, total, showSizeChanger: true, showTotal: n => removed ? n : t("bans.total", { n }), hideOnSinglePage: total <= Math.min(list.size, 10) }}
                        onChange={({ current, pageSize }) => list.setPage(current ?? 1, pageSize ?? list.size)}
                        columns={[
                            {
                                title: removed ? t("bans.removedAt") : t("bans.found"), dataIndex: "detectedAt",
                                render: (at: Date, b) => (
                                    <Flex gap={8} align="center" wrap>
                                        {b.reportId ? <Link to={`/bans/${b.reportId}`}>{when(at)}</Link> : when(at)}
                                        {!b.reportId && <Tag>{t("bans.noEvidence")}</Tag>}
                                        {b.repeats > 0 && <Tag>{`${t("bans.foundAgain")}: ${b.repeats}`}</Tag>}
                                    </Flex>
                                ),
                            },
                            { title: t("bans.lastPlayed"), dataIndex: "lastPlayedAt", render: (at: Date | null) => at ? when(at) : unknown },
                            { title: t("bans.account"), dataIndex: "account", render: (_: string, b) => <BannedAccount ban={b} /> },
                            { title: t("accounts.owner"), dataIndex: "owner", render: (owner: string, b) => <Link to={`/users/${b.ownerId}`}>{owner}</Link> },
                            { title: tc("field.server"), dataIndex: "serverLabel", width: 120 },
                            ...removed ? [] : [{ title: t("bans.length"), key: "length", render: (_: unknown, b: BanRow) => b.bannedUntil ? banLength(i18n.language, b.detectedAt, b.bannedUntil) : unknown }],
                            { title: t("accounts.proxy"), dataIndex: "proxyLabel", render: (label: string | null, b) => b.reportId ? label ?? tc("value.none") : unknown },
                            { title: t("bans.plugins"), dataIndex: "pluginCount", align: "right", render: (n: number | null) => n ?? unknown },
                            { title: t("bans.attacks"), dataIndex: "attacks", align: "right", width: 130, render: (_, b) => <AttackCount attacks={b.attacks} /> },
                        ]} />
                )}
            </ParchmentCard>
        </AdminPage>
    )
}
