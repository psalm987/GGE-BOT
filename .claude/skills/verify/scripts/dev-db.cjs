// Writes into the dev Postgres what only a running bot would, so the drivers can see it arrive live:
// - log: one bot log line, the way apps/runner/src/store.ts writes it: the bot_logs row and its
//   centrifugo_outbox publish in one transaction, so Centrifugo delivers it to every open log view.
// - notify: a crash-loop (or, with a kind, an incoming-attack) notification for an account's owner, the way
//   insertNotification in packages/db does, marked as already emailed so the dev mailer leaves it alone.
// Usage: node dev-db.cjs log <account name> <level 0|1|2> <plugin> <part>...   e.g. log Ironhold 1 feast notEnoughFoodToFeast
//        node dev-db.cjs notify <account name> [crash_loop|incoming_attack|troops_short]
// Or require it for insertLogLine({ accountName, level, plugin, parts }), insertNotification({ accountName, kind }),
// insertResources({ accountName, resources }), storeActualState, storePluginSettings(...), storeProblems({ accountName, problems }),
// storeSession({ accountName, session }) and storeShopList({ accountName, eventId, entry, endsAt, seenAt }).
// The Postgres URL comes from DATABASE_URL, else from the `pnpm dev` banner in DEV_LOG (default /tmp/gge-dev.log).
const fs = require("node:fs")
const path = require("node:path")
const { Client } = require(path.join(__dirname, "../../../../packages/db/node_modules/pg"))
const en = require(path.join(__dirname, "../../../../packages/bot-core/locales/en.json"))

function databaseUrl() {
    if (process.env.DATABASE_URL) return process.env.DATABASE_URL
    const log = fs.readFileSync(process.env.DEV_LOG ?? "/tmp/gge-dev.log", "utf8")
    const match = [...log.matchAll(/Postgres\s+(postgres(?:ql)?:\/\/\S+)/g)].at(-1)
    if (!match) throw new Error("no Postgres URL in the dev log; set DATABASE_URL")
    return match[1]
}

/** Runs `work` against the dev database on one connection, with no transaction of its own. */
async function withDatabase(work) {
    const db = new Client({ connectionString: databaseUrl() })
    await db.connect()
    try {
        return await work(db)
    } finally {
        await db.end()
    }
}

/** Runs `work` in one transaction against the account named `accountName`. */
async function withAccount(accountName, work) {
    const db = new Client({ connectionString: databaseUrl() })
    await db.connect()
    try {
        const { rows: [account] } = await db.query(
            "select a.id, a.owner_id, a.name, s.label from game_accounts a join servers s on s.id = a.server_id where a.name = $1 order by a.created_at limit 1",
            [accountName])
        if (!account) throw new Error(`no game account named ${accountName}`)
        await db.query("begin")
        const result = await work(db, account)
        await db.query("commit")
        return result
    } catch (error) {
        await db.query("rollback").catch(() => {})
        throw error
    } finally {
        await db.end()
    }
}

const publish = (db, channel, data) =>
    db.query("insert into centrifugo_outbox (method, payload) values ('publish', $1)", [JSON.stringify({ channel, data })])
const pad = n => String(n).padStart(2, "0")

function insertLogLine({ accountName, level, plugin, parts: rest }) {
    return withAccount(accountName, async (db, account) => {
        const now = new Date()
        const parts = [`[${pad(now.getHours())}:${pad(now.getMinutes())}] `, "[", plugin, "] ", ...rest]
        const message = parts.map(part => typeof part === "string" ? en[part] ?? part : String(part)).join("")
        const { rows: [row] } = await db.query(
            "insert into bot_logs (account_id, level, message, parts, plugin) values ($1, $2, $3, $4, $5) returning id, ts",
            [account.id, level, message, JSON.stringify(parts), plugin])
        const line = { id: Number(row.id), ts: row.ts, level, message, parts, plugin }
        await publish(db, `bot:${account.id}`, { v: 1, kind: "log", accountId: account.id, line })
        return { ...line, accountId: account.id }
    })
}

/** The details of each kind `notify` can write, beside the account snapshot. */
const DETAILS = {
    crash_loop: () => ({ failures: 8, lastError: "The bot stopped responding" }),
    incoming_attack: account => ({ attacker: "Raider", castle: `${account.name} Keep`, arrival: new Date(Date.now() + 10 * 60_000).toISOString() }),
    troops_short: account => ({ plugin: "attackSamurai", castle: `${account.name} Keep`, missing: ["Elite demon (level 10)", "Ladder"] }),
    /** Written as kind troops_short too: a shortage that has gone on for 3 days. */
    troops_short_lasting: account => ({ plugin: "attackKhan", castle: `${account.name} Keep`, missing: ["Ladder"], lasting: true }),
    /** Written as kind troops_short too: several plugins short at once, as five were in the first live notices. */
    troops_short_several: account => ({
        plugin: "attackNomads", castle: `${account.name} Keep`, missing: ["Crown of Khan chest"],
        more: ["attackBarronsGreatEmpire", "attackBarronsBurningSands", "attackBarronsEverWinterGlacier", "attackBarronsFirePeaks"]
            .map(plugin => ({ plugin, castle: `${account.name} Watch`, missing: ["Scaling ladder"] })),
    }),
}

