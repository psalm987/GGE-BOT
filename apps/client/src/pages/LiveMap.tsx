import { Alert, Button, Segmented, Typography } from "antd"
import dayjs from "dayjs"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { FeedAction, PublicAccount, ReadBack } from "@gge/contracts"
import { MODULES } from "@gge/contracts"
import { Icon, ParchmentCard } from "@gge/ui"
import { feedLink, feedSentence } from "../action-feed.ts"
import { MarchRoute } from "../components/MarchRoute.tsx"
import { PluginStatusPill } from "../components/PluginPanels.tsx"
import {
    firstKingdom, kingdomMap, leadTime, mapKingdoms, marchClock, moduleCards, planSentence, threatPlans, whyOf, type MapMarch, type StationMode, type ThreatPlan,
} from "../live-map-model.ts"
import { countdown, marchesUnderWay } from "../live-view-model.ts"
import { moduleHref } from "../nav.ts"
import { ReportedAt, useNow } from "./LiveView.tsx"
import { MapBoard, MapLegend, MarchSwatch } from "./LiveMapBoard.tsx"
import { LiveReading } from "../components/LiveReading.tsx"
import "./module.css"
import "./live-map.css"

/** The live channel can bring several reports a second; the map takes the newest at most this often. */
const REDRAW_MS = 1000
/** How often the feed's "2 minutes ago" moves on. */
const FEED_TICK_MS = 15_000

/** `value`, changing at most once every `everyMs`, and always ending on the newest. */
function useThrottled<T>(value: T, everyMs: number) {
    const [shown, setShown] = useState(value)
    const shownAt = useRef(0)
    useEffect(() => {
        const wait = shownAt.current + everyMs - Date.now()
        const timer = setTimeout(() => {
            shownAt.current = Date.now()
            setShown(value)
        }, Math.max(0, wait))
        return () => clearTimeout(timer)
    }, [value, everyMs])
    return shown
}

function useKingdomName() {
    const { t } = useTranslation("client")
    return (kingdom: number) => t(`plugins.kingdom.${kingdom}`, { defaultValue: t("plugins.kingdom.other", { id: kingdom }) })
}

export function LiveMap() {
    return <LiveReading module="live-map">{(readBack, account) => <LiveMapView key={account.id} account={account} readBack={readBack} />}</LiveReading>
}

/** The map, the attacks on the account, the feed and the module cards, for an account the bot has read from the game. */
export function LiveMapView({ account, readBack: latest }: { account: PublicAccount; readBack: ReadBack }) {
    const { t, i18n } = useTranslation("client")
    const number = new Intl.NumberFormat(i18n.language)
    const kingdomName = useKingdomName()
    const readBack = useThrottled(latest, REDRAW_MS)
    const castles = account.status?.castles ?? []
    const running = account.status?.actualState === "running"
    const ticking = useNow(1000, running)
    const reportedAt = readBack.at
    const now = running ? ticking : reportedAt
    const marches = useMemo(() => marchesUnderWay(readBack, now), [readBack, now])
    const kingdoms = mapKingdoms(castles, marches)
    const [chosen, setChosen] = useState<number | null>(null)
    const kingdom = chosen !== null && kingdoms.includes(chosen) ? chosen : firstKingdom(kingdoms, marches)
    const station: StationMode = !running ? "stopped" : account.plugins.autoStation?.enabled ? "on" : "off"
    const plans = threatPlans(readBack.movements, account.status?.autoStation ?? null, station, castles, now)
    const attacked = new Set(marches.filter(m => m.side === "incoming").map(m => m.kingdom))
    const map = useMemo(() => kingdom === undefined ? null : kingdomMap(kingdom, castles, marches, readBack.seen), [kingdom, castles, marches, readBack.seen])
    const mapCard = useRef<HTMLDivElement>(null)
    return (
        <>
            <Typography.Paragraph type="secondary" className="gge-overview-note">
                <ReportedAt at={reportedAt} running={running} />
            </Typography.Paragraph>
            <ParchmentCard title={t("liveMap.map.title")}>
                {kingdom === undefined || !map ? (
                    <Typography.Text type="secondary">{t("liveMap.map.empty")}</Typography.Text>
                ) : (
                    <div className="gge-map-layout" ref={mapCard}>
                        {kingdoms.length > 1 && (
                            <Segmented<number> aria-label={t("liveMap.map.kingdom")} value={kingdom} onChange={setChosen} className="gge-map-kingdoms"
                                options={kingdoms.map(value => ({
                                    value,
                                    label: <span className="gge-map-kingdom">{kingdomName(value)}{attacked.has(value) && <span className="gge-map-alert" role="img" aria-label={t("liveMap.map.underAttack")} />}</span>,
                                }))} />
                        )}
                        <MapBoard key={kingdom} map={map} kingdom={kingdom} now={now} live={running}
                            label={t("liveMap.map.label", { kingdom: kingdomName(kingdom) })} />
                        <MapLegend map={map} />
                        <MarchList marches={map.marches} now={now} />
                        {readBack.movementCount > readBack.movements.length && (
                            <Typography.Paragraph type="secondary" className="gge-map-none">
                                {t("liveView.marches.shown", { shown: number.format(readBack.movements.length), count: number.format(readBack.movementCount) })}
                            </Typography.Paragraph>
                        )}
                    </div>
                )}
            </ParchmentCard>
            <ParchmentCard title={t("liveMap.threats.title")}>
                <Threats accountId={account.id} plans={plans} now={now} dryRun={account.status?.autoStation?.dryRun ?? false}
                    onShow={plan => { setChosen(plan.castle.kingdom); mapCard.current?.scrollIntoView({ block: "nearest" }) }} />
            </ParchmentCard>
            <ParchmentCard title={t("liveMap.feed.title")}>
                <ActionFeed accountId={account.id} actions={account.status?.actions ?? []} running={running} />
            </ParchmentCard>
            <ParchmentCard title={t("liveMap.modules.title")}>
                <Modules account={account} />
            </ParchmentCard>
        </>
    )
}

