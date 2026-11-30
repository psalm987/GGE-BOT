import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import { channelIdFrom, channelStep } from "../src/discord-channel.ts"

const ID = "111111111111111111"
const lists = (channelIds: string[] = [], pendingChannelIds: string[] = []) => ({ channelIds, pendingChannelIds })

describe("channelIdFrom", () => {
    test("a pasted channel link becomes its channel ID", () => {
        expect(channelIdFrom(`https://discord.com/channels/222222222222222222/${ID}`)).toBe(ID)
        expect(channelIdFrom(`https://ptb.discord.com/channels/222222222222222222/${ID}/333333333333333333`)).toBe(ID)
        expect(channelIdFrom(` https://canary.discordapp.com/channels/222222222222222222/${ID}/ `)).toBe(ID)
    })

    test("anything else is kept as typed, without the spaces around it", () => {
        expect(channelIdFrom(` ${ID} `)).toBe(ID)
        expect(channelIdFrom("#alerts")).toBe("#alerts")
        expect(channelIdFrom("https://example.com/channels/1/2")).toBe("https://example.com/channels/1/2")
    })
})

describe("channelStep", () => {
    test("an empty field asks for nothing, and a value that isn't an ID says so", () => {
        expect(channelStep({ value: "", lists: lists() })).toBe("empty")
        expect(channelStep({ value: "general", lists: lists() })).toBe("invalid")
        expect(channelStep({ value: "12345", lists: lists(), listFailed: true })).toBe("invalid")
    })

    test("a valid ID is checking until the list arrives, and says so when the list can't be read", () => {
        expect(channelStep({ value: ID, lists: undefined })).toBe("checking")
        expect(channelStep({ value: ID, lists: undefined, listFailed: true })).toBe("listFailed")
    })

    test("a verified channel is verified, and an unverified one offers Verify", () => {
        expect(channelStep({ value: ID, lists: lists([ID]) })).toBe("verified")
        expect(channelStep({ value: ID, lists: lists() })).toBe("unverified")
    })

    test("a code just asked for, or one the server still holds after a reload, waits for the code", () => {
        expect(channelStep({ value: ID, lists: lists(), asked: ID })).toBe("waiting")
        expect(channelStep({ value: ID, lists: lists([], [ID]) })).toBe("waiting")
        expect(channelStep({ value: ID, lists: lists([], ["999999999999999999"]), asked: "999999999999999999" })).toBe("unverified")
        expect(channelStep({ value: ID, lists: lists([ID], [ID]), asked: ID })).toBe("verified")
    })
})

test("while a code is waiting, the button that sends a new code never reads the same as Confirm", () => {
    const catalogs = new URL("../../../packages/i18n/catalogs/", import.meta.url)
    for (const locale of readdirSync(catalogs)) {
        const client = JSON.parse(readFileSync(new URL(`${locale}/client.json`, catalogs), "utf8")) as Record<string, string>
        expect(client["discordVerify.resend"], locale).toEqual(expect.any(String))
        expect(client["discordVerify.resend"], locale).not.toBe(client["discordVerify.confirm"])
    }
})
