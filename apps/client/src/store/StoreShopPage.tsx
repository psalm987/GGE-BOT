import { ReloadOutlined, SearchOutlined, SettingOutlined } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Empty, Grid, Input, Skeleton, Switch, Tabs } from "antd"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useSearchParams } from "react-router"
import { MODULES, type LocaleCode, type PluginCatalogEntry, type StoreItem, type StoreService, type StoreShop, type StoreShopId, type StoreTab } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { StartStop } from "../components/StartStop.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { ModuleView } from "../pages/Module.tsx"
import { optionValues } from "../plugin-values.ts"
import { BuyDialog, type BuyTarget } from "./BuyDialog.tsx"
import { agoText, spanText } from "./format.ts"
import { itemArt } from "./item-art.ts"
import { ItemCard } from "./ItemCard.tsx"
import { HireDialog, ServiceCard } from "./ServiceCard.tsx"
import { CurrencyPicture } from "./CurrencyPicture.tsx"
import { lookOfCurrency, useStoreArt, type ArtIndex } from "./store-art.ts"
import { activeTab, balanceOf, cardState, currencyName, matchesSearch, packageName, overseersHref, readsWithoutBot, sharedSince, unbuyable } from "./store-model.ts"
import { badgesOf, ruleOf, storePluginOf } from "./store-refill.ts"
import { useNow } from "./use-now.ts"
import "./store.css"

const READ_FRESH_MS = 60_000
const READ_KEPT_MS = 30 * 60_000

export function StoreShopPage({ shop }: { shop: StoreShopId }) {
    const { t, i18n } = useTranslation("client")
    const account = useCurrentAccount()
    const running = account.status?.actualState === "running"
    const readable = running || readsWithoutBot(shop)
    const [params, setParams] = useSearchParams()
    const [search, setSearch] = useState("")
    const [affordable, setAffordable] = useState(false)
    const [buying, setBuying] = useState<BuyTarget>()
    const [hiring, setHiring] = useState<StoreService>()
    const [settingsOpen, setSettingsOpen] = useState(false)
    const now = useNow()
    const phone = !Grid.useBreakpoint().md
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const plugin = storePluginOf(shop)
    const entry = catalog.data?.find(candidate => candidate.key === plugin)

    const names = useQuery({ ...orpc.store.names.queryOptions({ input: { locale: i18n.language as LocaleCode } }), staleTime: 60 * 60_000 })
    const art = useStoreArt()
    const read = useQuery({
        ...orpc.store.read.queryOptions({ input: { accountId: account.id, shop } }),
        enabled: readable, retry: false, refetchOnWindowFocus: false, staleTime: READ_FRESH_MS, gcTime: READ_KEPT_MS,
    })
    const settled = () => void queryClient.invalidateQueries({ queryKey: orpc.store.read.key() })

    const shopRead = read.data
    // A read from shared lists can't buy, so once the bot runs the page asks it for its own.
    const sharedWhileRunning = running && shopRead?.shared !== undefined
    const { refetch } = read
    useEffect(() => {
        if (sharedWhileRunning)
            void refetch()
    }, [sharedWhileRunning, refetch])
    const tabIds = shopRead?.tabs.map(entry => entry.id) ?? []
    const tab = activeTab(shopRead, params.get("tab"))
    const balances = account.status?.storeBalances
    const currency = shop === "kingsMarket" ? "rubies" : tab?.id
    const balance = balanceOf(currency, balances, tab)
    const blocked = unbuyable(tab, running)
    const number = new Intl.NumberFormat(i18n.language)
    const tabLabel = (id: string) => currencyName(names.data, id) ?? id

    const endsAt = shopRead?.endsAt
    const timeLeft = endsAt === undefined ? undefined : endsAt > now ? t("store.endsIn", { time: spanText(endsAt - now, i18n.language) }) : t("store.block.closed")
    const seenAt = sharedSince(shopRead)

    return (
        <div className="gge-store">
            {!running && (
                <Alert type="warning" showIcon className="gge-store-banner" action={<StartStop account={account} />}
                    title={seenAt === undefined ? t("store.stopped") : t("store.shared", { when: agoText(now - seenAt, i18n.language) })} />
            )}
            {running && read.isError && (
                <Alert type="error" showIcon className="gge-store-banner" title={messageOf(read.error)} action={<Button onClick={() => void read.refetch()}>{t("store.retry")}</Button>} />
            )}
            <div className="gge-store-head">
                {currency && <p className="gge-store-fig" aria-label={t("store.balance")}>
                    <CurrencyPicture look={lookOfCurrency(currency, art)} size={28} />
                    <span className="gge-store-balance">
                        {balance === undefined ? "—" : tab?.cap === undefined ? number.format(balance) : t("store.balanceOfCap", { balance, cap: tab.cap })}
                    </span>
                    {currencyName(names.data, currency) && <span className="gge-store-muted">{currencyName(names.data, currency)}</span>}
                    {balance === undefined && <span className="gge-sr-only">{t("store.balanceUnknown")}</span>}
                </p>}
                {timeLeft && <p className="gge-store-time">{timeLeft}</p>}
                {shop !== "kingsMarket" && tab && (
                    <div className="gge-store-controls">
                        <Input allowClear size="large" prefix={<SearchOutlined />} placeholder={t("store.search")} aria-label={t("store.search")} value={search} onChange={event => setSearch(event.target.value)} />
                        <label className="gge-store-switch"><Switch checked={affordable} onChange={setAffordable} /> {t("store.affordable")}</label>
                    </div>
                )}
                {entry && <Button size="large" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{t("store.auto.settings")}</Button>}
                <Button size="large" icon={<ReloadOutlined />} loading={read.isFetching} disabled={!readable} onClick={() => void read.refetch()}>{t("store.refresh")}</Button>
            </div>

            {shop === "kingsMarket" ? (
                <Services read={shopRead} loading={read.isLoading} balance={balance} running={running} onHire={setHiring} />
            ) : (
                <>
                    {tabIds.length > 1 && (
                        <Tabs className="gge-store-tabs" activeKey={tab?.id} onChange={id => setParams(id === tabIds[0] ? {} : { tab: id }, { replace: true })}
                            items={tabIds.map(id => ({ key: id, label: tabLabel(id) }))} />
                    )}
                    <Cards shop={shop} read={shopRead} tab={tab} loading={read.isLoading} running={running} blocked={blocked} balance={balance}
                        names={names.data} art={art} search={search} affordable={affordable} entry={entry} onBuy={setBuying} />
                </>
            )}
            {shop === "kingsMarket" && <p className="gge-store-automate"><Link to={overseersHref(account.id)}>{t("store.automate")}</Link></p>}
            {entry && (
                <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} size={phone ? "100%" : 720} destroyOnHidden title={t("store.auto.settings")}>
                    <ModuleView module={{ ...MODULES.find(module => module.id === "shops")!, plugins: [entry.key] }} />
                </Drawer>
            )}

            {buying && <BuyDialog accountId={account.id} target={buying} onSettled={settled} onClose={() => setBuying(undefined)} />}
            {hiring && <HireDialog accountId={account.id} service={hiring} balance={balance} blocked={unbuyable(hiring, running)} onSettled={settled} onClose={() => setHiring(undefined)} />}
        </div>
    )
}

