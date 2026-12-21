# PALACE (ggebot-production.up.railway.app): shop refills

Researched 2026-12-20 with the account in `credentials/inspirations.json`. Only the login request sent data. The landing page, the dashboard page and its script (`/static/dashboard/dashboard.js`) were read with GET requests. Nothing was saved, started, linked or bought. This note covers only how PALACE configures shop buying, for the Store refill work.

## Product

- **What it is:** a hosted Goodgame Empire bot, "PALACE – Automate Your Empire".
- **Pages:** a landing page with login and register (username and password only, `POST /api/login` and `/api/register` with `{username, password}` as JSON) and a `/dashboard` app. Everything else redirects to the landing page until you log in.
- **Plans:**
  - **Lite:** €7.50 a month. Baron, recruiting, healing, personal send-out and Rift modules.
  - **Full:** €15 a month. Every event, utility and attack module.
  - **Alliance add-on:** €15 a month. Incoming-attack monitoring with Discord alerts.
- **Shop pitch:** the landing page sells shop buying as "Auto shopping: Don't want to have to buy a ton of tools every so often? Worry not; Palace has got that covered."

## How a shop is configured

Every shop module uses one settings shape. They are the Armourer (`armorer_bot`), the Nomad and Samurai shops (`nomad_shop`, `samurai_shop`), the Rift shop (`rift_shop`), the Nomad and Samurai event modules (`nomad_bot`, `samurai_bot`) and `mbs_bot`.

| List | Rows | Meaning |
|---|---|---|
| Buy, or "Buy once" for event shops | `items: [{ item_id, stacks }]` | Buy each row once a round. The list shows "the cost of one round", or "once" for event shops. |
| Refill | `refill_items: [{ item_id, min_amount, stacks }]` | "Buy when below": while the stock of the item is below `min_amount`, buy `stacks` stacks. The list shows the cost "if every row is refilled once". |

- **Rows come from the shop's own catalog,** in an item grid (`ui.shop.items`).
- **New rows** start at a 1,000 minimum and 1 stack for the Armourer, and a 100 minimum and 1 stack for event shops. Event shops allow at most 99 stacks a row.
- **Only refillable packages** can be refill rows, that is troop or tool packages. A shop with none says "This shop has no troop or tool packages that a refill can use."
- **The Armourer's rows can name a castle** (`castles`, picked by area id). Its hint: "Buys while your stock is below the amount, a stack at a time."
- **Event shop hints:**
  - Samurai: "Items bought again whenever the castle's stock is below the set amount."
  - Nomad: "Only buys when inventory is below the set amount."
- **The refill interval** (`refill_interval`) is dropped when settings are prepared, so the refill check isn't something the player sets.

## What it means for us

- **Our Armourer (`buyTools`)** already keeps a stock: castle, tool and a level. PALACE's refill row adds a trigger below the level and a fixed buy size in stacks.
- **Our event shops** (`eventShopBlacksmith`, `eventShopNomadKhan`, `eventShopSamurai`) buy packages by count ("most"), on a rule such as "at the event's start". They have no stock-based refill.
- **PALACE configures this in module settings,** with an item grid. We'd put the same rows on the Store's own item cards, as asked on 2026-12-20.
