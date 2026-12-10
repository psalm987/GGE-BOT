import { Outlet } from "react-router"
import { useMe } from "../auth.tsx"
import { AccountCenterShell } from "./AccountCenterShell.tsx"

export function AccountCenterLayout() {
    const me = useMe()
    if (!me.data) return <Outlet />
    return <AccountCenterShell><Outlet /></AccountCenterShell>
}
