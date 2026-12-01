import { Alert, Tag } from "antd"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import type { OverseerHistoryEntry, OverseerServiceId, OverseersStatus } from "@gge/contracts"
import { ParchmentCard } from "@gge/ui"
import { durationParts, newestFirst, overseerRows, spentToday, type DurationPart, type OverseerRow } from "../overseers-model.ts"
import "./overseers.css"

const HISTORY_SHOWN = 10
const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1)
const nameKey = (id: OverseerServiceId) => `overseerName${capital(id)}`
const reasonKey = (reason: string) => `overseerReason${capital(reason)}`

function useMinute() {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000)
        return () => clearInterval(timer)
    }, [])
    return now
}

export function OverseersCard({ status, savedOn }: { status: OverseersStatus | null; savedOn: (id: OverseerServiceId) => boolean }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const now = useMinute()
    const number = new Intl.NumberFormat(i18n.language)
    const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" })
    const unitFormat = (unit: DurationPart["unit"]) => new Intl.NumberFormat(i18n.language, { style: "unit", unit, unitDisplay: "narrow" })
    const span = (ms: number) => durationParts(ms).map(part => unitFormat(part.unit).format(part.value)).join(" ")
    const rows = overseerRows(status, savedOn, now)
    const at = (time: number | null) => time === null ? t("overseers.never") : when.format(time)
    const priceText = (price: number, discount: number | null) =>
        `${t("overseers.price", { price: number.format(price) })}${discount ? ` (${t("overseers.sale", { percent: number.format(discount) })})` : ""}`

    const left = (row: OverseerRow) => row.left.kind === "running" ? t("overseers.left.running", { time: span(row.left.ms) })
        : row.left.kind === "out" ? t("overseers.left.out") : t("overseers.left.unknown")
    const offer = (row: OverseerRow) => !row.offer ? t("overseers.offer.none")
        : row.offer.seconds ? t("overseers.offer.for", { price: priceText(row.offer.price, row.offer.discount), time: span(row.offer.seconds * 1000) })
        : priceText(row.offer.price, row.offer.discount)
    const result = (entry: OverseerHistoryEntry) =>
        `${t(`overseers.outcome.${entry.outcome}`)}${entry.reason ? `: ${tb(reasonKey(entry.reason))}` : ""}`
    const last = (row: OverseerRow) => row.last ? `${result(row.last)} (${when.format(row.last.at)})` : row.enabled && row.notDue ? tb(reasonKey("notDue")) : t("overseers.last.none")

    return (
        <ParchmentCard title={t("overseers.card.title")}>
            {status?.logOnly !== false && <Alert type="warning" showIcon title={t("overseers.card.logOnly")} style={{ marginBottom: 16 }} />}
            {status && !status.master && <Alert type="info" showIcon title={t("overseers.card.masterOff")} style={{ marginBottom: 16 }} />}
            <table className="gge-ovs-table">
                <caption className="gge-ovs-caption">{t("overseers.card.caption")}</caption>
                <thead>
                    <tr>
                        <th scope="col">{t("overseers.col.service")}</th>
                        <th scope="col">{t("overseers.col.auto")}</th>
                        <th scope="col">{t("overseers.col.left")}</th>
                        <th scope="col">{t("overseers.col.offer")}</th>
                        <th scope="col">{t("overseers.col.last")}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(row => (
                        <tr key={row.id} data-category={row.category}>
                            <th scope="row">{tb(nameKey(row.id))}</th>
                            <td data-label={t("overseers.col.auto")}><Tag color={row.enabled ? "green" : undefined} style={{ marginInlineEnd: 0 }}>{t(row.enabled ? "overseers.state.on" : "overseers.state.off")}</Tag></td>
                            <td data-label={t("overseers.col.left")}>{left(row)}</td>
                            <td data-label={t("overseers.col.offer")}>{offer(row)}</td>
                            <td data-label={t("overseers.col.last")}>{last(row)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <dl className="gge-ovs-summary">
                <div><dt>{t("overseers.summary.lastCheck")}</dt><dd>{at(status?.checkedAt ?? null)}</dd></div>
                <div><dt>{t("overseers.summary.nextCheck")}</dt><dd>{at(status?.nextCheckAt ?? null)}</dd></div>
                <div><dt>{t("overseers.summary.lastBought")}</dt><dd>{at(status?.lastBoughtAt ?? null)}</dd></div>
                <div><dt>{t("overseers.summary.spent")}</dt><dd>{t("overseers.summary.spentOf", { spent: number.format(spentToday(status, now)), limit: number.format(status?.dailyRubies ?? 0) })}</dd></div>
            </dl>
            <h3 className="gge-display gge-live-kingdom-name">{t("overseers.history.title")}</h3>
            {!status?.history.length ? <p className="gge-ovs-empty">{t("overseers.history.empty")}</p> : (
                <table className="gge-ovs-table gge-ovs-history">
                    <thead>
                        <tr>
                            <th scope="col">{t("overseers.history.when")}</th>
                            <th scope="col">{t("overseers.col.service")}</th>
                            <th scope="col">{t("overseers.history.result")}</th>
                            <th scope="col" className="gge-num">{t("overseers.history.rubies")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {newestFirst(status.history, HISTORY_SHOWN).map(entry => (
                            <tr key={`${entry.at}-${entry.id}-${entry.outcome}`}>
                                <td data-label={t("overseers.history.when")}>{when.format(entry.at)}</td>
                                <th scope="row">{tb(nameKey(entry.id))}</th>
                                <td data-label={t("overseers.history.result")}>{result(entry)}</td>
                                <td data-label={t("overseers.history.rubies")} className="gge-num">{entry.price === null ? "—" : priceText(entry.price, entry.discount)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </ParchmentCard>
    )
}
