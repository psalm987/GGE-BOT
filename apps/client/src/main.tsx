import "./instrument.ts"
import "@gge/ui/styles.css"
import * as Sentry from "@sentry/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router"
import { CampaignProvider, ErrorBoundary, initI18n } from "@gge/ui"
import { client, queryClient } from "./api.ts"
import { RequireAuth } from "./auth.tsx"
import { AccountCenterLayout } from "./components/AccountCenterLayout.tsx"
import { CommandCenterLayout } from "./components/CommandCenterLayout.tsx"
import { RequireVerified, SendUnverifiedToCenter } from "./components/EmailGate.tsx"
import { LegacyRedirect } from "./components/LegacyRedirect.tsx"
import { LiveUpdates } from "./components/LiveUpdates.tsx"
import { commandRoutes } from "./command-pages.tsx"
import { LEGACY_ROUTES } from "./nav.ts"
import { Credits } from "./pages/Credits.tsx"
import { ConfirmEmailChange } from "./pages/ConfirmEmailChange.tsx"
import { Dashboard } from "./pages/Dashboard.tsx"
import { ForgotPassword } from "./pages/ForgotPassword.tsx"
import { Login } from "./pages/Login.tsx"
import { Module } from "./pages/Module.tsx"
import { Plan } from "./pages/Plan.tsx"
import { PlanReturn } from "./pages/PlanReturn.tsx"
import { Redeem } from "./pages/Redeem.tsx"
import { ResetPassword } from "./pages/ResetPassword.tsx"
import { Settings } from "./pages/Settings.tsx"
import { Signup } from "./pages/Signup.tsx"
import { VerifyEmail } from "./pages/VerifyEmail.tsx"

function CommandHome() {
    const { accountId } = useParams()
    return <Navigate to={`/a/${accountId}/live`} replace />
}

function Root() {
    return (
        <CampaignProvider>
            <ErrorBoundary>
                <QueryClientProvider client={queryClient}>
                    <BrowserRouter>
                        {/* Outside <Routes>, so moving between pages keeps the one live connection. */}
                        <LiveUpdates />
                        <Routes>
                            <Route path="/login" element={<Login />} />
                            <Route path="/signup" element={<Signup />} />
                            <Route path="/forgot-password" element={<ForgotPassword />} />
                            <Route path="/reset-password" element={<ResetPassword />} />
                            <Route path="/verify-email" element={<VerifyEmail />} />
                            <Route path="/confirm-email-change" element={<ConfirmEmailChange />} />
                            <Route element={<AccountCenterLayout />}>
                                <Route path="/" element={<RequireAuth><RequireVerified><LegacyRedirect><Dashboard /></LegacyRedirect></RequireVerified></RequireAuth>} />
                                <Route path="/settings" element={<RequireAuth><Settings /></RequireAuth>} />
                                <Route path="/plan" element={<RequireAuth><RequireVerified><Plan /></RequireVerified></RequireAuth>} />
                                <Route path="/plan/return" element={<RequireAuth><RequireVerified><PlanReturn /></RequireVerified></RequireAuth>} />
                                <Route path="/redeem" element={<Redeem />} />
                            </Route>
                            <Route path="/a/:accountId" element={<RequireAuth><SendUnverifiedToCenter><CommandCenterLayout /></SendUnverifiedToCenter></RequireAuth>}>
                                <Route index element={<CommandHome />} />
                                {commandRoutes()}
                                <Route path="automation/:module" element={<Module />} />
                                <Route path="*" element={<CommandHome />} />
                            </Route>
                            {LEGACY_ROUTES.filter(route => route.pattern !== "/").map(route => (
                                <Route key={route.pattern} path={route.pattern} element={<RequireAuth><LegacyRedirect /></RequireAuth>} />
                            ))}
                            <Route path="/credits" element={<Credits />} />
                            <Route path="*" element={<Navigate to="/" replace />} />
                        </Routes>
                    </BrowserRouter>
                </QueryClientProvider>
            </ErrorBoundary>
        </CampaignProvider>
    )
}

// The chunky game buttons are the player app's alone; admin never sets this class.
document.documentElement.classList.add("gge-game")

await initI18n({ app: "client", detect: () => client.i18n.detect().then(result => result.locale).catch(() => null) })

createRoot(document.getElementById("root")!, {
    onUncaughtError: Sentry.reactErrorHandler(),
    onCaughtError: Sentry.reactErrorHandler(),
    onRecoverableError: Sentry.reactErrorHandler(),
}).render(<StrictMode><Root /></StrictMode>)
