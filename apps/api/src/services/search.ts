/** A LIKE pattern for "contains", with `%`, `_` and backslash in the text matched literally. */
export const contains = (text: string) => `%${text.replace(/[%_\\]/g, "\\$&")}%`
