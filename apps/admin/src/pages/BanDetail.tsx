import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Collapse, Descriptions, Input, Spin, Table, Typography } from "antd"
import dayjs from "dayjs"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router"
import { BAN_NOTE_MAX, type BanReport } from "@gge/contracts"
import { CrestEmpty, LogTerminal, ParchmentCard, RunsPanel, messageOf, useLogText } from "@gge/ui"
import { orpc } from "../api.ts"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { AttackCount, BannedAccount, banLength, when } from "../components/ban-text.tsx"

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code
const unknownBan = (error: unknown) => codeOf(error) === "NOT_FOUND" || codeOf(error) === "BAD_REQUEST"

function Note({ ban }: { ban: BanReport }) {
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const { message } = App.useApp()
    const queryClient = useQueryClient()
    const saved = ban.note ?? ""
    const [note, setNote] = useState(saved)
    // Another admin's note replaces a draft nobody has changed, so an old one isn't saved over it.
    const [seen, setSeen] = useState(saved)
    if (seen !== saved) {
        setSeen(saved)
        if (note === seen)
            setNote(saved)
    }
    const save = useMutation(orpc.bans.setNote.mutationOptions({
        onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: orpc.bans.key() }); void message.success(t("bans.noteSaved")) },
        onError: error => void message.error(messageOf(error)),
    }))
    return (
        <ParchmentCard title={t("bans.note")}>
            <Input.TextArea aria-label={t("bans.note")} placeholder={t("bans.notePlaceholder")} rows={3} maxLength={BAN_NOTE_MAX} showCount value={note} onChange={e => setNote(e.target.value)} />
            <Button type="primary" style={{ marginTop: 24 }} loading={save.isPending} disabled={note.trim() === saved} onClick={() => save.mutate({ id: ban.id, note })}>{tc("action.save")}</Button>
        </ParchmentCard>
    )
}

function PluginOptions({ plugins }: { plugins: [string, Record<string, unknown>][] }) {
    const { t } = useTranslation("admin")
    return (
        <Collapse items={plugins.map(([key, options]) => ({
            key, label: key,
            children: Object.keys(options).length
                ? <Descriptions size="small" column={1} items={Object.entries(options).map(([name, value]) => ({ key: name, label: name, children: <Typography.Text code style={{ overflowWrap: "anywhere" }}>{JSON.stringify(value)}</Typography.Text> }))} />
                : t("bans.noOptions"),
        }))} />
    )
}

/** What was kept: the refusals, the plugins with their options, the runs and the log. */
function Evidence({ ban: { kind, snapshot, accountId, detectedAt } }: { ban: BanReport }) {
    const { t } = useTranslation("admin")
    const english = useLogText("en")
    const lines = useMemo(() => snapshot.logs.map((line, id) => ({ ...line, id, accountId, ts: new Date(line.ts), parts: Array.isArray(line.parts) ? line.parts : null })).reverse(), [snapshot, accountId])
    // The run that found the ban, or that the removal stopped, was saved before it ended.
    const runs = snapshot.runs.map(run => ({ ...run, startedAt: new Date(run.startedAt), endedAt: run.endedAt ? new Date(run.endedAt) : detectedAt, endReason: run.endedAt ? run.endReason : kind === "removed" ? "stopped" : "banned" })).reverse()
    const byName = (plugins: BanReport["snapshot"]["plugins"]) => Object.entries(plugins).sort(([a], [b]) => a.localeCompare(b))
    const off = byName(snapshot.offPlugins ?? {})
    return (
        <>
            <ParchmentCard title={kind === "removed" ? t("problems.title") : t("bans.refusals")}>
                {/* Nothing in the rows takes focus, so the scrolling box does. */}
                <div role="region" tabIndex={0} aria-label={kind === "removed" ? t("problems.title") : t("bans.refusals")} style={{ overflowX: "auto" }}>
                    <Table size="small" style={{ minWidth: 640 }} rowKey={p => `${p.hour}|${p.plugin}|${p.command}|${p.error}`} dataSource={[...snapshot.problems].reverse()} pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
                        locale={{ emptyText: t("problems.emptyHint") }}
                        columns={[
                            { title: t("bans.hour"), dataIndex: "hour", render: (hour: string) => dayjs(hour).format("D MMM HH:mm") },
                            { title: t("problems.plugin"), dataIndex: "plugin" },
                            { title: t("problems.request"), dataIndex: "command", render: (command: string) => <Typography.Text code>{command}</Typography.Text> },
                            { title: t("problems.error"), dataIndex: "error", render: (error: string) => <Typography.Text code>{error}</Typography.Text> },
                            { title: t("problems.refusals"), dataIndex: "count", align: "right" },
                        ]} />
                </div>
            </ParchmentCard>
            <ParchmentCard title={t("bans.pluginsTitle")}>
                <PluginOptions plugins={byName(snapshot.plugins)} />
            </ParchmentCard>
            {off.length > 0 && <ParchmentCard title={t("bans.offPlugins")}><PluginOptions plugins={off} /></ParchmentCard>}
            <ParchmentCard title={t("userAccounts.runs")}>
                <RunsPanel runs={runs} loading={false} />
            </ParchmentCard>
            <ParchmentCard title={t("userAccounts.logs")}>
                <LogTerminal saved style={{ height: 480 }} lines={lines} renderText={english} />
            </ParchmentCard>
        </>
    )
}

