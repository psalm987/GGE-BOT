import { ReloadOutlined, SearchOutlined } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Empty, Input, Skeleton, Switch, Tabs } from "antd"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useSearchParams } from "react-router"
import type { LocaleCode, StoreService, StoreShop, StoreShopId, StoreTab } from "@gge/contracts"
import { Icon, messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { StartStop } from "../components/StartStop.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { BuyDialog, type BuyTarget } from "./BuyDialog.tsx"
import { spanText } from "./format.ts"
import { itemArt } from "./item-art.ts"
import { ItemCard } from "./ItemCard.tsx"
import { HireDialog, ServiceCard } from "./ServiceCard.tsx"
import {
    automationHref, balanceOf, cardState, currencyName, currencyOf, iconOfCurrency, matchesSearch, packageName, tabsOfShop, unbuyable,
} from "./store-model.ts"
import { useNow } from "./use-now.ts"
import "./store.css"

const READ_FRESH_MS = 60_000
const READ_KEPT_MS = 30 * 60_000

export function StoreShopPage({ shop }: { shop: StoreShopId }) {
    const { t, i18n } = useTranslation("client")
    const account = useCurrentAccount()
    const running = account.status?.actualState === "running"
    const [params, setParams] = useSearchParams()
    const [search, setSearch] = useState("")
    const [affordable, setAffordable] = useState(false)
    const [buying, setBuying] = useState<BuyTarget>()
    const [hiring, setHiring] = useState<StoreService>()
    const now = useNow()

    const names = useQuery({ ...orpc.store.names.queryOptions({ input: { locale: i18n.language as LocaleCode } }), staleTime: 60 * 60_000 })
    const read = useQuery({
        ...orpc.store.read.queryOptions({ input: { accountId: account.id, shop } }),
        enabled: running, retry: false, refetchOnWindowFocus: false, staleTime: READ_FRESH_MS, gcTime: READ_KEPT_MS,
    })
    const settled = () => void queryClient.invalidateQueries({ queryKey: orpc.store.read.key() })

    const shopRead = read.data
    const tabIds = tabsOfShop(shop, shopRead)
    const wanted = params.get("tab")
    const activeId = tabIds.find(id => id === wanted) ?? tabIds[0]
    const tab = shopRead?.tabs.find(entry => entry.id === activeId)
    const balances = account.status?.storeBalances
    const currency = shop === "kingsMarket" ? "rubies" as const : activeId ? currencyOf(shop, activeId, tab) : undefined
    const balance = balanceOf(currency, balances, tab)
    const blocked = unbuyable(tab, running)
    const number = new Intl.NumberFormat(i18n.language)
    const tabLabel = (id: string) => currencyName(names.data, currencyOf(shop, id, shopRead?.tabs.find(entry => entry.id === id))) ?? t(`store.tab.${id}`)

    const timeLeft = tab?.endsAt === undefined ? undefined : tab.endsAt > now ? t("store.endsIn", { time: spanText(tab.endsAt - now, i18n.language) }) : t("store.block.closed")

    return (
        <div className="gge-store">
            {!running && (
                <Alert type="warning" showIcon className="gge-store-banner" title={t("store.stopped")} action={<StartStop account={account} />} />
            )}
            {running && read.isError && (
                <Alert type="error" showIcon className="gge-store-banner" title={messageOf(read.error)} action={<Button onClick={() => void read.refetch()}>{t("store.retry")}</Button>} />
            )}
            <div className="gge-store-head">
                <p className="gge-store-fig" aria-label={t("store.balance")}>
                    <Icon icon={iconOfCurrency(currency)} size={28} />
                    <span className="gge-store-balance">
                        {balance === undefined ? "—" : tab?.cap === undefined ? number.format(balance) : t("store.balanceOfCap", { balance, cap: tab.cap })}
                    </span>
                    {currencyName(names.data, currency) && <span className="gge-store-muted">{currencyName(names.data, currency)}</span>}
                    {balance === undefined && <span className="gge-sr-only">{t("store.balanceUnknown")}</span>}
                </p>
                {timeLeft && <p className="gge-store-time">{timeLeft}</p>}
                {shop !== "kingsMarket" && (
                    <div className="gge-store-controls">
                        <Input allowClear size="large" prefix={<SearchOutlined />} placeholder={t("store.search")} aria-label={t("store.search")} value={search} onChange={event => setSearch(event.target.value)} />
                        <label className="gge-store-switch"><Switch checked={affordable} onChange={setAffordable} /> {t("store.affordable")}</label>
                    </div>
                )}
                <Button size="large" icon={<ReloadOutlined />} loading={read.isFetching} disabled={!running} onClick={() => void read.refetch()}>{t("store.refresh")}</Button>
            </div>

            {shop === "kingsMarket" ? (
                <Services read={shopRead} loading={running && read.isPending} balance={balance} running={running} onHire={setHiring} />
            ) : (
                <>
                    {tabIds.length > 1 && (
                        <Tabs className="gge-store-tabs" activeKey={activeId} onChange={id => setParams(id === tabIds[0] ? {} : { tab: id }, { replace: true })}
                            items={tabIds.map(id => ({ key: id, label: tabLabel(id) }))} />
                    )}
                    <Cards shop={shop} tabId={activeId!} tab={tab} loading={running && read.isPending} running={running} blocked={blocked} balance={balance} currency={currency}
                        names={names.data} search={search} affordable={affordable} onBuy={setBuying} />
                </>
            )}
            <p className="gge-store-automate"><Link to={automationHref(account.id, shop)}>{t("store.automate")}</Link></p>

            {buying && <BuyDialog accountId={account.id} target={buying} onSettled={settled} onClose={() => setBuying(undefined)} />}
            {hiring && <HireDialog accountId={account.id} service={hiring} balance={balance} blocked={unbuyable(hiring, running)} onSettled={settled} onClose={() => setHiring(undefined)} />}
        </div>
    )
}

type CardsProps = {
    shop: StoreShopId; tabId: string; tab: StoreTab | undefined; loading: boolean; running: boolean; blocked: ReturnType<typeof unbuyable>; balance: number | undefined
    currency: ReturnType<typeof currencyOf>; names: Parameters<typeof packageName>[0]; search: string; affordable: boolean; onBuy: (target: BuyTarget) => void
}

function Cards({ shop, tabId, tab, loading, blocked, balance, currency, names, search, affordable, onBuy }: CardsProps) {
    const { t } = useTranslation("client")
    const icon = iconOfCurrency(currency)
    const name = currencyName(names, currency)
    const shown = useMemo(() => (tab?.items ?? []).flatMap(item => {
        const label = packageName(names, item.pid) ?? t("store.item.unnamed", { pid: item.pid })
        if (!matchesSearch(`${label} #${item.pid}`, search)) return []
        if (affordable && balance !== undefined && balance < item.price) return []
        return [{ item, label }]
    }), [tab, names, search, affordable, balance, t])

    if (loading) return <Skeleton active paragraph={{ rows: 6 }} />
    if (!tab) return <Empty description={t("store.empty.notRead")} />
    const listing = tab.items.length === 0 ? t(tab.listing === "unknown" ? "store.listing.unknown" : "store.empty.none") : undefined
    return (
        <>
            {blocked && blocked !== "stopped" && <Alert type="info" showIcon className="gge-store-banner" title={t(`store.block.${blocked}`)} />}
            {tab.items.length > 0 && tab.listing === "partial" && <p className="gge-store-muted">{t("store.listing.partial")}</p>}
            {listing && <Empty description={listing} />}
            {tab.items.length > 0 && shown.length === 0 && <Empty description={t("store.empty.noMatch")} />}
            <ul className="gge-store-grid">
                {shown.map(({ item, label }) => {
                    const art = itemArt({ pid: item.pid, name: label, price: item.price, shop, tab: tabId, currency: tab.currency })
                    return (
                        <li key={item.pid}>
                            <ItemCard item={item} name={label} art={art} currencyName={name} currencyIcon={icon} state={cardState(item, balance, blocked)}
                                onOpen={() => onBuy({ shop, tab: tabId, item, name: label, art, currencyName: name, currencyIcon: icon, balance, blocked })} />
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
