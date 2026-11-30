export type ThemeName = "dark" | "light"

/** Light field camp: cream ground, white cards, an emerald sidebar and green actions. */
const light = {
    ground: "#F6F1E4",
    surface: "#FFFFFF",
    /** Table heads, progress rails and tiles inside a card: a step off white. */
    raised: "#F3EDDF",
    text: "#1F2A24",
    heading: "#0D5C44",
    muted: "#56605A",
    /** Filled actions. `onPrimary` words on it pass 4.5:1: white on this green, near-black on the dark theme's lighter one. */
    primary: "#0F7A5A",
    onPrimary: "#FFFFFF",
    primaryDeep: "#0B6148",
    /** Links, selected tabs and the focus ring: the action green, a shade darker so it passes 4.5:1 on every ground. */
    accent: "#0D6E51",
    /** The brand's fresh green: icons, highlights and large shapes only, never small words. */
    fresh: "#16A477",
    /** The sidebar is a deep emerald band with light words. */
    nav: "#0E4F3C",
    navText: "#F4FBF7",
    navMuted: "#BFE3D2",
    navAccent: "#7FE0B5",
    // Status colours carry both the icon and the words, so each passes 4.5:1 on every ground.
    emerald: "#0F7A5A",
    azure: "#1F5FBF",
    crimson: "#B3192E",
    /** Danger under the pointer or pressed: darker, never lighter, so its words keep their contrast. */
    crimsonDeep: "#951426",
    danger: "#B3192E",
    amber: "#9A4A00",
    /** Resting, not failing. */
    dusk: "#5E50B8",
    successGround: "#E3F1EA",
    /** Hairlines between rows and around cards. */
    rule: "#DDD4C0",
    /** The edge of a field or a default button: 3:1 on every ground. */
    control: "#8C8471",
    /** The log terminal's inset ground, a step off the white cards. */
    terminal: "#F7F3EA",
    mark: "#FBE08A",
    // Log levels: info recedes, warnings and errors stand out. Each also shows an icon and a word.
    levelInfo: "#56605A",
    levelWarn: "#9A4A00",
    levelError: "#B3192E",
    /** The game said "not now": calm, since it passes by itself. */
    levelNotNow: "#5E50B8",
    /** Banner severities: the accent draws the inline-start rule and the icon on its ground. Each also shows an icon shape and a word. */
    banner: {
        info: { accent: "#1F5FBF", ground: "#E6EEF9" },
        warning: { accent: "#9A4A00", ground: "#FBEAD6" },
        critical: { accent: "#B3192E", ground: "#FAE1E1" },
    },
    /** Plugin tags in the log, picked by a hash of the key. No reds or ambers, so a tag never reads as a level. */
    tags: ["#1A5FA8", "#0B7368", "#2F7A1F", "#5E6A00", "#3F4FB5", "#7A3DB0", "#9C2C98", "#A3245F"],
    rgb: {
        tint: "15, 122, 90",
        error: "179, 25, 46",
        shadow: "31, 42, 36",
        ink: "31, 42, 36",
    },
}

export type Palette = typeof light

const dark: Palette = {
    ground: "#0A1410",
    surface: "#111E18",
    raised: "#182A21",
    text: "#E4EFE8",
    heading: "#9BEAC4",
    muted: "#9DB3A8",
    primary: "#3FB07B",
    onPrimary: "#06140E",
    primaryDeep: "#8FE3BC",
    accent: "#5CCB94",
    fresh: "#3FD39B",
    nav: "#0E2A20",
    navText: "#EAF7F0",
    navMuted: "#A9CDBB",
    navAccent: "#5CCB94",
    emerald: "#4CC58C",
    azure: "#7DB2F5",
    crimson: "#FF7D8B",
    crimsonDeep: "#FFA3AD",
    danger: "#D43347",
    amber: "#F2A24A",
    dusk: "#B0A4F5",
    successGround: "#10281D",
    rule: "#284236",
    control: "#5E8672",
    terminal: "#0D1813",
    mark: "#5A4A12",
    levelInfo: "#9DB3A8",
    levelWarn: "#F2A24A",
    levelError: "#FF7D8B",
    levelNotNow: "#B0A4F5",
    banner: {
        info: { accent: "#7DB2F5", ground: "#12243A" },
        warning: { accent: "#F2A24A", ground: "#2C2012" },
        critical: { accent: "#FF7D8B", ground: "#33161B" },
    },
    tags: ["#6FB1F0", "#4FD1C0", "#8FD66B", "#C9D65A", "#9AA6FF", "#C58CF5", "#F08AE6", "#F58AB5"],
    rgb: {
        tint: "63, 176, 123",
        error: "255, 125, 139",
        shadow: "0, 0, 0",
        ink: "228, 239, 232",
    },
}

export const palettes: Record<ThemeName, Palette> = { dark, light }

const kebab = (key: string) => key.replace(/[A-Z]/g, c => "-" + c.toLowerCase())

function references(): Palette {
    const ref = (name: string) => `var(--gge-${name})`
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(light)) {
        if (typeof value === "string") out[key] = ref(kebab(key))
    }
    out.banner = Object.fromEntries(
        Object.keys(light.banner).map(severity => [severity, { accent: ref(`banner-${severity}`), ground: ref(`banner-${severity}-ground`) }]),
    )
    out.tags = light.tags.map((_, i) => ref(`tag-${i}`))
    out.rgb = Object.fromEntries(Object.keys(light.rgb).map(key => [key, ref(kebab(key))]))
    return out as Palette
}

/** What a component reads for an inline colour: it follows the theme with no re-render. Contrast maths use `palettes`. */
export const palette: Palette = references()
