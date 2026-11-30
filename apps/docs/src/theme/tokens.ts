export const ROLES = [
    "ground", "sidebar", "surface", "code",
    "text", "heading", "muted",
    "accent", "accentFill", "onAccentFill", "accentTint",
    "rule", "control", "focus",
    "noteAccent", "noteGround", "tipAccent", "tipGround",
    "cautionAccent", "cautionGround", "dangerAccent", "dangerGround",
] as const

export type Role = (typeof ROLES)[number]
export type Tokens = Record<Role, string>
export type ThemeName = "dark" | "light"

const dark: Tokens = {
    ground: "#0A1410",
    sidebar: "#0D1A14",
    surface: "#111E18",
    code: "#0D1813",
    text: "#E4EFE8",
    heading: "#9BEAC4",
    muted: "#9DB3A8",
    accent: "#5CCB94",
    accentFill: "#5CCB94",
    onAccentFill: "#06140E",
    accentTint: "#153325",
    rule: "#284236",
    control: "#5E8672",
    focus: "#5CCB94",
    noteAccent: "#7DB2F5",
    noteGround: "#12243A",
    tipAccent: "#5CCB94",
    tipGround: "#10281D",
    cautionAccent: "#F2A24A",
    cautionGround: "#2C2012",
    dangerAccent: "#FF7D8B",
    dangerGround: "#33161B",
}

/** The app's light field camp: cream ground, white cards, emerald headings and green links. */
const light: Tokens = {
    ground: "#F6F1E4",
    sidebar: "#EDF2EA",
    surface: "#FFFFFF",
    code: "#F3EDDF",
    text: "#1F2A24",
    heading: "#0D5C44",
    muted: "#56605A",
    accent: "#0D6E51",
    accentFill: "#0F7A5A",
    onAccentFill: "#FFFFFF",
    accentTint: "#E0EFE6",
    rule: "#DDD4C0",
    control: "#8C8471",
    focus: "#0D6E51",
    noteAccent: "#1F5FBF",
    noteGround: "#E6EEF9",
    tipAccent: "#0D6E51",
    tipGround: "#E3F1EA",
    cautionAccent: "#9A4A00",
    cautionGround: "#FBEAD6",
    dangerAccent: "#B3192E",
    dangerGround: "#FAE1E1",
}

export const tokens: Record<ThemeName, Tokens> = { dark, light }
