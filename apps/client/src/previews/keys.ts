/**
 * The client-catalog key a preview option's label comes from: its own `labelKey` when it shares one, else
 * `previews.<plugin>.<key>`. Its help is `<key>.help` and a Select's choices are `<key>.<choice>`.
 */
export const previewKey = (plugin: string, def: { key?: string; labelKey?: unknown }) =>
    typeof def.labelKey === "string" ? def.labelKey : `previews.${plugin}.${def.key}`