export function BanDetail() {
    const { t, i18n } = useTranslation("admin")
    const { t: te } = useTranslation("errors")
    const { t: tc } = useTranslation("common")
    const { id = "" } = useParams()
    const ban = useQuery(orpc.bans.get.queryOptions({ input: { id }, retry: (count, error) => !unknownBan(error) && codeOf(error) !== "UNAUTHORIZED" && count < 2 }))
    const b = ban.data
    const removed = b?.kind === "removed"
    const back = removed ? <Link to="/bans?kind=removed">{t("bans.removedTitle")}</Link> : <Link to="/bans">{t("bans.all")}</Link>
    if (ban.error && unknownBan(ban.error))
        return <AdminPage title={t("nav.bans")}><ParchmentCard><CrestEmpty title={te("BAN_NOT_FOUND")} hint={t("bans.noSuchHint")} action={back} /></ParchmentCard></AdminPage>

    const flags = Object.entries(b?.snapshot.humanize ?? {}).filter(([, on]) => on).map(([flag]) => flag)
    return (
        <AdminPage title={b ? removed ? b.account : t("bans.banOf", { name: b.account }) : t("nav.bans")} extra={back}>
            {ban.error && <QueryError error={ban.error} onRetry={() => void ban.refetch()} />}
            {ban.isPending && <Spin />}
            {b && (
                <div style={{ display: "grid", gap: 16, gridTemplateColumns: "minmax(0, 1fr)" }}>
                    {b.editedAt.length > 0 && <Alert type="warning" showIcon title={t("bans.edited", { when: b.editedAt.map(when).join(", ") })} />}
                    <ParchmentCard title={t("bans.summary")}>
                        <Descriptions column={{ xs: 1, md: 2 }} items={[
                            { key: "account", label: t("bans.account"), children: <BannedAccount ban={b} /> },
                            { key: "owner", label: t("accounts.owner"), children: <Link to={`/users/${b.ownerId}`}>{b.owner}</Link> },
                            { key: "server", label: tc("field.server"), children: b.snapshot.externalEvent ? `${b.serverLabel} (${t("bans.eventServer")})` : b.serverLabel },
                            ...removed ? [] : [{ key: "reason", label: t("bans.reason"), children: <Typography.Text code>{b.snapshot.reason}</Typography.Text> }],
                            { key: "played", label: t("bans.lastPlayed"), children: b.lastPlayedAt ? when(b.lastPlayedAt) : t("bans.unknown") },
                            { key: "found", label: removed ? t("bans.removedAt") : t("bans.found"), children: when(b.detectedAt) },
                            ...removed ? [] : [{ key: "until", label: t("bans.until"), children: b.bannedUntil ? `${when(b.bannedUntil)} (${banLength(i18n.language, b.detectedAt, b.bannedUntil)})` : t("bans.unknown") }],
                            { key: "attacks", label: t("bans.attacks"), children: <AttackCount attacks={b.attacks} /> },
                            { key: "proxy", label: t("accounts.proxy"), children: b.snapshot.proxy ? `${b.snapshot.proxy.label} (${b.snapshot.proxy.hostHint})` : tc("value.none") },
                            { key: "version", label: t("bans.version"), children: b.snapshot.runnerVersion },
                            ...removed ? [] : [{ key: "humanize", label: t("bans.humanize"), children: flags.length ? flags.join(", ") : tc("value.none") }],
                            ...b.snapshot.schedule === undefined ? [] : [{ key: "schedule", label: t("bans.schedule"), children: b.snapshot.schedule ? <Typography.Text code style={{ overflowWrap: "anywhere" }}>{JSON.stringify(b.snapshot.schedule)}</Typography.Text> : tc("value.none") }],
                            ...b.repeatedAt.length ? [{ key: "again", label: t("bans.foundAgain"), children: b.repeatedAt.map(when).join(", ") }] : [],
                        ]} />
                    </ParchmentCard>
                    <Note key={b.id} ban={b} />
                    <Evidence ban={b} />
                </div>
            )}
        </AdminPage>
    )
}
