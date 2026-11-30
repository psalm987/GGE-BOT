import { theme, type ThemeConfig } from "antd"
import { palettes, type ThemeName } from "./palette.ts"

export const campaignTheme = (name: ThemeName): ThemeConfig => {
    const palette = palettes[name]
    const tint = (alpha: number) => `rgba(${palette.rgb.tint}, ${alpha})`
    return {
        algorithm: name === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
            // The dark algorithm dims this seed to #39996c for ghost and text buttons, 4.49:1 on the warning banner; seeding it from the readable accent keeps every derived shade at 4.5:1.
            colorPrimary: name === "dark" ? palette.accent : palette.primary,
            // antd derives these from the fill, which drops green and red words under 4.5:1; the palette's hover and pressed shades keep them readable.
            colorPrimaryHover: palette.accent,
            colorPrimaryActive: palette.primaryDeep,
            colorPrimaryText: palette.accent,
            colorPrimaryTextHover: palette.primaryDeep,
            colorPrimaryTextActive: palette.primaryDeep,
            colorLinkHover: palette.primaryDeep,
            colorLinkActive: palette.primaryDeep,
            colorErrorHover: palette.crimsonDeep,
            colorErrorActive: palette.crimsonDeep,
            colorErrorText: palette.crimson,
            colorErrorTextHover: palette.crimsonDeep,
            colorErrorTextActive: palette.crimsonDeep,
            colorWarningText: palette.amber,
            colorSuccessText: palette.emerald,
            colorInfoText: palette.azure,
            // The seed antd derives its error text, asterisks and outlined danger buttons from; the dark algorithm dims it, so it starts from the readable crimson.
            colorError: palette.crimson,
            colorTextLightSolid: palette.onPrimary,
            colorInfo: palette.azure,
            colorSuccess: palette.emerald,
            colorWarning: palette.amber,
            colorLink: palette.accent,
            colorBgBase: palette.surface,
            colorBgLayout: palette.ground,
            colorBgContainer: palette.surface,
            colorBgElevated: name === "dark" ? palette.raised : palette.surface,
            colorTextBase: palette.text,
            colorTextHeading: palette.heading,
            colorTextSecondary: palette.muted,
            // antd draws these at reduced opacity by default, which fails contrast on the cream ground.
            colorTextDescription: palette.muted,
            colorTextPlaceholder: palette.muted,
            colorTextTertiary: palette.muted,
            colorInfoBg: palette.banner.info.ground,
            colorWarningBg: palette.banner.warning.ground,
            colorErrorBg: palette.banner.critical.ground,
            colorSuccessBg: palette.successGround,
            colorBorder: palette.control,
            colorBorderSecondary: palette.rule,
            borderRadius: 6,
            fontFamily: "'Alegreya Sans', system-ui, -apple-system, 'Segoe UI', sans-serif",
            fontSize: 15,
            controlHeight: 38,
            motionDurationMid: "0.2s",
        },
        components: {
            Layout: { bodyBg: palette.ground, headerBg: palette.surface, siderBg: palette.nav, headerHeight: 64, headerPadding: "0 24px" },
            Menu: {
                darkItemBg: palette.nav,
                darkSubMenuItemBg: palette.nav,
                darkItemColor: palette.navMuted,
                darkItemHoverColor: palette.navText,
                darkItemSelectedBg: "rgba(255, 255, 255, 0.14)",
                darkItemSelectedColor: palette.navText,
                itemHeight: 44,
            },
            Button: { primaryColor: palette.onPrimary, dangerColor: palette.onPrimary, fontWeight: 600, primaryShadow: "0 2px 0 rgba(11, 97, 72, 0.25)" },
            ...(name === "dark" ? { Tooltip: { colorBgSpotlight: palette.text } } : {}),
            Card: { headerBg: "transparent", headerFontSize: 17 },
            Table: { headerBg: palette.raised, headerColor: palette.muted, rowHoverBg: tint(0.05), rowSelectedBg: tint(0.08), rowSelectedHoverBg: tint(0.12) },
            Tabs: { inkBarColor: palette.accent, itemSelectedColor: palette.accent },
            Progress: { defaultColor: palette.primary, remainingColor: palette.raised },
        },
    }
}
