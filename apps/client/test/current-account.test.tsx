import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { App } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { Route, Routes } from "react-router"
import { StaticRouter } from "react-router"
import { describe, expect, test, vi } from "vitest"
import type { PublicAccount } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { orpc } from "../src/api.ts"
import { CurrentAccount, findAccount, useCurrentAccount } from "../src/current-account.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client } })

const ash = { id: "a1", name: "Ash" } as PublicAccount
const bea = { id: "b2", name: "Bea" } as PublicAccount

function Page() { return <p>page of {useCurrentAccount().name}</p> }

const at = (path: string, accounts: PublicAccount[] | undefined) => {
    const queries = new QueryClient()
    if (accounts) queries.setQueryData(orpc.accounts.list.queryKey(), accounts)
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><QueryClientProvider client={queries}><App><StaticRouter location={path}>
            <Routes>
                <Route path="/a/:accountId/*" element={<CurrentAccount><Page /></CurrentAccount>} />
                <Route path="/" element={<p>account center</p>} />
            </Routes>
        </StaticRouter></App></QueryClientProvider></I18nextProvider>,
    )
}

describe("finding the account an address names", () => {
    test("is the account with that id, once the list is known", () => {
        expect(findAccount([ash, bea], "b2")).toBe(bea)
    })

    test("is nothing the player owns for an unknown or removed id", () => {
        expect(findAccount([ash, bea], "zz")).toBe("unknown")
        expect(findAccount([], "a1")).toBe("unknown")
    })

    test("waits while the list is loading, so an account is not called unknown early", () => {
        expect(findAccount(undefined, "a1")).toBe("loading")
    })
})

describe("a Command Center page", () => {
    test("is drawn for the account in the address, with that account for its pages", () => {
        expect(at("/a/b2/live", [ash, bea])).toContain("page of Bea")
    })

    test("is not drawn for an unknown id, which is sent back instead", () => {
        const sent = vi.spyOn(console, "warn").mockImplementation(() => {})
        expect(at("/a/b2/live", [ash, bea])).not.toContain("account center")
        expect(sent).not.toHaveBeenCalled()
        const markup = at("/a/zz/live", [ash, bea])
        expect(markup).not.toContain("page of")
        // A StaticRouter cannot follow a redirect, and says so only when a <Navigate> was drawn.
        expect(sent).toHaveBeenCalledWith(expect.stringContaining("<Navigate>"))
        sent.mockRestore()
    })

    test("shows a placeholder, not the page, while the accounts load", () => {
        const markup = at("/a/a1/live", undefined)
        expect(markup).not.toContain("page of")
        expect(markup).toContain("ant-skeleton")
    })
})
