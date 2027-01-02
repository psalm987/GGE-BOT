import { useQuery } from "@tanstack/react-query"
import { Flex, Input, Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { AdminPlugin } from "@gge/contracts"
import { ParchmentCard } from "@gge/ui"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { AdminTable } from "../components/AdminTable.tsx"
import { BlockPluginButton, pluginsQuery, UnblockPluginButton, usePluginName } from "../components/PluginBlock.tsx"
import { RunnerWarning } from "../components/RunnerWarning.tsx"

/** Switches that act on every account at once. */
export function Control() {
    const { t } = useTranslation("admin")
    const nameOf = usePluginName()
    const plugins = useQuery(pluginsQuery())
    const [search, setSearch] = useState("")
    const wanted = search.trim().toLowerCase()
    // Plugins every bot or other plugins need can't be turned off, so they aren't offered.
    const rows = plugins.data?.filter(p => (p.blockable || p.block) && (!wanted || `${p.key} ${nameOf(p.key)}`.toLowerCase().includes(wanted)))
        .toSorted((a, b) => Number(!!b.block) - Number(!!a.block) || b.enabled - a.enabled || nameOf(a.key).localeCompare(nameOf(b.key)))

    return (
        <AdminPage title={t("nav.control")}>
            <RunnerWarning />
            {plugins.error && <QueryError error={plugins.error} onRetry={() => void plugins.refetch()} />}
            <ParchmentCard title={t("control.plugins")} extra={
                <Input.Search allowClear placeholder={t("control.search")} aria-label={t("control.search")} style={{ width: 220 }} value={search} onChange={e => setSearch(e.target.value)} />
            }>
                <Typography.Paragraph type="secondary">{t("control.intro")}</Typography.Paragraph>
                <AdminTable<AdminPlugin> rowKey="key" loading={plugins.isPending} dataSource={rows} pagination={false} scroll={{ x: 900 }}
                    columns={[
                        {
                            title: t("problems.plugin"), key: "plugin",
                            render: (_, p) => <><Typography.Text strong>{nameOf(p.key)}</Typography.Text><br /><Typography.Text type="secondary" code>{p.key}</Typography.Text></>,
                        },
                        { title: t("control.enabled"), dataIndex: "enabled", align: "right" },
                        { title: t("control.running"), dataIndex: "running", align: "right" },
                        {
                            title: t("control.state"), key: "state",
                            render: (_, p) => p.block && (
                                <>
                                    <Tag color="red">{t("control.off")}</Tag>{!p.inCatalog && <Tag>{t("control.gone")}</Tag>}
                                    <div>{p.block.reason}</div>
                                    <Typography.Text type="secondary">{[dayjs(p.block.since).format("D MMM YYYY HH:mm"), p.block.by].filter(Boolean).join(" · ")}</Typography.Text>
                                </>
                            ),
                        },
                        {
                            title: "", key: "actions", fixed: "end", align: "right",
                            render: (_, p) => <Flex gap={8} justify="end">{p.blockable && <BlockPluginButton plugin={p} />}{p.block && <UnblockPluginButton plugin={p} />}</Flex>,
                        },
                    ]} />
            </ParchmentCard>
        </AdminPage>
    )
}
