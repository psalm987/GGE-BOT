import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { Route, Routes, StaticRouter } from "react-router"
import { expect, test, vi } from "vitest"
import { orpc } from "../src/api.ts"
import { RequireSignedOut } from "../src/auth.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })

/** What `/login` renders. `me` undefined means that the session check has not answered yet. */
function visit(me: { id: string } | null | undefined) {
    const queries = new QueryClient()
    if (me !== undefined) queries.setQueryData(orpc.auth.me.queryKey(), me as never)
    return renderToStaticMarkup(
        <QueryClientProvider client={queries}><StaticRouter location="/login">
            <Routes><Route path="/login" element={<RequireSignedOut><p>the form</p></RequireSignedOut>} /></Routes>
        </StaticRouter></QueryClientProvider>)
}

test("a signed-out visitor gets the form", () => expect(visit(null)).toContain("the form"))
test("a signed-in visitor does not", () => expect(visit({ id: "u1" })).not.toContain("the form"))
test("the form waits for the session check", () => expect(visit(undefined)).not.toContain("the form"))
