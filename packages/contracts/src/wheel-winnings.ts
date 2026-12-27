import * as z from "zod"
import { Id } from "./schemas.ts"
import { Wheel, WheelPrizeKind } from "./worker-messages.ts"

/** How far back winnings count, in whole UTC days with today as the last one. */
export const WHEEL_PERIOD_DAYS = { today: 1, week: 7, month: 30, all: null } as const
export const WheelPeriod = z.enum(["today", "week", "month", "all"])
export type WheelPeriod = z.infer<typeof WheelPeriod>

/** Every wheel when `wheel` is left out. */
export const WheelWinningsInput = Id.extend({ period: WheelPeriod, wheel: Wheel.optional() })

/** One prize and how much of it was won: `wins` spins paid it, `amount` in all. `name` is the game's English name. */
export const WheelWin = z.object({ prize: z.string(), kind: WheelPrizeKind, name: z.string(), wins: z.number().int(), amount: z.number().int() })
export type WheelWin = z.infer<typeof WheelWin>

export const WheelWinnings = z.object({
    /** The first UTC day with a win, `YYYY-MM-DD`, and the wheels that ever won, whatever the period and wheel asked for. */
    since: z.string().nullable(),
    wheels: z.array(Wheel),
    /** The most won first. */
    prizes: z.array(WheelWin),
    wins: z.number().int(),
    tickets: z.number().int(),
})
export type WheelWinnings = z.infer<typeof WheelWinnings>
