/** A part that is one letter is a label for what follows, such as the C of commander C12. */
const LABEL = /^\p{L}$/u
const ENDS_IN_WORD = /[\p{L}\p{N}]$/u, STARTS_WITH_WORD = /^[\p{L}\p{N}]/u

/**
 * A log line's translated parts as one text, with a space wherever two words or numbers would run together.
 * packages/ui's renderParts joins the same parts in the web app, so keep the two alike.
 */
const joinParts = texts => texts.filter(text => text !== "").reduce((line, text, i, all) =>
    line + (i > 0 && ENDS_IN_WORD.test(all[i - 1]) && STARTS_WITH_WORD.test(text) && !LABEL.test(all[i - 1]) ? " " : "") + text, "")

module.exports = { joinParts }
