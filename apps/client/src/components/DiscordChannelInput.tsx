import { CheckCircleFilled } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Button, Flex, Input, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { CHANNEL_CODE } from "@gge/contracts"
import { messageOf, palette } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { channelIdFrom, channelStep } from "../discord-channel.ts"

export function useChannelVerified(channelId: string | undefined) {
    const verified = useQuery(orpc.account.verifiedDiscordChannels.queryOptions())
    return Boolean(channelId && verified.data?.channelIds.includes(channelId))
}

const refreshLists = () => queryClient.invalidateQueries({ queryKey: orpc.account.verifiedDiscordChannels.queryKey() })

const errorCode = (error: unknown) => (error as { data?: { code?: unknown } } | null)?.data?.code

type Props = { id?: string; value?: string; onChange?: (value: string) => void; placeholder?: string }

export function DiscordChannelInput({ id, value = "", onChange, placeholder }: Props) {
    const { t } = useTranslation("client")
    const [asked, setAsked] = useState<string>()
    const [code, setCode] = useState("")
    const lists = useQuery(orpc.account.verifiedDiscordChannels.queryOptions())
    const step = channelStep({ value, lists: lists.data, listFailed: lists.isError, asked })
    const ask = useMutation(orpc.account.requestDiscordChannelCode.mutationOptions({
        onSuccess: (_, { channelId }) => {
            setAsked(channelId)
            setCode("")
        },
        // The bot may still post a code it was slow to send, so the code box stays open for it.
        onError: (error, { channelId }) => { if (errorCode(error) === "DISCORD_BOT_SLOW") setAsked(channelId) },
        onSettled: refreshLists,
    }))
    const confirm = useMutation(orpc.account.confirmDiscordChannelCode.mutationOptions({ onSuccess: refreshLists }))
    const error = ask.error ?? confirm.error
    const change = (next: string) => {
        ask.reset()
        confirm.reset()
        onChange?.(channelIdFrom(next))
    }
    const canConfirm = code.length === CHANNEL_CODE.digits && !confirm.isPending
    const sendCode = () => {
        confirm.reset()
        ask.mutate({ channelId: value })
    }
    return (
        <Flex vertical gap={8}>
            <Input id={id} value={value} onChange={event => change(event.target.value)} inputMode="numeric" autoComplete="off" placeholder={placeholder ?? "123456789012345678"} />
            {step === "invalid" && <Typography.Text type="danger">{t("discordVerify.invalid")}</Typography.Text>}
            {step === "listFailed" && <Typography.Text type="danger" role="alert">{t("discordVerify.listFailed")}</Typography.Text>}
            {step === "verified" && (
                <Typography.Text role="status" style={{ color: palette.emerald }}><CheckCircleFilled aria-hidden /> {t("discordVerify.verified")}</Typography.Text>
            )}
            {step === "unverified" && (
                <>
                    <Typography.Text type="secondary">{t("discordVerify.unverified")}</Typography.Text>
                    <Flex gap={8} wrap>
                        <Button htmlType="button" loading={ask.isPending} onClick={sendCode}>{t("discordVerify.button")}</Button>
                    </Flex>
                </>
            )}
            {step === "waiting" && (
                <>
                    <Typography.Text role="status">{t("discordVerify.sent")}</Typography.Text>
                    <Flex gap={8} wrap>
                        <Input aria-label={t("discordVerify.codeLabel")} placeholder={t("discordVerify.codeLabel")} value={code} onChange={event => setCode(event.target.value.trim())}
                            onPressEnter={event => {
                                event.preventDefault()
                                if (canConfirm)
                                    confirm.mutate({ channelId: value, code })
                            }}
                            inputMode="numeric" autoComplete="one-time-code" maxLength={CHANNEL_CODE.digits} style={{ flex: "1 1 120px", minWidth: 0, maxWidth: 200 }} />
                        <Button htmlType="button" type="primary" loading={confirm.isPending} disabled={code.length !== CHANNEL_CODE.digits}
                            onClick={() => confirm.mutate({ channelId: value, code })}>{t("discordVerify.confirm")}</Button>
                        <Button htmlType="button" type="link" loading={ask.isPending} onClick={sendCode}>{t("discordVerify.resend")}</Button>
                    </Flex>
                </>
            )}
            {error && <Typography.Text type="danger" role="alert">{messageOf(error)}</Typography.Text>}
        </Flex>
    )
}
