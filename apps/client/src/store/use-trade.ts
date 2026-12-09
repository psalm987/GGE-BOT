import { useState } from "react"
import type { StoreTradeAnswer } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { phaseOf, type TradePhase } from "./store-model.ts"

export function useTrade(send: (requestId: string) => Promise<StoreTradeAnswer>, onSettled: () => void) {
    const [requestId, setRequestId] = useState(() => crypto.randomUUID())
    const [phase, setPhase] = useState<TradePhase>({ step: "idle" })

    async function press() {
        if (phase.step === "waiting" || phase.step === "done" || phase.step === "unknown") return
        setPhase({ step: "waiting" })
        try {
            setPhase(phaseOf(await send(requestId)))
            onSettled()
        } catch (error) {
            setPhase({ step: "failed", message: messageOf(error) })
        }
    }
    function startNewOrder() {
        setRequestId(crypto.randomUUID())
        setPhase({ step: "idle" })
    }
    return { phase, press: () => void press(), startNewOrder }
}