type CardsProps = {
    shop: StoreShopId; read: StoreShop | undefined; tab: StoreTab | undefined; loading: boolean; running: boolean; blocked: ReturnType<typeof unbuyable>; balance: number | undefined
    names: Parameters<typeof packageName>[0]; art: ArtIndex; search: string; affordable: boolean
    /** The shop's buying plugin, whose settings say what the bot buys of each item on its own. */
    entry: PluginCatalogEntry | undefined
    onBuy: (target: BuyTarget) => void
}

function Cards({ shop, read, tab, loading, blocked, balance, names, art, search, affordable, entry, onBuy }: CardsProps) {
    const { t, i18n } = useTranslation("client")
    const account = useCurrentAccount()
    const options = useMemo(() => entry && optionValues(entry, account.plugins[entry.key]?.options), [entry, account.plugins])
    const number = new Intl.NumberFormat(i18n.language)
    const autoText = (item: StoreItem) => options && badgesOf(ruleOf(shop, options, item.pid, item.unit))
        .map(({ key, values }) => t(key, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, number.format(value)])))).join(" · ")
    const currencyLook = lookOfCurrency(tab?.id, art)
    const name = currencyName(names, tab?.id)
    const shown = useMemo(() => (tab?.items ?? []).flatMap(item => {
        const label = packageName(names, item.pid) ?? t("store.item.unnamed", { pid: item.pid })
        if (!matchesSearch(`${label} #${item.pid}`, search)) return []
        if (affordable && balance !== undefined && balance < item.price) return []
        return [{ item, label }]
    }), [tab, names, search, affordable, balance, t])

    if (loading) return <Skeleton active paragraph={{ rows: 6 }} />
    if (!read) return <Empty description={t("store.empty.notRead")} />
    if (read.reason) return <Empty description={t(`store.block.${read.reason}`)} />
    if (!tab || tab.items.length === 0) return <Empty description={t("store.empty.none")} />
    return (
        <>
            {blocked && blocked !== "stopped" && <Alert type="info" showIcon className="gge-store-banner" title={t(`store.block.${blocked}`)} />}
            {shown.length === 0 && <Empty description={t("store.empty.noMatch")} />}
            <ul className="gge-store-grid">
                {shown.map(({ item, label }) => {
                    const look = { ...itemArt({ pid: item.pid, name: label, price: item.price, shop, currency: tab.id }), picture: art.packageArt(item.pid) }
                    return (
                        <li key={item.pid}>
                            <ItemCard item={item} name={label} art={look} currencyName={name} currencyLook={currencyLook} state={cardState(item, balance, blocked)}
                                auto={autoText(item) || undefined} onOpen={() => onBuy({ shop, tab: tab.id, item, name: label, art: look, currencyName: name, currencyLook, balance, blocked })} />
                        </li>
                    )
                })}
            </ul>
        </>
    )
}

function Services({ read, loading, balance, running, onHire }: { read: StoreShop | undefined; loading: boolean; balance: number | undefined; running: boolean; onHire: (service: StoreService) => void }) {
    const { t } = useTranslation("client")
    if (loading) return <Skeleton active paragraph={{ rows: 6 }} />
    if (!read) return <Empty description={t("store.empty.notRead")} />
    return (
        <ul className="gge-store-services">
            {read.services.map(service => (
                <li key={service.service}><ServiceCard service={service} balance={balance} blocked={unbuyable(service, running)} onOpen={() => onHire(service)} /></li>
            ))}
        </ul>
    )
}
