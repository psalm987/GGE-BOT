import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { App } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { StaticRouter } from "react-router"
import { describe, expect, test, vi } from "vitest"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import ui from "../../../packages/i18n/catalogs/en/ui.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { orpc } from "../src/api.ts"
import { RequireVerified, SendUnverifiedToCenter } from "../src/components/EmailGate.tsx"
import { Signup } from "../src/pages/Signup.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, ui } })

const render = (node: React.ReactNode, user: { emailVerified: boolean; termsAccepted: boolean } | null) => {
    const queries = new QueryClient()
    queries.setQueryData(orpc.auth.me.queryKey(), user && { id: "u1", username: "demo", role: "user", email: "d@x.test", accountLimit: 1, locale: null, ...user } as never)
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><QueryClientProvider client={queries}><App><StaticRouter location="/redeem">{node}</StaticRouter></App></QueryClientProvider></I18nextProvider>,
    )
}
const page = <RequireVerified><p>the page</p></RequireVerified>

describe("a player who hasn't accepted the current terms", () => {
    const html = render(page, { emailVerified: true, termsAccepted: false })

    test("sees the question in place of the page, so nothing on it runs", () => {
        expect(html).toContain("Please accept our terms")
        expect(html).not.toContain("the page")
    })

    test("can read both documents, and can reach Settings without accepting", () => {
        expect(html).toMatch(/href="[^"]*\/terms\/" target="_blank"/)
        expect(html).toMatch(/href="[^"]*\/privacy\/" target="_blank"/)
        expect(html).toContain('href="/settings"')
    })

    test("is asked before the email question, not at the same time", () => {
        expect(render(page, { emailVerified: false, termsAccepted: false })).not.toContain("Confirm your email")
        expect(render(page, { emailVerified: false, termsAccepted: true })).toContain("Confirm your email")
    })

    test("doesn't get the account pages, which send them to the center", () => {
        const account = <SendUnverifiedToCenter><p>live view</p></SendUnverifiedToCenter>
        expect(render(account, { emailVerified: true, termsAccepted: false })).not.toContain("live view")
        expect(render(account, { emailVerified: true, termsAccepted: true })).toContain("live view")
    })
})

test("a player who has accepted sees the page", () => {
    expect(render(page, { emailVerified: true, termsAccepted: true })).toContain("the page")
})

test("sign-up asks with a box that starts empty", () => {
    const html = render(<Signup />, null)
    expect(html).toMatch(/<input[^>]*type="checkbox"/)
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/)
    expect(html).toContain("18 or older")
})
