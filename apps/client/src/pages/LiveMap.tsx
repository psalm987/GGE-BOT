import { CaretRightFilled } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Segmented, Skeleton, Typography } from "antd"
import dayjs from "dayjs"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { FeedAction, ModuleDef, PublicAccount, ReadBack } from "@gge/contracts"
import { CrestEmpty, Icon, ParchmentCard } from "@gge/ui"
import { useSetDesiredState } from "../account-state.ts"
import { feedLink, feedSentence } from "../action-feed.ts"
import { orpc } from "../api.ts"
import { MarchRoute } from "../components/MarchRoute.tsx"
import { PluginStatusPill } from "../components/PluginPanels.tsx"
import {
    firstKingdom, kingdomMap, leadTime, mapKingdoms, marchClock, moduleCards, planSentence, threatPlans, whyOf, type MapMarch, type StationMode, type ThreatPlan,
} from "../live-map-model.ts"
import { countdown, marchesUnderWay } from "../live-view-model.ts"
import { pollInterval, useRealtimeState } from "../realtime.ts"
import { ReportedAt, useNow } from "./LiveView.tsx"
import { MapBoard, MapLegend, MarchSwatch } from "./LiveMapBoard.tsx"
import { ModuleHead, useAccountChoice } from "../components/AccountPicker.tsx"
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

/** A drawing of what the bot is doing for one account: its castles and marches on a map of each kingdom, the attacks on it with Auto Station's plan, what the bot just did, and what each module is doing. */
export function LiveMap({ module }: { module: ModuleDef }) {
    const { t } = useTranslation("client")
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), refetchInterval: pollInterval(useRealtimeState()) })
    const { account, choose } = useAccountChoice(accounts.data)
    const start = useSetDesiredState()

    if (accounts.isPending) return <Skeleton active paragraph={{ rows: 8 }} />
    const readBack = account?.status?.readBack ?? null
    const wanted = account?.desiredState === "running"
    return (
        <div className="gge-module">
            <ModuleHead module={module} accounts={accounts.data ?? []} account={account} onPick={choose} />
            {!account && (
                <Alert type="info" showIcon title={t("module.noAccounts")} action={<Link to="/?add=1"><Button size="small">{t("module.addAccount")}</Button></Link>} />
            )}
            {account && !readBack && (
                <CrestEmpty
                    title={t("overview.emptyTitle")}
                    hint={wanted ? t("overview.emptyStarting") : account.entitled ? t("overview.emptyStopped") : t("overview.emptyLimit")}
                    action={!wanted && account.entitled && (
                        <Button type="primary" icon={<CaretRightFilled />} loading={start.isPending} onClick={() => start.mutate({ ids: [account.id], state: "running" })}>{t("overview.start")}</Button>
                    )} />
            )}
            {account && readBack && <LiveMapView key={account.id} account={account} readBack={readBack} />}
        </div>
    )
}

/** The map, the attacks on the account, the feed and the module cards, for an account the bot has read from the game. */
export function LiveMapView({ account, readBack: latest }: { account: PublicAccount; readBack: ReadBack }) {
    const { t } = useTranslation("client")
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
    const map = useMemo(() => kingdom === undefined ? null : kingdomMap(kingdom, castles, marches), [kingdom, castles, marches])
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
                        <MapBoard key={kingdom} map={map} now={now} live={running}
                            label={t("liveMap.map.label", { kingdom: kingdomName(kingdom) })} />
                        <MapLegend />
                        <MarchList marches={map.marches} now={now} />
                    </div>
                )}
            </ParchmentCard>
            <ParchmentCard title={t("liveMap.threats.title")}>
                <Threats plans={plans} now={now} dryRun={account.status?.autoStation?.dryRun ?? false}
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
    const { t } = useTranslation("client")
    if (!marches.length) return <Typography.Paragraph type="secondary" className="gge-map-none">{t("liveMap.map.noMarches")}</Typography.Paragraph>
    const soonest = [...marches].sort((a, b) => a.arrivesAt - b.arrivesAt)
    return (
        <ul className="gge-map-marches" aria-label={t("liveMap.map.marches")}>
            {soonest.map(march => {
                const { until, time } = marchClock(march, now)
                return (
                    <li key={march.id} data-style={march.style}>
                        <span className="gge-map-march-kind"><MarchSwatch style={march.style} />{t(`liveMap.legend.${march.style}`)}</span>
                        <MarchRoute className="gge-map-route" from={march.from} to={march.to} />
                        <span className="gge-map-clock">{t(`liveView.marches.${until}`, { time })}</span>
                    </li>
                )
            })}
        </ul>
    )
}

/** Each threatened castle: the attacks on it with their landing times, what Auto Station does with its troops, and why. */
function Threats({ plans, now, dryRun, onShow }: { plans: ThreatPlan[]; now: number; dryRun: boolean; onShow: (plan: ThreatPlan) => void }) {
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
                                    {t(`liveMap.plan.${plan.plan.kind}`)} <Link to="/m/alert-autostation">{t("liveMap.plan.settings")}</Link>
                                </p>
                            )}
                        </li>
                    )
                })}
            </ul>
        </>
    )
}

/** What the bot just did, newest first and in plain words, each entry linked to the log line that tells of it. A stopped bot's are its last. */
function ActionFeed({ accountId, actions, running }: { accountId: string; actions: readonly FeedAction[]; running: boolean }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const kingdomName = useKingdomName()
    const now = useNow(FEED_TICK_MS, true)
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
            <ol className="gge-map-feed">
                {actions.map((action, i) => (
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
                    <Link to={`/m/${module.id}?account=${account.id}`} className="gge-map-module-head">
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
