import { Histogram } from "prom-client"

const durations = new Histogram({
    name: "api_procedure_duration_seconds",
    help: "oRPC procedure time, by app, procedure and outcome.",
    labelNames: ["app", "procedure", "outcome"] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.4, 0.6, 1, 2.5, 5, 10],
})

/**
 * A `clientInterceptors` entry for one RPCHandler. fastify-metrics sees every call as the one `/rpc/*` route, so the procedure
 * is timed here instead. Only a matched procedure reaches this, so the label set is the router's own paths.
 */
export const timeProcedures = (app: "client" | "admin") =>
    async ({ path, next }: { path: readonly string[], next: () => Promise<unknown> }) => {
        const stop = durations.startTimer({ app, procedure: path.join(".") })
        try {
            const result = await next()
            stop({ outcome: "ok" })
            return result
        } catch (error) {
            stop({ outcome: "error" })
            throw error
        }
    }
