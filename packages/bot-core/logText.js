/** A part that is one letter is a label for what follows, such as the C of commander C12. */
const LABEL = /^\p{L}$/u
const ENDS_IN_WORD = /[\p{L}\p{N}]$/u, STARTS_WITH_WORD = /^[\p{L}\p{N}]/u

/**
 * One part of a log line as text. A string is a locale key or plain text, and `{ key, params }` a sentence with its
 * {{placeholders}} filled in. `translate(key)` leaves placeholders alone and returns a key it doesn't know as it is.
 */
function partText(part, translate) {
    if (typeof part !== "object" || part === null)
        return typeof part === "string" ? translate(part) : String(part)
    const { key, params } = part
    const counted = "count" in params ? `${key}_${params.count == 1 ? "one" : "other"}` : key
    const text = translate(counted)
    // Filled in here, as the i18n package would write the & of a castle's name as &amp;.
    return (text === counted ? translate(key) : text).replace(/{{\s*(\w+)[^}]*}}/g, (placeholder, name) => params[name] ?? placeholder)
}

/**
 * A log line's translated parts as one text, with a space wherever two words or numbers would run together.
 * packages/ui's renderParts joins the same parts in the web app, so keep the two alike.
 */
const joinParts = texts => texts.filter(text => text !== "").reduce((line, text, i, all) =>
    line + (i > 0 && ENDS_IN_WORD.test(all[i - 1]) && STARTS_WITH_WORD.test(text) && !LABEL.test(all[i - 1]) ? " " : "") + text, "")

module.exports = { joinParts, partText }