function insertNotification({ accountName, kind: detail = "crash_loop" }) {
    const kind = detail.replace(/_(several|lasting)$/, "")
    return withAccount(accountName, async (db, account) => {
        const data = { accountName: account.name, serverLabel: account.label, ...DETAILS[detail](account) }
        const { rows: [row] } = await db.query(
            `insert into notifications (user_id, account_id, kind, data, dedup_key, email_state)
             values ($1, $2, $3, $4, $5, 'skipped') returning id, created_at`,
            [account.owner_id, account.id, kind, JSON.stringify(data), `verify:${Date.now()}`])
        const notification = { id: Number(row.id), kind, data, accountId: account.id, createdAt: row.created_at, readAt: null }
        await publish(db, `personal:user#${account.owner_id}`, { v: 1, kind: "notification", notification })
        return notification
    })
}

/** A Store currency key, as contracts' `StoreCurrency` has it. */
const STORE_CURRENCY = /^[a-z0-9][A-Za-z0-9]{0,63}$/

/** A bot_status row as the API's publicStatus shows it, for the status event a write publishes. */
function statusOf(row) {
    const stored = row.resources
    const figure = value => typeof value === "number" ? value : null
    const session = row.session && (({ last, ...gains }) => gains)(row.session)
    return {
        actualState: row.actual_state, heartbeatAt: row.heartbeat_at, lastError: row.last_error, bannedUntil: row.banned_until,
        pluginStates: row.plugin_states, castles: stored?.castles ?? [], commanders: stored?.commanders ?? null, gamePresets: stored?.gamePresets ?? [],
        resources: stored && {
            food: figure(stored.food), mead: figure(stored.mead), cash: figure(stored.cash), gold: figure(stored.gold),
            aquamarine: figure(stored.aquamarin_name), attackDailyCount: figure(stored.attackDailyCount), reportedAt: stored.reportedAt,
        },
        storeBalances: Object.fromEntries(Object.entries(stored?.resources ?? {}).filter(([currency, balance]) => Number.isFinite(balance) && STORE_CURRENCY.test(currency))),
        readBack: stored?.readBack ?? null, bladeCoast: stored?.bladeCoast ?? null, autoStation: stored?.autoStation ?? null, rift: stored?.rift ?? null, session: session ?? null,
    }
}

function storeActualState({ accountName, state }) {
    return withAccount(accountName, async (db, account) => {
        const { rows: [row] } = await db.query("update bot_status set actual_state = $2 where account_id = $1 returning *", [account.id, state])
        const status = statusOf(row)
        await publish(db, `personal:user#${account.owner_id}`, { v: 1, kind: "status", accountId: account.id, status })
        return status
    })
}

/** Stores a worker report for the account, as the runner's store does, and publishes the status event with it. `resources: null` clears the report. */
function insertResources({ accountName, resources }) {
    return withAccount(accountName, async (db, account) => {
        const stored = resources && { ...resources, reportedAt: new Date().toISOString() }
        const { rows: [row] } = await db.query(
            `insert into bot_status (account_id, resources, heartbeat_at) values ($1, $2, now())
             on conflict (account_id) do update set resources = $2, heartbeat_at = now() returning *`,
            [account.id, stored && JSON.stringify(stored)])
        const status = statusOf(row)
        await publish(db, `personal:user#${account.owner_id}`, { v: 1, kind: "status", accountId: account.id, status })
        return status
    })
}

/** Stores the account's session as the runner's supervisor counts it (contracts `SessionGains` plus its readings), or none for null, and publishes the status. */
function storeSession({ accountName, session }) {
    return withAccount(accountName, async (db, account) => {
        const { rows: [row] } = await db.query(
            `insert into bot_status (account_id, session) values ($1, $2)
             on conflict (account_id) do update set session = $2 returning *`,
            [account.id, session && JSON.stringify(session)])
        const status = statusOf(row)
        await publish(db, `personal:user#${account.owner_id}`, { v: 1, kind: "status", accountId: account.id, status })
        return status
    })
}

/** Stores one plugin's settings as given, the way a record written before an option changed sits in the table. The API would bring it up to date on the way in. */
function storePluginSettings({ accountName, plugin, enabled, options }) {
    return withAccount(accountName, db => db.query(
        `insert into plugin_settings (account_id, plugin_key, enabled, options) values ((select id from game_accounts where name = $1 order by created_at limit 1), $2, $3, $4)
         on conflict (account_id, plugin_key) do update set enabled = $3, options = $4`,
        [accountName, plugin, enabled, JSON.stringify(options)]))
}

