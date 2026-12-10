import { DesktopOutlined, MoonOutlined, SunOutlined } from "@ant-design/icons"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { isThemeChoice, THEME_CHOICES, useTheme, type ThemeChoice } from "./theme-mode.ts"

const ICONS: Record<ThemeChoice, ReactNode> = { dark: <MoonOutlined />, light: <SunOutlined />, auto: <DesktopOutlined /> }

export function ThemeSwitch() {
    const { t } = useTranslation("ui")
    const { choice, setChoice } = useTheme()
    return (
        <label className="gge-theme-switch" title={`${t("theme.label")}: ${t(`theme.${choice}`)}`}>
            <span aria-hidden className="gge-theme-icon">{ICONS[choice]}</span>
            <select aria-label={t("theme.label")} value={choice} onChange={event => { if (isThemeChoice(event.target.value)) setChoice(event.target.value) }}>
                {THEME_CHOICES.map(value => <option key={value} value={value}>{t(`theme.${value}`)}</option>)}
            </select>
        </label>
    )
}
