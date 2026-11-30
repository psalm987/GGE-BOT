if (require('node:worker_threads').isMainThread)
    return module.exports = {
        pluginOptions: [
            {
                type: "Channel",
                key: "channelID"
            },
            {
                type: "Channel",
                key: "stormChannelID"
            },
            {
                type: "Checkbox",
                key: "mentionEveryone"
            }
        ]
    }

const { botConfig, i18n, events, playerInfo } = require("../../ggeBot.js")
const { KingdomID, castles: ownCastles } = require("../../protocols.js")
const { createLayout } = require("../../imageGen.js")
const { clientReady, client, findMember } = require("./discord.js")
require("../incoming.js")

const pluginOptions = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}

const alertedKingdoms = [0, 1, 2, 3, 4]
const attackRed = 0xed4245
const cancelledGrey = 0x95a5a6
const pictureName = "attack.png"

const unknownFigure = () => i18n.__("incomingUnknown")
const countSoldiers = units => units.reduce((total, unit) => unit.unitInfo?.role ? total + unit.amount : total, 0)

/** A Discord field refuses an empty value, so an empty name reads as its fallback. */
const textOr = (value, fallback) => String(value ?? "").trim() || fallback
const escapeMarkdown = text => text.replace(/[\\*_~|`>[\]()]/g, "\\$&")
const castleName = ({ targetCastle }) => textOr(targetCastle.extraData[7], `${targetCastle.x}:${targetCastle.y}`)

function troopsInside({ kingdom, defender, targetCastle }) {
    if (defender.ownerID != playerInfo.playerID)
        return unknownFigure()
    const castle = ownCastles.find(castle => castle.kingdomID == kingdom && castle.id == targetCastle.extraData[0])
    if (!castle?.unitInventory)
        return unknownFigure()
    const count = String(countSoldiers(castle.unitInventory))
    return Number.isFinite(castle.unitsSyncedAt)
        ? `${count} (${i18n.__("incomingTroopsRead")} <t:${Math.round(castle.unitsSyncedAt / 1000)}:R>)`
        : count
}

const defenderName = ({ name = "" }) => botConfig.externalEvent ? String(name).replace(/_[^_]+$/, '') : name

function incomingEmbed(/** @type {import("../incoming.js").IncomingAttack} */ attack, { cancelled = false } = {}) {
    const { attacker, defender, targetCastle } = attack
    const field = (key, value) => ({ name: i18n.__(key), value: String(value), inline: false })
    const name = value => escapeMarkdown(textOr(value, unknownFigure()))
    const alliance = textOr(attacker.allianceName, "")
    const attackerName = alliance ? `${name(attacker.name)} (${escapeMarkdown(alliance)})` : name(attacker.name)
    return {
        title: i18n.__(cancelled ? "incomingCancelled" : "incomingEmbedTitle"),
        color: cancelled ? cancelledGrey : attackRed,
        fields: [
            field("incomingDefender", name(defenderName(defender))),
            field("incomingAttacker", attackerName),
            field("incomingLocation", escapeMarkdown(castleName(attack))),
            field("incomingKingdom", i18n.__(KingdomID[attack.kingdom])),
            field("incomingCoordinates", `${targetCastle.x}:${targetCastle.y}`),
            ...cancelled ? [] : [field("incomingRemaining", `<t:${Math.round(attack.arrivesAt / 1000)}:R>`)],
            field("incomingAttackSize", attack.army ?? unknownFigure()),
            field("incomingTroops", troopsInside(attack)),
        ],
        ...attack.waves && { image: { url: `attachment://${pictureName}` } },
    }
}

/** The post for each attack, by movement id, so a later sighting of its army can add the picture. */
const posts = new Map()

const layoutFile = ({ left, middle, right, courtyard }) => ({
    attachment: createLayout(left, middle, right, courtyard),
    name: pictureName
})
/** The pending reminder timers for each attack, by movement id. */
const reminders = new Map()
const stopReminders = movementId => {
    reminders.get(movementId)?.forEach(clearTimeout)
    reminders.delete(movementId)
}

const isAway = member => !["online", "dnd"].includes(member.presence?.status)

events.on("incoming:updated", async (/** @type {import("../incoming.js").IncomingAttack} */ attack) => {
    const message = await posts.get(attack.movementId)
    if (message?.attachments.size != 0)
        return
    posts.set(attack.movementId, message.edit({
        content: message.content,
        embeds: [incomingEmbed(attack)],
        files: [layoutFile(attack.waves)]
    }).catch(e => (console.warn(e), message)))
})
events.on("incoming:cancelled", async (/** @type {import("../incoming.js").IncomingAttack} */ attack) => {
    stopReminders(attack.movementId)
    const message = await posts.get(attack.movementId)
    if (!message)
        return
    await message.edit({
        content: message.content,
        embeds: [incomingEmbed(attack, { cancelled: true })]
    }).catch(console.warn)
})
events.on("incoming:cleared", (/** @type {import("../incoming.js").IncomingAttack} */ attack) => {
    stopReminders(attack.movementId)
    posts.delete(attack.movementId)
})

events.on("incoming:new", async (/** @type {import("../incoming.js").IncomingAttack} */ attack) => {
    await clientReady

    if (!alertedKingdoms.includes(attack.kingdom))
        return

    const timeLeft = (attack.arrivesAt - Date.now()) / 1000

    try {
        var channelAlert = await client.channels.fetch(pluginOptions.channelID)
    }
    catch (e) {
        console.warn(e)
    }
    try {
        if (pluginOptions.stormChannelID)
            var channelAquaAlert = await client.channels.fetch(pluginOptions.stormChannelID)
    }
    catch (e) {
        console.warn(e)
    }

    const channel = attack.kingdom == KingdomID.stormIslands && pluginOptions.stormChannelID ? channelAquaAlert : channelAlert

    if (channel == undefined)
        return

    const targetName = defenderName(attack.defender)
    const member = channelAlert && await findMember(channelAlert, targetName)
    const mention = member?.displayName ? `<@${member.id}> ` : ``
    const summary = `${i18n.__("incomingOn")}${escapeMarkdown(castleName(attack)).replace(/@/g, "@\u200b")}`
    const data = {
        content: [summary, mention + (pluginOptions.mentionEveryone ? " @everyone" : "")].filter(Boolean).join("\n"),
        embeds: [incomingEmbed(attack)]
    }

    data.mentions = { users: member?.displayName ? [member.id] : [], everyone: Boolean(pluginOptions.mentionEveryone) }

    if (attack.waves)
        data.files = [layoutFile(attack.waves)]

    const post = channel.send(data).catch(e => {
        console.warn(e?.message ?? e)
    })
    posts.set(attack.movementId, post)
    await post

    if (!channelAlert)
        return

    if (member && attack.kingdom != KingdomID.stormIslands && isAway(member)) {
        const spreadAlert = async () => {
            const current = await findMember(channelAlert, targetName)
            if (current && isAway(current))
                await channelAlert.send({ content: `<@${current.id}> `, mentions: { users: [current.id] } })
        }
        reminders.set(attack.movementId, [4, 3, 2, 1.5].map(divisor =>
            setTimeout(() => spreadAlert().catch(console.warn), timeLeft * 1000 / divisor).unref()))
    }
})
