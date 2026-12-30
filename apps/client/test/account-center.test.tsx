import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { App, Grid } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { StaticRouter } from "react-router"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { PublicAccount } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import ui from "../../../packages/i18n/catalogs/en/ui.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { orpc } from "../src/api.ts"
import { AccountCenterShell } from "../src/components/AccountCenterShell.tsx"
import { FiguresPill } from "../src/components/FiguresPill.tsx"
import { figuresOf } from "../src/dashboard-model.ts"
import { Dashboard } from "../src/pages/Dashboard.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, ui } })

const account = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id, name, serverId: 7, desiredState: "running", entitled: true, externalEvent: false, isTwin: false, sleepingUntil: null, plugins: {},
    status: { actualState: "running", heartbeatAt: new Date("2026-12-08T10:00:00Z"), lastError: null, resources: { attackDailyCount: 100 } },
    ...over,
}) as unknown as PublicAccount

const ash = account("a1", "Ash")
const bea = account("b2", "Bea", { status: { actualState: "stopped", heartbeatAt: null, lastError: null, resources: { attackDailyCount: 12 } }, desiredState: "stopped" })

const render = (node: React.ReactNode, accounts: PublicAccount[] = [ash, bea]) => {
    const queries = new QueryClient()
    queries.setQueryData(orpc.auth.me.queryKey(), { id: "u1", username: "demo", role: "user", email: "d@x.test", emailVerified: true, accountLimit: 8, locale: null, termsAccepted: true } as never)
    queries.setQueryData(orpc.accounts.list.queryKey(), accounts)
    queries.setQueryData(orpc.servers.list.queryKey(), [{ id: 7, label: "India 1" }])
    queries.setQueryData(orpc.billing.config.queryKey(), { billingLive: false, needsLicences: false, onlinePayments: false, priceMinor: null, currency: null, points: 1, pointsCost: 0 })
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><QueryClientProvider client={queries}><App><StaticRouter location="/">{node}</StaticRouter></App></QueryClientProvider></I18nextProvider>,
    )
}

const screen = (breakpoints: Record<string, boolean>) => vi.spyOn(Grid, "useBreakpoint").mockReturnValue(breakpoints)
const remember = (id: string | null) => Object.assign(globalThis, { localStorage: { getItem: () => id, setItem() {} } })

beforeEach(() => remember("a1"))
afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(globalThis, "localStorage") })

describe("the account center shell on a desktop", () => {
    const markup = () => { screen({ xs: true, sm: true, md: true, lg: true, xl: true }); return render(<AccountCenterShell><p>the cards</p></AccountCenterShell>) }

    test("has one header with the brand and the tabs, and no sidebar", () => {
        const html = markup()
        expect(html.match(/<header\b/g)).toHaveLength(1)
        const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
        expect(header).toContain("NeiseBot")
        expect(header).toContain("Account center")
        expect(header).toContain('role="tablist"')
        expect(header).toMatch(/role="tab"[^>]*>.*Accounts/)
        expect(header).toMatch(/Settings/)
        expect(header).not.toContain(">Licences<")
        expect(html).not.toContain("ant-layout-sider")
        expect(html).not.toContain("Modules")
        expect(html).toContain("the cards")
    })

    test("has the Command Center button, which is on while an account has been opened, and the account switcher", () => {
        const header = markup()
        expect(header).toMatch(/<button[^>]*>(?:(?!<\/button>).)*Command Center/)
        expect(header).not.toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Command Center/)
        expect(header).toContain('aria-label="Switch account"')
        expect(header).toContain("Ash · Running")
    })

    test("disables the Command Center button until an account has been opened", () => {
        remember(null)
        expect(markup()).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Command Center/)
    })
})

describe("the account center shell on a phone", () => {
    test("moves the tabs to a second row and leaves the switcher to the account menu", () => {
        screen({ xs: true })
        const html = render(<AccountCenterShell><p>the cards</p></AccountCenterShell>)
        expect(html).toContain("gge-center-tabs-row")
        expect(html).not.toContain('aria-label="Switch account"')
        expect(html).not.toContain("ant-layout-sider")
        expect(html).toContain('aria-label="Open the command palette"')
    })
})

describe("the accounts page", () => {
    test("has a page head and the cards, and keeps the figures out of the body until the pill opens them", () => {
        screen({ xs: true, sm: true, md: true })
        const html = render(<Dashboard />)
        expect(html).toContain("Open an account to manage its tasks")
        expect(html).toContain("Add account")
        expect(html).toContain('href="/a/a1"')
        expect(html).not.toContain("Roster")
        expect(html).not.toContain("Top accounts")
        expect(html).not.toContain("Accounts online")
        expect(html).toContain("gge-figures-pill")
    })

    test("shows no pill without accounts", () => {
        screen({ xs: true, sm: true, md: true })
        expect(render(<Dashboard />, [])).not.toContain("gge-figures-pill")
    })
})

describe("the figures pill", () => {
    const pill = (figures: { running: number; attacks: number }) => {
        screen({ md: true })
        return render(<FiguresPill figures={figures}>{() => <p>drawer body</p>}</FiguresPill>)
    }

    test("says how many accounts run and how many attacks went out today, and is a button", () => {
        const html = pill({ running: 3, attacks: 1412 })
        expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"/)
        expect(html).toContain("Running 3 · Attacks today 1,412")
        expect(html).toContain("Account overview")
        expect(html).not.toContain("drawer body")
    })

    test("counts zero, one and many accounts", () => {
        expect(figuresOf([])).toEqual({ running: 0, attacks: 0 })
        expect(figuresOf([ash])).toEqual({ running: 1, attacks: 100 })
        expect(figuresOf([ash, bea, account("c3", "Cy", { status: null })])).toEqual({ running: 1, attacks: 112 })
    })
})
