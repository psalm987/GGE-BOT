import { DownloadOutlined, FilterOutlined, ReloadOutlined } from "@ant-design/icons"
import { Button, Drawer, Grid } from "antd"
import { useDeferredValue, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router"
import {
    LevelFilter, LogSearch, LogTerminal, TagFilter, TimeRangeFilter, activeFilters, facetsOf, filterLines, formatForDownload, messageOf, useLogText,
} from "@gge/ui"
import { useCurrentAccount } from "../current-account.tsx"
import { useLogFeed } from "../log-feed.ts"
import { readFocusLine, useLogFilters, writeLogParams } from "../log-params.ts"

export function Logs() {
    const { t } = useTranslation("client")
    const phone = !Grid.useBreakpoint().md
    const account = useCurrentAccount()
    const { filters: typed, set: update, type, clear } = useLogFilters()
    const focusLine = readFocusLine(useSearchParams()[0])
    const [drawerOpen, setDrawerOpen] = useState(false)

    const ids = useMemo(() => [account.id], [account.id])
    const filters = useMemo(() => ({ ...typed, accountIds: ids }), [typed, ids])
    const { lines, feed, bounds } = useLogFeed(filters, ids)
    const facets = useMemo(() => facetsOf(lines), [lines])

    const renderText = useLogText()
    const q = useDeferredValue(filters.q)
    const shown = useMemo(() => filterLines(lines, { ...filters, q }, renderText, bounds), [lines, filters, q, renderText, bounds])
    const total = lines.length
    const active = activeFilters({ ...filters, accountIds: [] })
    const inDrawer = active - (filters.q.trim() ? 1 : 0)
    const countText = t(feed.hasNextPage ? "logs.countMore" : "logs.count", { shown: shown.length, count: total })

    // Screen readers hear the count when a filter has taken effect, not after every live line.
    const filterKey = writeLogParams({ ...filters, q }).toString()
    const [announced, setAnnounced] = useState({ key: filterKey, text: "" })
    if (announced.key !== filterKey && !feed.isPlaceholderData && !feed.isPending)
        setAnnounced({ key: filterKey, text: countText })

    const refresh = () => void feed.refetch()
    function download() {
        const text = formatForDownload(shown, { renderText, accountName: () => account.name })
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }))
        const link = document.createElement("a")
        link.href = url
        link.download = `gge-bot-logs-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}.txt`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    const addTag = (tag: string) => {
        if (!filters.plugins.includes(tag))
            update({ plugins: [...filters.plugins, tag] })
    }

    const selectStyle = { flex: "1 1 200px", maxWidth: phone ? undefined : 300 }
    const tagFilter = <TagFilter value={filters.plugins} onChange={plugins => update({ plugins })} options={facets.plugins} style={selectStyle} />
    const levelFilter = <LevelFilter value={filters.levels[0] ?? null} onChange={level => update({ levels: level === null ? [] : [level] })} counts={facets.levels} block={phone} />
    // Keyed on whether a range is set, so clearing it from outside the control puts it back on Any time.
    const timeFilter = <TimeRangeFilter key={filters.range ? "set" : "none"} value={filters.range} onChange={range => update({ range })} style={{ flex: "1 1 200px", maxWidth: phone ? undefined : 360 }} />
    const count = <><span className="gge-count gge-logs-count">{countText}</span><span className="gge-sr-only" role="status">{announced.text}</span></>
    const refreshButton = (
        <Button icon={<ReloadOutlined />} loading={feed.isRefetching && !feed.isFetchingNextPage} onClick={refresh} aria-label={phone ? t("logs.refresh") : undefined}>
            {phone ? null : t("logs.refresh")}
        </Button>
    )
    const downloadButton = (
        <Button icon={<DownloadOutlined />} disabled={!shown.length} onClick={download} aria-label={phone ? t("logs.download") : undefined}>
            {phone ? null : t("logs.download")}
        </Button>
    )

    return (
        <>
            <div className="gge-logs-page">
                {phone ? (
                    <div className="gge-logs-toolbar">
                        <LogSearch value={filters.q} onChange={type} shortcut />
                        <div className="gge-logs-actions">
                            <Button icon={<FilterOutlined />} onClick={() => setDrawerOpen(true)} style={{ flex: 1 }}>
                                {inDrawer ? t("logs.filtersCount", { count: inDrawer }) : t("logs.filters")}
                            </Button>
                            {refreshButton}
                            {downloadButton}
                        </div>
                        {count}
                        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="bottom" size="auto" title={t("logs.filters")}
                            footer={
                                <div className="gge-logs-actions">
                                    <Button onClick={clear} disabled={!active}>{t("log.clearFilters", { ns: "ui" })}</Button>
                                    <Button type="primary" style={{ flex: 1 }} onClick={() => setDrawerOpen(false)}>{t("logs.showLines", { count: shown.length })}</Button>
                                </div>
                            }>
                            <div style={{ display: "grid", gap: 16 }}>
                                {levelFilter}
                                {tagFilter}
                                {timeFilter}
                            </div>
                        </Drawer>
                    </div>
                ) : (
                    <div className="gge-logs-toolbar">
                        <div className="gge-logs-filters">
                            <LogSearch value={filters.q} onChange={type} shortcut style={{ flex: "1 1 240px", maxWidth: 360 }} />
                            {tagFilter}
                            {timeFilter}
                            {levelFilter}
                        </div>
                        <div className="gge-logs-actions">
                            {count}
                            {active > 0 && <Button type="link" onClick={clear}>{t("log.clearFilters", { ns: "ui" })}</Button>}
                            <span style={{ flex: 1 }} />
                            {refreshButton}
                            {downloadButton}
                        </div>
                    </div>
                )}
                <LogTerminal style={{ flex: 1, minHeight: 320 }} lines={shown} renderText={renderText}
                    loading={feed.isPending} error={feed.isError ? messageOf(feed.error) : null} onRetry={refresh}
                    hasOlder={feed.hasNextPage} loadingOlder={feed.isFetchingNextPage} onLoadOlder={() => void feed.fetchNextPage()}
                    filtered={active > 0} onClearFilters={clear} highlight={q}
                    onTagClick={addTag}
                    followKey={filterKey} focusLine={focusLine} />
            </div>
        </>
    )
}
