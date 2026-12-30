import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { MemoryRouter } from "react-router"
import { describe, expect, test, vi } from "vitest"
import type { PublicAccount } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import ui from "../../../packages/i18n/catalogs/en/ui.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { AccountCard } from "../src/components/AccountCard.tsx"
import { accountCardModel } from "../src/dashboard-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, ui } })

const account = (over: Record<string, unknown> = {}) => ({
    id: "a1", name: "Ash", serverId: 7, desiredState: "running", entitled: true, licence: null, externalEvent: false, isTwin: false, sleepingUntil: null,
    plugins: { attackCastleLords: { enabled: true }, feast: { enabled: true } },
    status: { actualState: "running", heartbeatAt: new Date("2026-12-08T10:00:00Z"), lastError: null, resources: { attackDailyCount: 1234 } },
    ...over,
}) as unknown as PublicAccount

const html = (a: PublicAccount, { selected = false, needsLicences = false, twinned = new Set<string>() } = {}) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter>
                <AccountCard account={a} model={accountCardModel(a, twinned)} serverLabel="India 1" cantRunHint="Upgrade your plan" needsLicences={needsLicences} selected={selected}
                    actions={{ onSelect() {}, onStart() {}, onStop() {}, onEdit() {}, onTwin() {}, onRemove() {}, onLicence() {} }} />
            </MemoryRouter>
        </QueryClientProvider>
    </I18nextProvider>,
)

describe("an account card", () => {
    test("a running account names its server, shows its figures and offers Stop", () => {
        const markup = html(account())
        expect(markup).toContain("India 1")
        expect(markup).toContain("Running")
        expect(markup).toMatch(/Attacks today<\/dt><dd>1,234</)
        expect(markup).toMatch(/Plugins<\/dt><dd>2</)
        expect(markup).toContain('aria-label="Stop Ash"')
        expect(markup).not.toContain('aria-label="Start Ash"')
    })

    test("a stopped account that never reported shows dashes and offers Start", () => {
        const markup = html(account({ desiredState: "stopped", status: null }))
        expect(markup).toContain('aria-label="Start Ash"')
        expect(markup).not.toMatch(/\sdisabled(=|\s|>)/)
        expect(markup).toMatch(/Attacks today<\/dt><dd>—</)
    })

    test("an account over the plan shows the tag instead of a status, and can't start", () => {
        const markup = html(account({ entitled: false, desiredState: "stopped" }))
        expect(markup).toContain("Over plan limit")
        expect(markup).not.toContain("Stopped")
        expect(markup).toMatch(/<button aria-label="Start Ash"[^>]*disabled=""/)
    })

    test("while billing is off, an account says nothing of licences, even when it holds one", () => {
        for (const over of [{}, { entitled: false }, { licence: { waiting: true } }, { licence: { waiting: false, endsAt: new Date("2027-01-20T12:00:00Z"), isTrial: false } }])
            expect(html(account(over))).not.toMatch(/licence|trial|Runs until/i)
    })

    test("with licences needed, it says how long the account runs, and what to do when it can't", () => {
        const card = (over: Record<string, unknown>) => html(account(over), { needsLicences: true })
        expect(card({ licence: { waiting: true } })).toContain("Starts at the first sign-in")
        expect(card({ licence: { waiting: false, endsAt: new Date("2027-01-20T12:00:00Z"), isTrial: false } })).toMatch(/Runs until [^<]*Jan/)
        expect(card({ licence: { waiting: false, endsAt: new Date("2027-01-20T12:00:00Z"), isTrial: true } })).toMatch(/Free trial until [^<]*Jan/)
        const without = card({ entitled: false, desiredState: "stopped" })
        expect(without).toContain("No licence")
        expect(without).toContain('aria-label="Use a licence on Ash"')
        expect(without).not.toContain('aria-label="Start Ash"')
    })

    test("an account that needs attention gets the amber edge, and one that doesn't does not", () => {
        const failing = account({ status: { actualState: "error", heartbeatAt: null, lastError: "boom", resources: null } })
        expect(html(failing)).toContain("data-attention")
        expect(html(account())).not.toContain("data-attention")
    })

    test("an event twin is tagged event", () => {
        expect(html(account({ externalEvent: true, isTwin: true }))).toContain(">event<")
        expect(html(account())).not.toContain(">event<")
    })

    test("each button names the account, and Open leads into that account's Command Center", () => {
        const markup = html(account(), { selected: true })
        for (const label of ["Select Ash", "More actions for Ash", "Open Ash"])
            expect(markup).toContain(`aria-label="${label}"`)
        expect(markup).toContain('href="/a/a1"')
        expect(markup).not.toContain("/automation")
        expect(markup).not.toContain("Account settings for Ash")
        expect(markup).toContain("data-selected")
    })
})
