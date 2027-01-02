import "./instrument.ts"
import "@gge/ui/styles.css"
import * as Sentry from "@sentry/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter, Navigate, Route, Routes } from "react-router"
import { CampaignProvider, ErrorBoundary, initI18n } from "@gge/ui"
import { client, queryClient } from "./api.ts"
import { RequireAuth } from "./auth.tsx"
import { ScrollToTop } from "./components/ScrollToTop.tsx"
import { Accounts } from "./pages/Accounts.tsx"
import { Announcements } from "./pages/Announcements.tsx"
import { Audit } from "./pages/Audit.tsx"
import { BanDetail } from "./pages/BanDetail.tsx"
import { Bans } from "./pages/Bans.tsx"
import { Billing } from "./pages/Billing.tsx"
import { Control } from "./pages/Control.tsx"
import { Login } from "./pages/Login.tsx"
import { Overview } from "./pages/Overview.tsx"
import { Problems } from "./pages/Problems.tsx"
import { Proxies } from "./pages/Proxies.tsx"
import { Settings } from "./pages/Settings.tsx"
import { UserDetail } from "./pages/UserDetail.tsx"
import { Users } from "./pages/Users.tsx"
import "./pages/admin.css"

const guarded = (page: React.ReactNode) => <RequireAuth>{page}</RequireAuth>

await initI18n({ app: "admin", detect: () => client.i18n.detect().then(result => result.locale).catch(() => null) })

createRoot(document.getElementById("root")!, {
    onUncaughtError: Sentry.reactErrorHandler(),
    onCaughtError: Sentry.reactErrorHandler(),
    onRecoverableError: Sentry.reactErrorHandler(),
}).render(
    <StrictMode>
        <CampaignProvider>
            <ErrorBoundary>
                <QueryClientProvider client={queryClient}>
                    <BrowserRouter>
                        <ScrollToTop />
                        <Routes>
                            <Route path="/login" element={<Login />} />
                            <Route path="/" element={guarded(<Overview />)} />
                            <Route path="/users" element={guarded(<Users />)} />
                            <Route path="/users/:id" element={guarded(<UserDetail />)} />
                            <Route path="/accounts" element={guarded(<Accounts />)} />
                            <Route path="/problems" element={guarded(<Problems />)} />
                            <Route path="/bans" element={guarded(<Bans />)} />
                            <Route path="/bans/:id" element={guarded(<BanDetail />)} />
                            <Route path="/control" element={guarded(<Control />)} />
                            <Route path="/proxies" element={guarded(<Proxies />)} />
                            <Route path="/billing" element={guarded(<Billing />)} />
                            <Route path="/announcements" element={guarded(<Announcements />)} />
                            <Route path="/audit" element={guarded(<Audit />)} />
                            <Route path="/settings" element={guarded(<Settings />)} />
                            <Route path="*" element={<Navigate to="/" replace />} />
                        </Routes>
                    </BrowserRouter>
                </QueryClientProvider>
            </ErrorBoundary>
        </CampaignProvider>
    </StrictMode>,
)