/**
 * Replaces the account's problems with `problems`, each `{ plugin, command, error, count, minutesAgo }`, the way the
 * runner's store keeps the game's refusals: one row per plugin, command and error with how often it came.
 */
function storeProblems({ accountName, problems }) {
    return withAccount(accountName, async (db, account) => {
        await db.query("delete from bot_problems where account_id = $1", [account.id])
        for (const { plugin, command, error, count, minutesAgo } of problems) {
            const at = new Date(Date.now() - minutesAgo * 60_000)
            await db.query(
                "insert into bot_problems (account_id, plugin, command, error, count, first_at, last_at) values ($1, $2, $3, $4, $5, $6, $6)",
                [account.id, plugin, command, error, count, at])
        }
    })
}

/**
 * Replaces the hourly refusal counts of every account with `rows`, each `{ accountName, plugin, command, error, count,
 * hoursAgo }`, the way the runner's store counts them. With no rows it leaves none.
 */
function storeProblemHours(rows) {
    return withDatabase(async db => {
        await db.query("delete from problem_hours")
        for (const { accountName, plugin, command, error, count, hoursAgo } of rows)
            await db.query(
                `insert into problem_hours (account_id, hour, plugin, command, error, count)
                 select id, date_trunc('hour', now()) - make_interval(hours => $2), $3, $4, $5, $6 from game_accounts where name = $1`,
                [accountName, hoursAgo, plugin, command, error, count])
    })
}

/**
 * Replaces every ban report with `reports`, each `{ accountName, detectedAt, lastPlayedAt, bannedUntil, snapshot }`, the way
 * the runner's store saves one. Returns their ids. With no reports it leaves none.
 */
function storeBanReports(reports) {
    return withDatabase(async db => {
        await db.query("delete from ban_reports")
        const ids = []
        for (const { accountName, detectedAt, lastPlayedAt = null, bannedUntil = null, snapshot } of reports) {
            const { rows } = await db.query(
                `insert into ban_reports (account_id, detected_at, last_played_at, banned_until, snapshot)
                 select id, $2, $3, $4, $5 from game_accounts where name = $1 returning id`,
                [accountName, detectedAt, lastPlayedAt, bannedUntil, JSON.stringify(snapshot)])
            ids.push(rows[0].id)
        }
        return ids
    })
}

/**
 * Stores the list of shop event `eventId` that a bot on the account's server saw at `seenAt` (ms), the way the
 * runner's StoreDesk keeps a worker's ShopListed message, or drops it for a null `entry`.
 */
function storeShopList({ accountName, eventId, entry, endsAt, seenAt }) {
    return withAccount(accountName, (db, account) => entry === null
        ? db.query("delete from server_shop_events where event_id = $2 and server_id = (select server_id from game_accounts where id = $1)", [account.id, eventId])
        : db.query(
            `insert into server_shop_events (server_id, event_id, entry, ends_at, seen_at) values ((select server_id from game_accounts where id = $1), $2, $3, $4, $5)
             on conflict (server_id, event_id) do update set entry = $3, ends_at = $4, seen_at = $5`,
            [account.id, eventId, JSON.stringify(entry), new Date(endsAt), new Date(seenAt)]))
}

/** Replaces what the wheels won on an account. Each win is { prize, kind, name, wins, amount } with optional wheel, tickets and daysAgo. */
const storeWheelPrizes = ({ accountName, prizes }) => withAccount(accountName, async (db, account) => {
    await db.query("delete from wheel_prizes where account_id = $1", [account.id])
    for (const { wheel = "affluence", daysAgo = 0, prize, kind, name, wins, amount, tickets = wins } of prizes) {
        const at = new Date(Date.now() - daysAgo * 24 * 60 * 60_000)
        await db.query("insert into wheel_prizes (account_id, wheel, day, prize, kind, name, wins, amount, tickets, last_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
            [account.id, wheel, at.toISOString().slice(0, 10), prize, kind, name, wins, amount, tickets, at])
    }
})

module.exports = { databaseUrl, withDatabase, insertLogLine, insertNotification, insertResources, storeActualState, storeBanReports, storePluginSettings, storeProblemHours, storeProblems, storeSession, storeShopList, storeWheelPrizes }

if (require.main === module) {
    const [command, accountName, level, plugin, ...parts] = process.argv.slice(2)
    const run = command === "log" && accountName && ["0", "1", "2"].includes(level) && plugin
        ? insertLogLine({ accountName, level: Number(level), plugin, parts: parts.map(p => /^\d+$/.test(p) ? Number(p) : p) })
        : command === "notify" && accountName && (!level || level in DETAILS) ? insertNotification({ accountName, kind: level }) : undefined
    if (!run) {
        console.error("usage: node dev-db.cjs log <account name> <level 0|1|2> <plugin> <part>...\n       node dev-db.cjs notify <account name> [crash_loop|incoming_attack|troops_short]")
        process.exit(2)
    }
    run.then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error.message); process.exit(1) })
}