/** The kingdom's marches in words, soonest first, with each one's clock. */
function MarchList({ marches, now }: { marches: MapMarch[]; now: number }) {
    const { t, i18n } = useTranslation("client")
    const number = new Intl.NumberFormat(i18n.language)
    if (!marches.length) return <Typography.Paragraph type="secondary" className="gge-map-none">{t("liveMap.map.noMarches")}</Typography.Paragraph>
    const soonest = [...marches].sort((a, b) => a.arrivesAt - b.arrivesAt)
    return (
        <ul className="gge-map-marches" aria-label={t("liveMap.map.marches")}>
            {soonest.map(march => {
                const { until, time } = marchClock(march, now)
                return (
                    <li key={march.id} data-style={march.style}>
                        <span className="gge-map-march-kind"><MarchSwatch style={march.style} />{t(`liveMap.legend.${march.style}`)}</span>
                        <span className="gge-map-route">
                            <MarchRoute from={march.from} to={march.to} kingdom={march.kingdom} />
                            {march.sender && <span>{t("liveView.marches.sender", { sender: march.sender })}</span>}
                            {march.troops !== null && <span>{t("liveView.marches.troops", { formatted: number.format(march.troops) })}</span>}
                        </span>
                        <span className="gge-map-clock">{t(`liveView.marches.${until}`, { time })}</span>
                    </li>
                )
            })}
        </ul>
    )
}

