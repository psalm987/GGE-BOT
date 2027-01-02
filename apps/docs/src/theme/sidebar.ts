type Group = { label: string; translations: Record<string, string>; items: { slug: string }[] }

/** The sidebar, also read by the breadcrumbs and the social images so a page names its section the same way everywhere. */
export const sidebar: Group[] = [
    { label: "Start here", translations: { de: "Hier starten", ar: "ابدأ من هنا" }, items: [{ slug: "quick-start" }, { slug: "how-your-bot-runs" }, { slug: "playing-it-safe" }, { slug: "glossary" }] },
    // Labels without a translation yet stay English in every locale, so the keys are in place for the translation pass.
    { label: "Your war room", translations: { de: "Your war room", ar: "Your war room" }, items: [{ slug: "war-room/dashboard" }, { slug: "war-room/logs" }, { slug: "war-room/store" }, { slug: "war-room/trackers" }, { slug: "war-room/alerts-and-emails" }, { slug: "war-room/settings" }] },
    { label: "Modules", translations: { de: "Modules", ar: "Modules" }, items: [{ slug: "modules" }, { slug: "modules/live-view" }, { slug: "modules/live-map" }, { slug: "modules/virtual-presets" }] },
    {
        label: "Offense",
        translations: { de: "Angriff", ar: "الهجوم" },
        items: [
            { slug: "modules/berimond" },
            { slug: "modules/rift-raid" },
            { slug: "modules/towers" },
            { slug: "modules/leveller" },
            { slug: "modules/nom-sam-daimyo" },
            { slug: "modules/storms" },
            { slug: "modules/fortress" },
            { slug: "modules/khan" },
            { slug: "modules/green-berimond" },
            { slug: "modules/invasion-events" },
            { slug: "modules/blade-coast" },
        ],
    },
    { label: "Defense", translations: { de: "Verteidigung", ar: "الدفاع" }, items: [{ slug: "modules/alert-autostation" }, { slug: "modules/asset-monitor" }] },
    { label: "PvP", translations: { de: "PvP", ar: "PvP" }, items: [{ slug: "modules/attack-castle-lords" }] },
    { label: "Shops", translations: { de: "Shops", ar: "المتاجر" }, items: [{ slug: "modules/shops" }] },
    {
        label: "Production & upkeep",
        translations: { de: "Produktion & Unterhalt", ar: "الإنتاج والصيانة" },
        items: [{ slug: "modules/recruit-tools-heal" }, { slug: "modules/refinery-toolsmith" }, { slug: "modules/daily-chores" },
            { slug: "modules/troop-transfer" }, { slug: "modules/alliance-donations" }, { slug: "modules/native-village" },
            { slug: "modules/send-resources" }, { slug: "modules/castle-builder" }, { slug: "modules/feast-equipment" }],
    },
    { label: "Account", translations: { de: "Konto", ar: "الحساب" }, items: [{ slug: "modules/wheel-spin" }, { slug: "modules/overseers" }, { slug: "modules/food-manager" }, { slug: "modules/messages" }] },
    { label: "Discord", translations: { de: "Discord", ar: "Discord" }, items: [{ slug: "modules/discord-attacks" }, { slug: "modules/discord-events" }] },
    { label: "Licences", translations: { de: "Licences", ar: "Licences" }, items: [{ slug: "plans" }] },
    { label: "Help", translations: { de: "Hilfe", ar: "مساعدة" }, items: [{ slug: "troubleshooting" }, { slug: "faq" }, { slug: "errors" }, { slug: "alerts" }, { slug: "contact" }] },
    { label: "Legal", translations: { de: "Rechtliches", ar: "قانوني" }, items: [{ slug: "disclaimer" }, { slug: "credits" }] },
]

/** The group a page sits in, with its label in a locale and the first page of the group. */
export function sectionOf(slug: string, lang: string): { label: string; firstSlug: string } | undefined {
    const group = sidebar.find(g => g.items.some(item => item.slug === slug))
    return group && { label: group.translations[lang] ?? group.label, firstSlug: group.items[0]!.slug }
}
