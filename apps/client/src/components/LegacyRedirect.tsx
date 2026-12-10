import type { ReactNode } from "react"
import { Navigate, useLocation } from "react-router"
import { lastAccountId } from "../current-account.tsx"
import { resolveLegacy } from "../nav.ts"

export function LegacyRedirect({ children = null }: { children?: ReactNode }) {
    const { pathname, search } = useLocation()
    const to = resolveLegacy(pathname, search, lastAccountId())
    return to === null ? children : <Navigate to={to} replace />
}