/** Each threatened castle: the attacks on it with their landing times, what Auto Station does with its troops, and why. */
function Threats({ accountId, plans, now, dryRun, onShow }: { accountId: string; plans: ThreatPlan[]; now: number; dryRun: boolean; onShow: (plan: ThreatPlan) => void }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const kingdomName = useKingdomName()
    if (!plans.length) return <Typography.Text type="secondary">{t("liveMap.threats.none")}</Typography.Text>
    const clock = new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    const unit = (value: number, unit: string) => new Intl.NumberFormat(i18n.language, { style: "unit", unit, unitDisplay: "long" }).format(value)
    return (
        <>
            {dryRun && <Alert type="info" showIcon title={t("liveMap.threats.dryRun")} className="gge-map-dry" />}
            <ul className="gge-map-threats">
                {plans.map(plan => {
                    const { castle, attacks } = plan
                    const name = castle.name ?? `${castle.x}:${castle.y}`
                    const threat = plan.plan.kind === "station" ? plan.plan.threat : null
                    const why = threat && whyOf(threat)
                    const lead = threat?.leavesAt && threat.landsAt ? leadTime(threat.landsAt - threat.leavesAt) : null
                    const said = threat && planSentence(threat)
                    return (
                        <li key={`${castle.kingdom}:${castle.x}:${castle.y}`} className="gge-map-threat" data-plan={threat?.phase ?? plan.plan.kind}>
                            <div className="gge-map-threat-head">
                                <span className="gge-live-castle-name">{name}</span>
                                <span className="gge-live-place">{kingdomName(castle.kingdom)} · {castle.x}:{castle.y}</span>
                                <Button size="small" type="link" onClick={() => onShow(plan)}>{t("liveMap.threats.show")}</Button>
                            </div>
                            {attacks.length > 0 && (
                                <ul className="gge-map-attacks">
                                    {attacks.map(attack => (
                                        <li key={attack.id}>
                                            <span>{attack.sender ? t("liveMap.threats.attackBy", { sender: attack.sender }) : t("liveMap.threats.attack")}</span>
                                            <span className="gge-map-clock">{t("liveView.marches.landsIn", { time: marchClock(attack, now).time })}</span>
                                            <time dateTime={new Date(attack.arrivesAt).toISOString()} className="gge-live-place">{t("liveMap.threats.landsAt", { time: clock.format(attack.arrivesAt) })}</time>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {threat && said ? (
                                <>
                                    <p className="gge-map-plan">{tb(said.key, said.params)}</p>
                                    <p className="gge-map-why">{t(`liveMap.why.${why}`, {
                                        lead: lead ? unit(lead.value, lead.unit) : "", time: threat.landsAt ? countdown(threat.landsAt - now) : "",
                                    })}</p>
                                </>
                            ) : (
                                <p className="gge-map-why">
                                    {t(`liveMap.plan.${plan.plan.kind}`)} <Link to={moduleHref(accountId, MODULES.find(module => module.id === "alert-autostation")!)}>{t("liveMap.plan.settings")}</Link>
                                </p>
                            )}
                        </li>
                    )
                })}
            </ul>
        </>
    )
}

type FeedPart = "all" | "attacks" | "rest"

/** What the bot just did, newest first and in plain words, each entry linked to the log line that tells of it. A stopped bot's are its last. */
function ActionFeed({ accountId, actions, running }: { accountId: string; actions: readonly FeedAction[]; running: boolean }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const kingdomName = useKingdomName()
    const now = useNow(FEED_TICK_MS, true)
    const [chosen, setChosen] = useState<FeedPart>("all")
    const attacks = actions.filter(action => action.kind === "attackSent")
    const mixed = attacks.length > 0 && attacks.length < actions.length
    const part = mixed ? chosen : "all"
    const shown = part === "all" ? actions : part === "attacks" ? attacks : actions.filter(action => action.kind !== "attackSent")
    if (!actions.length) return <Typography.Text type="secondary">{t("liveMap.feed.empty")}</Typography.Text>
    const words = {
        t: (key: string, params?: Record<string, unknown>) => t(key, params ?? {}),
        tb: (key: string) => tb(key, { defaultValue: key }),
        has: (key: string) => i18n.exists(key, { ns: "client" }),
        kingdomName,
    }
    return (
        <>
            {!running && <Typography.Paragraph type="secondary" className="gge-map-feed-note">{t("liveMap.feed.stopped")}</Typography.Paragraph>}
            {mixed && (
                <Segmented<FeedPart> aria-label={t("liveMap.feed.filter")} value={part} onChange={setChosen} className="gge-map-feed-parts"
                    options={[{ value: "all", label: t("liveView.side.all") }, { value: "attacks", label: t("liveMap.feed.attacks") }, { value: "rest", label: t("liveMap.feed.rest") }]} />
            )}
            <ol className="gge-map-feed">
                {shown.map((action, i) => (
                    <li key={`${action.at}:${action.kind}:${i}`} data-kind={action.kind} data-dry={action.kind !== "refused" && action.dryRun ? "" : undefined}>
                        <span className="gge-map-feed-text">{feedSentence(action, words)}</span>
                        <span className="gge-map-feed-meta">
                            <time dateTime={new Date(action.at).toISOString()} title={dayjs(action.at).format("D MMM YYYY HH:mm:ss")}>{dayjs(action.at).from(Math.max(now, action.at))}</time>
                            <Link to={feedLink(accountId, action)}>{t(action.log ? "liveMap.feed.log" : "liveMap.feed.logs")}</Link>
                        </span>
                    </li>
                ))}
            </ol>
        </>
    )
}

/** A card for each module with a plugin at work, saying in the plugin's own words what it is doing. */
function Modules({ account }: { account: PublicAccount }) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    if (account.status?.actualState !== "running") return <Typography.Text type="secondary">{t("liveMap.modules.botStopped")}</Typography.Text>
    const cards = moduleCards(account.status.pluginStates, account.plugins)
    if (!cards.length) return <Typography.Text type="secondary">{t("liveMap.modules.none")}</Typography.Text>
    return (
        <ul className="gge-map-modules">
            {cards.map(({ module, plugins }) => (
                <li key={module.id} className="gge-map-module">
                    <Link to={moduleHref(account.id, module)} className="gge-map-module-head">
                        <Icon icon={module.icon} size={24} />
                        <span>{t(`modules.${module.id}.name`)}</span>
                    </Link>
                    <ul className="gge-map-module-plugins">
                        {plugins.map(({ key, report }) => (
                            <li key={key}>
                                <span className="gge-map-module-plugin">
                                    {plugins.length > 1 && <span>{tb(key, { defaultValue: key })}</span>}
                                    <PluginStatusPill state={report.state} />
                                </span>
                                {report.reasonKey && <span className="gge-map-module-reason">{tb(report.reasonKey, { ...report.params, defaultValue: report.reasonKey })}</span>}
                            </li>
                        ))}
                    </ul>
                </li>
            ))}
        </ul>
    )
}
