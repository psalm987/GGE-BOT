import { App, ConfigProvider } from "antd"
import { useMemo, type ReactNode } from "react"
import { LOCALES } from "@gge/i18n"
import { useLocale } from "./i18n/store.ts"
import { campaignTheme } from "./theme.ts"
import { useTheme } from "./theme-mode.ts"

/** The active theme, the active language's direction and antd strings, and antd's App context (message, modal, notification). */
export function CampaignProvider({ children }: { children: ReactNode }) {
    const { locale, antdLocale } = useLocale()
    const { theme } = useTheme()
    const config = useMemo(() => campaignTheme(theme), [theme])
    return (
        <ConfigProvider theme={config} direction={LOCALES[locale].dir} locale={antdLocale}>
            <App>{children}</App>
        </ConfigProvider>
    )
}
