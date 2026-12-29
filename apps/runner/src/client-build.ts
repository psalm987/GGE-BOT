import { readFile, writeFile } from "node:fs/promises"
import { fetchClientBuild } from "./game-data.ts"

const FOLLOW_MS = 10 * 60_000
/** The first wait after a failed lookup, doubled for each further failure up to FOLLOW_MS. */
const RETRY_MS = 15_000

/**
 * Follows the game's client releases: `config.gameClientBuild` is the build each bot announces when it starts. The last
 * build read is kept in `file`, because a runner that boots before the network works would otherwise announce the bot's
 * built-in one, which the game refuses once it is out of date.
 */
export class ClientBuild {
    private readonly deps: {
        config: { gameClientBuild?: number }
        file: string
        lookUp?: () => Promise<number | undefined>
        log?: Pick<Console, "log" | "warn">
    }
    private timer?: NodeJS.Timeout
    private looking?: Promise<void>
    private lookedAt = 0
    private failures = 0
    private stopped = false

    constructor(deps: ClientBuild["deps"]) {
        this.deps = deps
    }

    async start() {
        const saved = Number(await readFile(this.deps.file, "utf8").catch(() => ""))
        if (Number.isInteger(saved) && saved > 0)
            this.deps.config.gameClientBuild = saved
        await this.look()
    }

    /** The game refused a bot's build. Many bots are refused together, so a lookup made just now is not repeated. */
    refused() {
        if (Date.now() - this.lookedAt >= RETRY_MS)
            void this.look()
    }

    stop() {
        this.stopped = true
        clearTimeout(this.timer)
    }

    private look() {
        return this.looking ??= this.lookNow().finally(() => { this.looking = undefined })
    }

    private async lookNow() {
        const { config, file, lookUp = fetchClientBuild, log = console } = this.deps
        clearTimeout(this.timer)
        this.lookedAt = Date.now()
        const build = await lookUp()
        this.failures = build ? 0 : this.failures + 1
        if (!build)
            log.warn(`reading the game's client build failed; bots announce ${config.gameClientBuild ?? "the built-in one"}`)
        else if (build !== config.gameClientBuild) {
            log.log(`game client build ${build}`)
            config.gameClientBuild = build
            await writeFile(file, String(build)).catch(error => log.warn("saving the game's client build failed", error))
        }
        if (this.stopped)
            return
        this.timer = setTimeout(() => void this.look(), build ? FOLLOW_MS : Math.min(FOLLOW_MS, RETRY_MS * 2 ** (this.failures - 1)))
        this.timer.unref()
    }
}
