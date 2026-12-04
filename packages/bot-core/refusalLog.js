/**
 * The log line ggeBot.js writes when the game refuses a request, and how the runner reads it back to link the refusal on
 * the live map's feed to its line. ggeBot.js sends a line as `[time, "[", script name, "] ", ...what was logged]`.
 */
const REFUSAL_LOG_TAG = "ggeBot"

/** What ggeBot.js logs for a refusal of `command` with `error`. */
const refusalLine = (command, error) => [command, error]

/** Whether a line's `parts` are ggeBot.js's line for a refusal of `command` with `error`. */
const isRefusalLine = (parts, command, error) =>
    Array.isArray(parts) && parts[2] === REFUSAL_LOG_TAG && parts[4] === command && String(parts[5]) === error

module.exports = { refusalLine, isRefusalLine }
