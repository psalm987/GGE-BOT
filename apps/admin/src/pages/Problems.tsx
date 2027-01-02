import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Flex, Segmented, Select, Table, Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import { PROBLEM_ACCOUNTS_MAX, PROBLEM_RANGES, type ProblemGroup, type ProblemRange } from "@gge/contracts"
import { CrestEmpty, ParchmentCard } from "@gge/ui"
import { client, orpc } from "../api.ts"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { AdminTable } from "../components/AdminTable.tsx"
import { duration } from "../components/ban-text.tsx"
import { BlockPluginButton, pluginsQuery } from "../components/PluginBlock.tsx"
import { PLUGIN, SERVER, useListParams } from "../components/useListParams.ts"

type Affected = Awaited<ReturnType<typeof client.problems.accounts>>[number]

const RANGES = Object.keys(PROBLEM_RANGES) as ProblemRange[]
const FILTERS = { range: RANGES, plugin: PLUGIN, server: SERVER }
const REFRESH_MS = 60_000
const hourText = (hour: Date) => dayjs(hour).format("D MMM HH:mm")

/** The accounts one kind of refusal came from, each linked to its runs and log. */
function AffectedAccounts({ group: { plugin, command, error }, range, serverId }: { group: ProblemGroup; range: ProblemRange; serverId: number | undefined }) {
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const accounts = useQuery(orpc.problems.accounts.queryOptions({ input: { range, plugin, command, error, serverId }, refetchInterval: REFRESH_MS }))
    if (accounts.error)
        return <QueryError error={accounts.error} onRetry={() => void accounts.refetch()} />
    return (
        <>
            <Table<Affected> rowKey="accountId" size="small" loading={accounts.isPending} dataSource={accounts.data} pagination={false} scroll={{ x: 560 }}
                columns={[
                    { title: tc("field.name"), dataIndex: "name", render: (name: string, a) => <Link to={`/users/${a.ownerId}?tab=accounts&account=${a.accountId}`}>{name}</Link> },
                    { title: t("accounts.owner"), dataIndex: "owner", render: (owner: string, a) => <Link to={`/users/${a.ownerId}`}>{owner}</Link> },
                    { title: tc("field.server"), dataIndex: "serverLabel" },
                    { title: t("problems.refusals"), dataIndex: "count", align: "right" },
                    { title: t("problems.lastSeen"), dataIndex: "lastHour", render: hourText },
                ]} />
            {accounts.data?.length === PROBLEM_ACCOUNTS_MAX && <Typography.Text type="secondary">{t("problems.moreAccounts", { max: PROBLEM_ACCOUNTS_MAX })}</Typography.Text>}
        </>
    )
}

export function Problems() {
    const { t, i18n } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const list = useListParams(FILTERS)
    const { range = "24h", plugin, server } = list.values
    const serverId = server ? Number(server) : undefined
    const problems = useQuery(orpc.problems.list.queryOptions({ input: { range, plugin, serverId }, placeholderData: keepPreviousData, refetchInterval: REFRESH_MS }))
    const servers = useQuery(orpc.servers.list.queryOptions({ staleTime: Infinity }))
    const pluginList = useQuery(pluginsQuery())
    const blockable = new Map(pluginList.data?.filter(p => p.blockable).map(p => [p.key, p]))
    const data = problems.data
    const perHour = (count: number, hours: number) => t("problems.perHour", { rate: count / hours })
    const plugins = [...new Set([...data?.plugins ?? [], ...plugin ? [plugin] : []])]

    return (
        <AdminPage title={t("nav.problems")}>
            {problems.error && <QueryError error={problems.error} onRetry={() => void problems.refetch()} />}
            <ParchmentCard title={t("problems.title")} extra={
                <Flex wrap gap={8}>
                    <Segmented<ProblemRange> aria-label={t("problems.range")} value={range} onChange={value => list.setFilter("range", value)}
                        options={RANGES.map(value => ({ value, label: value === "7d" ? duration(i18n.language, 7, "day") : duration(i18n.language, PROBLEM_RANGES[value], "hour") }))} />
                    <Select allowClear showSearch placeholder={t("problems.plugin")} aria-label={t("problems.plugin")} style={{ width: 200 }} value={plugin}
                        options={plugins.map(value => ({ value, label: value }))} onChange={value => list.setFilter("plugin", value)} />
                    <Select allowClear showSearch={{ optionFilterProp: "label" }} placeholder={tc("field.server")} aria-label={tc("field.server")} style={{ width: 160 }} value={serverId}
                        options={servers.data?.map(({ id, label }) => ({ value: id, label }))} onChange={value => list.setFilter("server", value === undefined ? undefined : String(value))} />
                </Flex>
            }>
                <Typography.Paragraph type="secondary">
                    {t("problems.intro")} {data?.since && t("problems.since", { when: hourText(data.since) })}
                </Typography.Paragraph>
                {data && data.groups.length === 0 ? (
                    <CrestEmpty title={t("problems.emptyTitle")} hint={plugin || server ? t("list.tryDifferent") : t("problems.emptyHint")} />
                ) : (
                    <AdminTable<ProblemGroup> rowKey={g => `${g.plugin}|${g.command}|${g.error}`} loading={problems.isPending || problems.isPlaceholderData} dataSource={data?.groups} pagination={false} scroll={{ x: 960 }}
                        expandable={{ expandedRowRender: group => <AffectedAccounts group={group} range={range} serverId={serverId} /> }}
                        columns={[
                            {
                                title: t("problems.plugin"), dataIndex: "plugin",
                                render: (name: string, g) => <Flex gap={8} align="center"><Typography.Text strong>{name}</Typography.Text>{data?.previousHours && g.previous === 0 ? <Tag color="red">{t("problems.new")}</Tag> : null}</Flex>,
                            },
                            { title: t("problems.request"), dataIndex: "command", render: (command: string) => <Typography.Text code>{command}</Typography.Text> },
                            { title: t("problems.error"), dataIndex: "error", render: (error: string) => <Typography.Text code>{error}</Typography.Text> },
                            { title: tc("nav.accounts"), dataIndex: "accounts", align: "right" },
                            { title: t("problems.refusals"), dataIndex: "count", align: "right" },
                            { title: t("problems.rate"), key: "rate", align: "right", render: (_, g) => perHour(g.count, data!.hours) },
                            {
                                title: t("problems.before"), key: "before", align: "right",
                                render: (_, g) => data?.previousHours ? perHour(g.previous, data.previousHours) : <Typography.Text type="secondary">{t("problems.noEarlier")}</Typography.Text>,
                            },
                            { title: t("problems.lastSeen"), dataIndex: "lastHour", render: hourText },
                            {
                                title: "", key: "actions", fixed: "end", align: "right",
                                render: (_, g) => {
                                    const entry = blockable.get(g.plugin)
                                    if (!entry)
                                        return null
                                    return entry.block ? <Tag color="red">{t("control.off")}</Tag> : <BlockPluginButton small plugin={entry} />
                                },
                            },
                        ]} />
                )}
                {data && data.total > data.groups.length && <Typography.Text type="secondary">{t("problems.moreGroups", { shown: data.groups.length, total: data.total })}</Typography.Text>}
            </ParchmentCard>
        </AdminPage>
    )
}
