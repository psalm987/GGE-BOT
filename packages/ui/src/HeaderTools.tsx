import { GlobalOutlined, LogoutOutlined, SearchOutlined, UserOutlined } from "@ant-design/icons"
import { Avatar, Button, Dropdown, type MenuProps } from "antd"
import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { LOCALES, LOCALE_CODES } from "@gge/i18n"
import { CommandPalette, paletteShortcut, usePaletteShortcut, type CommandItem } from "./CommandPalette.tsx"
import { LanguagePicker } from "./LanguagePicker.tsx"
import { setPreference, useLocale, type Preference } from "./i18n/store.ts"
import { palette } from "./palette.ts"
import { ThemeSwitch } from "./ThemeSwitch.tsx"

export type PaletteNav = { key: string; label: string; icon?: ReactNode; children?: PaletteNav[] }

const leaves = (nav: PaletteNav[]): PaletteNav[] => nav.flatMap(item => item.children ?? [item])

/**
 * What both shells keep at the right of their header: the command palette and the button that opens it, then theme, language and
 * the account menu. `search` is how the palette opens. "full" is a labelled button, "icon" is a bare icon, and "menu" is an entry
 * in the account menu for a header with no room. `compact` drops the user's name from the account button.
 */
export function useHeaderTools({ nav = [], onNavigate = () => {}, commands = [], username, onLogout, accountMenu = [], onLanguageChange, search, compact = false }: {
    nav?: PaletteNav[]
    onNavigate?: (key: string) => void
    commands?: CommandItem[]
    username: string
    onLogout: () => void
    accountMenu?: NonNullable<MenuProps["items"]>
    onLanguageChange?: (preference: Preference) => void
    search: "full" | "icon" | "menu"
    compact?: boolean
}) {
    const { t } = useTranslation("ui")
    const { t: tc } = useTranslation()
    const { detected } = useLocale()
    const [open, setOpen] = useState(false)
    usePaletteShortcut(() => setOpen(current => !current))
    const shortcut = paletteShortcut()
    const items = useMemo<CommandItem[]>(() => {
        const language = (value: Preference, name: string, hint?: string): CommandItem => ({
            id: `language:${value}`, group: "language", label: t("palette.language", { name }), hint, icon: <GlobalOutlined />,
            keywords: [tc("language.label")],
            run: () => void setPreference(value).then(() => onLanguageChange?.(value)),
        })
        return [
            ...leaves(nav).map(n => ({ id: `page:${n.key}`, group: "pages" as const, label: n.label, icon: n.icon ?? <GlobalOutlined />, run: () => onNavigate(n.key) })),
            ...commands,
            language("auto", tc("language.automatic"), detected ? LOCALES[detected].nativeName : undefined),
            ...LOCALE_CODES.map(code => language(code, LOCALES[code].nativeName, LOCALES[code].englishName)),
            { id: "session:signOut", group: "session" as const, label: t("nav.signOut"), icon: <LogoutOutlined />, run: onLogout },
        ]
    }, [nav, commands, detected, t, tc, onNavigate, onLogout, onLanguageChange])
    const menu: MenuProps["items"] = [
        ...(search === "menu" ? [{ key: "palette", icon: <SearchOutlined />, label: t("palette.open"), onClick: () => setOpen(true) }] : []),
        ...accountMenu,
        ...(search === "menu" || accountMenu.length ? [{ type: "divider" as const }] : []),
        { key: "logout", icon: <LogoutOutlined />, label: t("nav.signOut"), danger: true, onClick: onLogout },
    ]
    const iconOnly = search !== "full"
    return {
        search: search === "menu" ? null : (
            <Button type="text" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-keyshortcuts={shortcut.aria}
                aria-label={t("palette.open")} icon={<SearchOutlined />} style={{ height: 44, minWidth: 44 }}>
                {!iconOnly && <><span>{t("palette.trigger")}</span> <kbd className="gge-kbd" aria-hidden>{t(shortcut.apple ? "palette.keyApple" : "palette.keyOther")}</kbd></>}
            </Button>
        ),
        account: (
            <>
                <ThemeSwitch />
                <LanguagePicker onChange={onLanguageChange} />
                <Dropdown menu={{ items: menu }} trigger={["click"]}>
                    <Button type="text" aria-label={t("nav.accountMenuFor", { username })} style={{ height: 44, ...(compact && { width: 44, padding: 0 }) }}>
                        <Avatar size="small" icon={<UserOutlined />} style={{ background: palette.primary, color: palette.onPrimary }} />
                        {!compact && <span style={{ marginInlineStart: 8 }}>{username}</span>}
                    </Button>
                </Dropdown>
            </>
        ),
        palette: <CommandPalette open={open} onClose={() => setOpen(false)} items={items} />,
    }
}
