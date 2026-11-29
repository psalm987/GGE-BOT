import { CheckCircleFilled } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Button, Flex, Input, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { CHANNEL_CODE, DiscordChannelId } from "@gge/contracts"
import { messageOf, palette } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"

/** Whether the player has proved they control this channel. False until the list loads, and for anything that isn't a channel ID. */
export function useChannelVerified(channelId: string | undefined) {
    const verified = useQuery(orpc.account.verifiedDiscordChannels.queryOptions())
    return Boolean(channelId && verified.data?.channelIds.includes(channelId))
}

type Props = { id?: string; value?: string; onChange?: (value: string) => void; placeholder?: string }

/**
 * A Discord channel ID field. Once the ID is a channel ID that isn't verified yet it offers Verify: the bot posts a
 * code in that channel and the player types it back. A verified channel says so.
 */
export function DiscordChannelInput({ id, value = "", onChange, placeholder }: Props) {
    const { t } = useTranslation("client")
    const [asked, setAsked] = useState<string>()
    const [code, setCode] = useState("")
    const list = useQuery(orpc.account.verifiedDiscordChannels.queryOptions())
    const verified = useChannelVerified(value)
    const valid = DiscordChannelId.safeParse(value).success
    const ask = useMutation(orpc.account.requestDiscordChannelCode.mutationOptions({ onSuccess: () => { setAsked(value); setCode("") } }))
    const confirm = useMutation(orpc.account.confirmDiscordChannelCode.mutationOptions({
        onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.account.verifiedDiscordChannels.queryKey() }),
    }))
    const error = ask.error ?? confirm.error
    const waitingForCode = asked === value && !verified
    const change = (next: string) => {
        ask.reset()
        confirm.reset()
        onChange?.(next.trim())
    }
    return (
        <Flex vertical gap={8}>
            <Input id={id} value={value} onChange={event => change(event.target.value)} inputMode="numeric" autoComplete="off" maxLength={20} placeholder={placeholder ?? "123456789012345678"} />
            {valid && verified && (
                <Typography.Text role="status" style={{ color: palette.emerald }}><CheckCircleFilled aria-hidden /> {t("discordVerify.verified")}</Typography.Text>
            )}
            {valid && list.data && !verified && (
                <>
                    <Typography.Text type="secondary">{t("discordVerify.unverified")}</Typography.Text>
                    <Flex gap={8} wrap>
                        <Button htmlType="button" loading={ask.isPending} onClick={() => ask.mutate({ channelId: value })}>{t("discordVerify.button")}</Button>
                    </Flex>
                </>
            )}
            {valid && waitingForCode && (
                <>
                    <Typography.Text role="status">{t("discordVerify.sent")}</Typography.Text>
                    <Flex gap={8} wrap>
                        <Input aria-label={t("discordVerify.codeLabel")} placeholder={t("discordVerify.codeLabel")} value={code} onChange={event => setCode(event.target.value.trim())}
                            inputMode="numeric" autoComplete="one-time-code" maxLength={CHANNEL_CODE.digits} style={{ flex: "1 1 120px", minWidth: 0, maxWidth: 200 }} />
                        <Button htmlType="button" type="primary" loading={confirm.isPending} disabled={code.length !== CHANNEL_CODE.digits}
                            onClick={() => confirm.mutate({ channelId: value, code })}>{t("discordVerify.confirm")}</Button>
                    </Flex>
                </>
            )}
            {error && <Typography.Text type="danger" role="alert">{messageOf(error)}</Typography.Text>}
        </Flex>
    )
}
