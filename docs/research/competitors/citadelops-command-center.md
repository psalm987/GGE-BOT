# CitadelOps Command Center: research with a linked game account

Researched 2026-12-08. This doc adds to [citadelops.md](citadelops.md), which covers pricing, sign-up, the public site, and the guide text from passes without a game account. This pass linked a real game account, so it describes the Command Center as it is, not as the guide describes it. It does not repeat the earlier doc. It ends with a comparison against GGE-BOT and a list of UI changes for our player app.

All evidence is local and gitignored. In this doc, `deep/` means `.audit/citadelops/2026-12-08-deep/out/`. The doc has no images, because the screenshots show CitadelOps branding and game art.

## Scope and method

- **What was linked.** Our disposable CitadelOps login added the game account "poison ivy" on world India (IN1), with **Start now** off (`deep/log.txt`, the `POST /api/hosted/accounts` line at 21:06:00 UTC).
- **One game login, then a trial lock.** Enabling the account at 21:12:04 UTC logged into the game at 21:12:16 UTC (`observedAt` in `deep/runtime-api/api_hosted_accounts.json`). CitadelOps then set the status to "License expired" with the detail "This game account is in a free trial on another CitadelOps account" (`trial.state: "locked"`, `deep/pages/42-card-expired.txt`). The runtime shut down.
- **Saved-state mode.** The Command Center then opened in "Offline · saved state", from one checkpoint taken as the runtime shut down (`checkpointReason: "drain"` in `deep/runtime-api/api_hosted_accounts_ACCT_dashboard.json`). A banner reads "Settings remain available; reconnect to resume automations". Every page and every routine panel stayed readable (`deep/pages/43-cc-after.txt`).
- **What was blocked.** A request filter let through only the account create, enable, and disable. It blocked 14 writes (`grep BLOCKED deep/log.txt`):
  - 1 early `POST …/actions/enable`
  - 2 `PUT …/config/automation.enabled`, from clicks on the Auto Bird and Auto Station header chips
  - 11 `PUT …/config/scheduler`, which the app sends by itself when some pages load (9 in the main pass, 2 more during the dropdown pass)
- **Nothing ran.** No routine was turned on. The checkpoint lists every routine as `enabled: false` (`checkpoint.state.automations`). The only runtime operations were six reads of battle report summaries (`checkpoint.operations`). The account was disabled at 22:18:53 UTC and stays disabled (`deep/pages/51-card-disabled.txt`).
- **Evidence folders.**
  - `deep/shots/` and `deep/pages/`: the account center
  - `deep/cc/`: every Command Center page and tab, with `deep/cc-nav.json` for the sidebar
  - `deep/routines/`: the 24 routine panels in Simple, Advanced, and Guide views. Five were captured again in a second pass (see [Every routine](#every-routine))
  - `deep/extra/`: header chips, preset editors, Equipment, Commanders, My Stats, phone widths
  - `deep/selectors/`: a later pass that opened every dropdown (see [What the evidence could not show](#what-the-evidence-could-not-show))
  - `deep/runtime-api/`: the JSON the app read, including the full configuration with defaults

Times in `log.txt` and the API are UTC. The UI shows local time, which was UTC+1, so 21:12 UTC appears as 10:12 PM.

## Information architecture

### The account center

The account center has four top tabs: **Game accounts**, **Billing & credits**, **Profile & security**, and **Setup guide**. Its header also has **Open Discord**, a credits chip ("0 credits"), a **Command Center** button, an account switcher that shows the account name and status, a theme button, and the avatar menu (`deep/shots/10-accounts-with-ivy.jpg`).

**Game accounts** is a grid of cards under the line "Open an account to manage its tasks". With no account it shows "No accounts here yet. New accounts start on the regular version." (`deep/pages/01-accounts.txt`).

**The add dialog** asks for an account nickname (32 characters, "Shown only inside CitadelOps"), the game, the game world, the game username, and the game password ("Encrypted before it is stored"). A **Start now** switch is off by default, with the note "Creating without starting uses no credit" (`deep/pages/02-add-dialog.txt`). The password field shows "Enter the game password." when it is empty (`deep/pages/02c-filled-no-password.txt`).

**The account card** holds, top to bottom (`deep/shots/10-accounts-with-ivy.jpg`):

| Row | Content | Action |
|---|---|---|
| Identity | Letter avatar, nickname, world code and name ("IN1 · India") | |
| Chips | Access role ("Owner"), status ("Disabled"), "Active in dashboard" | |
| Activity | "Updated Dec 8, 10:06 PM" | |
| Game login | "Game login · Saved" or "Game login · Logged in" | **Update** |
| Ownership | "You own this account" | **Manage access** |
| Trial or license | One line that depends on the state, below | **Start free trial** while untried |
| Channel | "Regular" (the stable worker channel) | |
| Footer | **Auto-renew** switch, "1 credit / 30 days", a "⋯" menu | **Open** |

The "⋯" menu holds **Enable**, **Reconnect**, and **Delete account** (`deep/pages/30-card-menu.txt`).

The status chip and the trial line change with the account state:

| State | Status chip | Trial line | Evidence |
|---|---|---|---|
| Created, never enabled | Disabled | "Free 7-day trial. It starts at the first successful game login." | `deep/pages/10-accounts-with-ivy.txt` |
| Enabling | Connecting | "Your free trial starts when the game login succeeds." | `deep/pages/40-after-enable.txt` |
| Trial held elsewhere | License expired | "This game account is in a free trial on another CitadelOps account. You can run it here after that trial ends." | `deep/pages/42-card-expired.txt` |
| Disabled after the lock | Disabled | Same as above | `deep/pages/51-card-disabled.txt` |

When the license expired, the header switcher also gained a **Reconnect** button.

**Dialogs from the card:**

- **Update game login** has the world, username, and password, with the line "Saved now, used the next time the account is enabled." The footer reads "No changes" with **Cancel** and a disabled **Save changes** (`deep/pages/31-update-login.txt`).
- **Manage access** adds a person by "Existing CitadelOps username" at a "New access level" (default **Editor**), with a "What each role can do" disclosure. "People with access" lists each person with an **Access level** dropdown (the owner shows "Admin" and an "Owner" crown). It has the same "No changes / Cancel / Save changes" footer (`deep/shots/32-manage-access.jpg`). The account record carries seven permissions: `manageSettings`, `manageRuntime`, `manageCredentials`, `manageBilling`, `deleteAccount`, `manageAccess`, and `managePvpOptIn` (`deep/runtime-api/api_hosted_accounts.json`).
- **Start free trial** failed with "Failed to fetch" and an **Open Discord** link (`deep/pages/33-start-trial.txt`).
- **Disable** asks "Disable poison ivy? All automations pause until you enable this account again. Enabling reconnects the game account and may take a while." with **Keep running** and **Disable poison ivy** (`deep/pages/50-disable-confirm.txt`).

### The Command Center shell

**Empty state.** Before the bot had run, **Open** led to "poison ivy has no dashboard data yet. Enable the account in Game accounts and the command center opens as soon as its bot is up." with **Enable account** and **Back to Game accounts** (`deep/pages/20-cc-home.txt`).

**Offline state.** After the lock, every page shows an amber banner ("Offline · saved state", **Reconnect**). A toast at the bottom also reads "Runtime offline. Showing the last checkpoint from N minutes ago (taken as the runtime shut down). This game account is in a free trial on another CitadelOps account" with **Reconnect now** (`deep/cc/02-automation.jpg`).

**The header** is one row of chips, then icon buttons on the right (`deep/cc/02-automation.jpg`, `deep/extra/30-phone-automation.txt`):

| Item | What it shows or does |
|---|---|
| Connection chip | "Offline · saved state" |
| Attack counter | "Attacks today · 0 · last count Dec 8" |
| Auto Bird chip | "Auto Bird · Off", a trash button ("Clear Auto Bird cycle tracking") and a gear |
| Auto Station chip | "Auto Station · Off · game disconnected" and a gear |
| Layers button | Not identified. Inferred to be the worker channel switch, since `api_portal-context.json` has `runtimeSwitchingAvailable: true` |
| Stop and Restart | Runtime controls (the phone header text names them "Stop" and "Restart") |
| Account picker | Account name with a status icon |
| Theme and avatar | |

Clicking the Auto Bird chip opens **Auto Bird cycles**, a popover with one row per castle: castle, kingdom, "Not started", and buttons for a timed pause, a resend, and a refresh. Its help text reads "Click a castle to pause or resume. Right-click or use the timer for a timed pause. Resend scans fresh troops and a target. Birds already away continue their journey." The click also tried to turn Auto Bird on, which we blocked, and the popover showed "Couldn't turn on: the game couldn't complete the request. Auto Bird is still off." with **Retry** and **More recovery options** (`deep/extra/03-header-01-auto-bird-off-click-to-turn-on-right-cli.jpg`). The Auto Station chip did the same (`deep/extra/03-header-04-auto-station-off-click-to-turn-on-right-.txt`).

The gears open **Auto Bird Settings** and **Auto Station Settings**, which are the same panels as those routines (`deep/extra/01-auto-bird-settings.txt`, `deep/extra/02-auto-station-settings.txt`).

**The sidebar** has two groups (`deep/cc-nav.json`, `deep/pages/43-cc-after.txt`):

- **Operations** (17 pages): Castle, Automation, Live Ops, Feature Stats, Event worlds, Attack Presets, Defense Presets, Hall of Legends, Equipment, Commanders, PvP Leaderboard, PvP Coach, My Stats, Alliance Targets, Alliance Discord bot, World Intel, Rift Raid.
- **System** (4 pages): Settings, Logs, What's new, Support.

Each page is a query on one route: `/dashboard?view=<page>`. Castle is plain `/dashboard`. **System** sits at the bottom of the sidebar. Closed, it is one row of four icon buttons. Open, it lists the four pages and the Operations list scrolls above it (`deep/extra/23-settings-full.jpg`). Event worlds is new since the November guide. No routine has its own sidebar entry.

**At phone width** the sidebar becomes a drawer behind a menu button, titled "CitadelOps Command Center" (`deep/extra/32-phone-menu.jpg`). The header keeps only the menu button, the logo, a short connection chip ("Offline"), the account picker, and the avatar (`deep/extra/30-phone-automation.jpg`).

### How an account is picked

There are three ways:

1. The **Open** button on an account card.
2. The account switcher in the account center header, which shows the account's status.
3. The account picker in the Command Center header.

With one account, the switcher listed only "poison ivy · Disabled" (`deep/pages/11-switcher.txt`). The Command Center button in the account center header leads to the picked account.

## The Automation page

### Groups and routines in order

The page title is **Automation**, with the line "No automation is on yet. Choose a setup checklist or enable an automation directly." and a **Choose a goal** button on the right. A dismissible tip reads "Tip: use the timer button on a card to run that automation for a set time." (`deep/cc/02-automation.txt`).

The page has four groups and 24 routines. "Beta" marks three of them.

| Group | Routines, in page order |
|---|---|
| Offense | Auto Fortress, Auto Invasion, Auto Beri Invasion (Beta), Auto Nomad / Samurai, Auto Towers, Auto Khan, Auto Daimyo (Beta), Auto Beri PvP (Beta), Auto Beri World, Auto Storm |
| Production & Building | Auto Recruit, Auto Tool, Auto Sceat Resources |
| Resources & Upkeep | Auto Food Balance, Auto Builder, Auto Construction Items, Auto Buyer, Auto Freebies, Auto Equipment Cleanup, Auto Mail |
| Recovery & Support | Auto Hospital, Auto Station, Auto Bird, Auto Troops Manager |

The November guide named three groups. Recovery & Support, Auto Beri Invasion, and Auto Mail are new.

### The row layout

Each routine is one compact row, two rows across at 1440 px (`deep/cc/02-automation.jpg`). A row holds, left to right:

1. An on/off switch.
2. The routine's icon, tinted with the group colour.
3. The name, and a "Beta" badge where it applies.
4. Icon buttons on the right:
   - a timer button ("Run for a set time"), on every row
   - a bar-chart button (stats), only on the eight routines that Feature Stats tracks: Fortress, Invasion, Nomad / Samurai, Towers, Khan, Daimyo, Beri World, and Storm
   - a gear button that opens the routine panel, on every row

A row has no description, no status line, no counter, and no "Before you start" line. Those are in the November guide's screenshots, but the current page did not show them, at least in saved-state mode. At phone width the three icon buttons fold into one "…" button per row (`deep/extra/30-phone-automation.jpg`). At 1440 px no "…" menu exists (`deep/routines/00-more-actions-menu.jpg` shows the page with no menu open).

Each group heading has a coloured icon, the name, and a rule. The heading shows no counts and has no control to open or close it.

### Choose a goal

**Choose a goal** opens a dialog: "Choose an outcome to open its setup. Review the recommended choices, save, then turn it on." It lists eight common goals, each mapped to one routine (`deep/routines/00-choose-a-goal.txt`):

| Goal | Routine |
|---|---|
| Clear towers around my castles | Auto Towers |
| Play the Nomad or Samurai event | Auto Nomad / Samurai |
| Play the Invasion event | Auto Invasion |
| Play the Khan event and defend my main castle | Auto Khan |
| Keep every castle fed | Auto Food Balance |
| Keep my troops safe when attacked | Auto Station |
| Keep recruiting troops | Auto Recruit |
| Heal wounded troops automatically | Auto Hospital |

### Run for a set time

The timer opens "Run Auto Khan for a set time" (`deep/routines/00-run-for-set-time.txt`). It has three parts:

1. **Setup choices to finish.** The routine's blocking setup checks, each as a link row ("Choose a castle.", "Choose the troops Simple mode may send.").
2. **Quick durations.** 30 min, 1 hr (selected), 2 hr, 4 hr, 8 hr, 24 hr, and Custom….
3. A plain sentence: "Auto Khan turns on immediately and the server turns it off at Dec 9, 12:13 AM. Weekly schedules and the global automation lock still apply during this window."

The buttons are **Cancel** and **Turn on for this time**.

### The routine panel

The gear opens a large panel with a separate **Setup checks** column on its right (`deep/routines/05-auto-towers--simple-00.jpg`).

**Header controls**, left to right:

- the icon, the name, and a one-line description ("Attacks nearby towers with your chosen troops.")
- the on/off switch with an "Off" label
- a timer button
- a calendar button, on 16 of the 24 routines (below)
- a **Simple | Advanced** segmented control, on 16 routines
- a **Guide** button
- a close button

| Header has | Routines |
|---|---|
| Calendar | Fortress, Towers, Beri PvP, Beri World, Recruit, Tool, Sceat Resources, Food Balance, Builder, Construction Items, Buyer, Freebies, Equipment Cleanup, Mail, Hospital, Bird |
| No calendar | Invasion, Beri Invasion, Nomad / Samurai, Khan, Daimyo, Storm, Troops Manager, Station ("No weekly schedule for this automation") |
| No Simple/Advanced | Construction Items, Buyer, Freebies, Equipment Cleanup, Mail, Hospital, Station, Bird |

Auto Station and Auto Bird use a different header. The title reads "Auto Station Settings" or "Auto Bird Settings", with only **Guide** and close beside it. The switch, **Run for a set time**, and the calendar sit in a bordered row under the title (`deep/routines/22-auto-station--simple-00.jpg`, `deep/routines/23-auto-bird--simple-00.jpg`). These are the same panels the header gears open.

Inferred: the routines without a calendar are the ones tied to an event window or to incoming attacks.

**Simple and Advanced.** Simple shows a short form. In most routines Advanced adds sections and fields to the same form and appends the commander list. In Auto Recruit, Auto Tool, and Auto Builder, Advanced swaps the form for a per-castle plan. The config stores the mode per routine (`mode: "simple"`, `"auto"` or `"targets"`, and `advancedFields: false`). Simple attack routines also use their own daily attack limit, `simpleDailyAttackLimit: 4500`, separate from `dailyAttackLimit` (`deep/runtime-api/api_hosted_accounts_ACCT_config.json`).

**Recommended setup.** The first row of the form is "Recommended setup" or "Suggested setup", a one-line summary, and a **Use recommended setup** or **Use this setup** button. Some summaries:

- Towers: "one full wave per attack, a stocked attacking troop, no advisor spending"
- Fortress: "Direwolf waves · up to 100 Direwolves per session · up to 3,200 attacks per day · no time skips"
- Storm: "premium costs off, demolition off, no automatic shop purchases"
- Equipment Cleanup: "Ordinary only · checks every 60 s · starts off"

**Form layout.** Labels sit on the left and controls on the right. Bold headings split the form into sections: Setup, Attack, Travel, Troop transfers, Troops and tools, Defense, Limits, Purchases, Building, and Commanders. A thin rule separates each section (`deep/routines/01-auto-fortress--simple-00.jpg`). The sections do not collapse, except "More options" groups in Auto Bird and Auto Station, which open to show less-used fields ("Protection filter · More options", `deep/routines/22-auto-station--simple-00.jpg`).

**Setup checks with Fix.** The right column is a live checklist. Its top line is either "N blocking · N passed" in red or "Ready · N passed" in green. Below it:

- **Blocking** items, each with a **Fix** button that jumps to the field ("Include at least one kingdom", "Enable at least one castle and choose its troop.").
- **Passed** items, each a plain sentence of what the routine will do with the current values: "Buys no Direwolves.", "All commanders are allowed (default); 18 qualify.", "0 of 4,500 daily attacks used.", "Travel uses travel feathers and keeps 0.", "Stops 5 min before the event ends."
- **Checked when it starts**, with items the game must confirm ("Game disconnected", "This is a saved state. Troop counts are used once the game connection is live again.").
- On some routines, **Checked by the game**, **Spending and destructive changes**, and **Plan** headings (`deep/routines/07-auto-daimyo.txt`, `deep/routines/15-auto-builder.txt`).

Advanced shows more passed checks than Simple, because it exposes more settings. Auto Khan shows 6 in Simple and 12 in Advanced (`deep/routines/06-auto-khan.txt`).

**Guide.** **Guide** swaps the form for three or four numbered sentences that walk through the setup, then **Back to settings**. The setup checks and the footer stay in place. A last line names what the routine spends, for example "Spends nothing." for Auto Freebies, or "Sells unworn non-relic equipment and gems in the selected rarities. Sales cannot be undone." for Equipment Cleanup (`deep/routines/18-auto-freebies.txt`, `deep/routines/19-auto-equipment-cleanup.txt`).

**The save footer** is always visible. On the left it shows the form state, and on the right **Cancel** and **Save changes**. **Save changes** is disabled until something changes and every field is valid. The states seen:

- "No changes"
- "1 unsaved change"
- "Fix 1 field: Reputation target" (`deep/routines/03-auto-beri-invasion.txt`)
- "Choose a troop and at least one castle" (`deep/routines/11-auto-recruit.txt`)
- "Crafting building data has not loaded yet" (`deep/routines/13-auto-sceat-resources.txt`)

**Shared blocks.** Every attack routine's Advanced view ends with a **Commanders** block. It has a "Maiden-supported commanders only" switch, the line "All commanders allowed (default). Turning one off creates an explicit list for this automation only.", **Allow all** and **Allow none**, and one numbered tile per commander. The **Travel** row is a dropdown with five choices, No horse, Horse (coins), Warhorse (rubies), Courser (rubies), and Travel feathers, plus a "Keep feathers" number (`deep/selectors/routine-06-auto-khan--advanced.json`). Auto Beri PvP labels the same four tiers differently: Travel feather, Horse / ship tier · coins, Warhorse / fast ship tier · rubies, and Courser / fastest ship tier · rubies (`deep/selectors/routine-08-auto-beri-pvp--advanced.json`). Number fields with 0 meaning "none" show a "No limit" hint inside the field.

## Every routine

Defaults come from the configuration response (`deep/runtime-api/api_hosted_accounts_ACCT_config.json`), which holds defaults because nothing was ever saved. "Sim" means the field is in Simple. "Adv" means it appears only in Advanced. Every attack routine also has the Commanders block and the Travel row described above. The first pass captured the Auto Storm panel in place of five routines: Auto Tool, Auto Food Balance, Auto Construction Items, Auto Station, and Auto Bird. A second pass at 22:42 UTC captured their own panels (`deep/log.txt`, lines 430 to 442). The log shows no write after the 22:18:53 disable. Their entries below cite the second pass: each routine's `.txt` in `deep/routines/`, its screenshots whose file time is 23:42 (local time, UTC+1), and the `deep/selectors/routine-NN-<routine>--simple.json` and `--advanced.json` files numbered 12, 14, 16, 22, and 23. Their screenshots whose file time is 23:14 are left over from the first pass and still show Auto Storm (for example `22-auto-station--advanced-00.jpg`).

### Auto Fortress

"Takes outer-kingdom fortresses with fast Direwolf waves." (`deep/routines/01-auto-fortress.txt`)

| Field | Mode | Default |
|---|---|---|
| Preset per kingdom (Everwinter Glacier, Burning Sands, Fire Peaks), with a **+** to create one | Sim | "Create an Attack Preset first" |
| "Include" switch per kingdom, with the source castle, its Direwolf count, and **Attack earlier** and **Attack later** buttons | Sim | All off (`kingdoms.{1,2,3}.enabled: false`) |
| Travel, keep feathers | Sim | Travel feathers, 0 |
| Time-skip transfers ("Use time skips for Direwolf transfers") | Sim | Off |
| Direwolves per session | Sim | 0 (`direwolfPurchaseLimit`) |
| Direwolves per 100, split by kingdom | Sim | 34, 33, 33 |
| Keep Khan tablets | Sim | 0 |
| Daily attack limit | Sim | 0, no limit |
| Maiden-supported commanders only | Sim | Off |

Setup checks: blocking "Include at least one kingdom". Passed: "Buys no Direwolves.", the commander count, no daily limit, and the travel line. The Simple and Advanced captures are identical, and the screenshot named `simple-00` shows Advanced selected. Inferred: this routine shows one form in both modes.

### Auto Invasion

"Attacks Foreign lord and Bloodcrow camps until your score target." (`deep/routines/02-auto-invasion.txt`)

| Field | Mode | Default |
|---|---|---|
| Foreign Lords attack preset, Bloodcrow attack preset | Sim | Auto Battle Waves |
| Foreign Lords difficulty, Bloodcrow difficulty | Adv | "Choose unlocked difficulty" (`foreignLordsMode: "auto"`). Offline, the only other choice was "Classic mode". Inferred: unlocked levels load from the game |
| Attack from | Sim | The Great Empire main castle |
| Fortify each Auto Invasion target | Adv | Off (`fortifyCurrency: ""`) |
| Troops, tools (a picker of 24 to 28 tools) | Sim | None chosen |
| Banners per attack | Sim | "Fill free tool room" (0) |
| Stop at event score | Sim | 0 (the check reads "Stops at 25,000,000 event points") |
| Stop before event ends | Adv | 30 min (`minimumRemainingSec: 1800`) |
| Daily attack limit | Sim | 0 (Simple uses 4,500) |

Setup checks: blocking "Choose the troops Simple mode may send." Passed: "Source castle is in the Great Empire." and the score stop.

### Auto Beri Invasion (Beta)

"Attacks Berimond Invasion camps until your reputation target." (`deep/routines/03-auto-beri-invasion.txt`)

| Field | Mode | Default |
|---|---|---|
| Fight for: Ursidae (attack The Lions' camps) or Gerbrandt (attack The Bears' camps) | Sim | Ursidae |
| Attack preset | Sim | Auto Battle Waves |
| Attack from, troops, tools, banners per attack | Sim | As Auto Invasion |
| Reputation target ("Enter 1–9,007,199,254,740,991") | Sim | Empty, required |
| Stop before event ends | Adv | 30 min |
| Daily attack limit | Sim | 0 |

Setup checks: two blocking, "Set the reputation at which to stop." and the troop choice. The footer reads "Fix 1 field: Reputation target". The guide warns that "Attacking a faction's camps lowers your reputation with it."

### Auto Nomad / Samurai

"Attacks Nomad or Samurai camps until your score target." (`deep/routines/04-auto-nomad-samurai.txt`)

A choice at the top picks **Regular attacks** ("Single attacks on the camps. Daily attack limit and cooldown skips apply.") or **Advisor attacks** ("The event advisor sends runs of many attacks on one camp, paid in coins. Activate the advisor for each event.").

| Field | Mode | Default |
|---|---|---|
| Nomad attack preset, Samurai attack preset | Sim | Auto Battle Waves |
| Nomad difficulty, Samurai difficulty | Adv | Choose unlocked difficulty, or Classic mode |
| Attack camp: Auto select or Enter coordinates… | Adv | Auto select (`targetMode: "auto"`), with a spy report link |
| Skip cooldowns | Adv | Off |
| Troops, tools, booster chests per attack | Sim | None chosen, fill free tool room |
| Stop at score, or score target | Sim, Adv | No score limit (Advanced makes it required) |
| Daily attack limit | Sim | 0 |
| Advisor: coins per attack, max attacks, auto-activate | Config only | 2,000, 1,000, off (`coinCostPerAttack`, `maxAttackCount`, `autoActivateAdvisor`) |

The guide adds: "Legion of the Daimyos needs the Samurai difficulty named in its setup check."

### Auto Towers

"Attacks nearby towers with your chosen troops." (`deep/routines/05-auto-towers.txt`)

Simple is a table with one row per castle: **Castle**, **Attack from here** (switch), **Troop** ("Choose troop"), **Radius (tiles)** (10), and **Towers in range** ("Not scanned"). Above it are "Castles: 0 of 4", **Copy to other castles…**, and a "Kingdom split · Starts when Auto Towers is on" line (`deep/routines/05-auto-towers--simple-00.jpg`).

| Field | Mode | Default |
|---|---|---|
| Per castle: attack from here, troop, radius | Sim | Off, none, 10 |
| Per castle: plan (Full waves, Preset, or Custom), waves, and Loot first (Everything, Wood, Stone, or Food) | Adv | Full waves, Everything |
| Maiden-supported only, per castle | Adv | "Castle off" |
| Use Advisor with Time Skips | Adv | Off |
| Maximum daily Time Skips | Adv | 0 |
| Map scan every (sec) | Adv | 1,800 (`mapRefreshIntervalSec`) |
| Daily attack limit | Sim | 0 |

Setup checks: blocking "Enable at least one castle and choose its troop." The radius was 1 to 100 tiles in the previous pass (citadelops.md, "Changes since 2026-11-17").

### Auto Khan

"Attacks the Khan camp and puts your main castle's defense back between waves." (`deep/routines/06-auto-khan.txt`)

| Field | Mode | Default |
|---|---|---|
| Camp attack preset | Sim | Auto Battle Waves (the only choice with no saved preset) |
| Attack castle | Sim | The Great Empire main castle |
| Trigger Khan retaliation at full rage | Adv | On (`triggerRage: true`) |
| Lock automatic Khan attacks | Adv | Off |
| Skip every Khan camp cooldown | Adv | On, with a Keep number for each of seven skip sizes (1 min to 24 h), each showing its stock |
| Troops, tools (Khan chests, Rage banner, Fleet shield, elite nomad tools) | Sim | None chosen |
| Defense preset | Sim | Auto Defense Wall |
| Defend at | Adv | The Great Empire main castle, read-only |
| Pick the castellan's general, swap the castellan's gear | Sim | Off, off |
| Defense tools (Balistraria, Portcullis, Arrow slit, Flaming arrows, Hurling rocks, and others) | Sim | None chosen |
| Replenish defense tools | Adv | Off |
| Open the gates | Sim | On (`openGates: true`) |
| Protect offense on main wall, offensive wall-unit threshold | Adv | On, 1,000 |
| Khan points stop | Sim | No limit |
| Stop before event ends | Adv | 5 min |
| Rage chain limit | Adv | No limit |
| Require Rage points booster | Adv | Off |

Gate openings pay "the game's price, only below your game's ruby confirmation amount; a dearer one alerts you instead." The runtime splits Khan into four parts: `autoKhan`, `autoKhan:cooldown`, `autoKhan:defense`, and `autoKhan:rage` (`checkpoint.state.automations`).

### Auto Daimyo (Beta)

"Attacks your Daimyo castles and defends your townships." (`deep/routines/07-auto-daimyo.txt`)

| Field | Mode | Default |
|---|---|---|
| Recommended setup | Sim | "rank 3 and 4 castles, all four townships" |
| Attack castles | Sim | Off until the recommended setup is used |
| Samurai difficulty: Classic (recommended) or Highest unlocked (up to Expert+) | Adv | Classic |
| Skip cooldowns | Adv | Off ("Cooldowns are waited out. No time skips are used.") |
| Defend townships | Sim | Off until the recommended setup is used |
| Stop before event ends | Adv | Not shown |

The guide mentions ranks and limits in Advanced, but the capture shows no rank control. The runtime has a separate `autoDaimyo:townships` automation.

### Auto Beri PvP (Beta)

"Attacks enemy player camps in Berimond with your preset." (`deep/routines/08-auto-beri-pvp.txt`)

A dependency row heads the form: "Needs Auto Beri World. Opens a Berimond camp." with **Set up Auto Beri World**.

| Field | Mode | Default |
|---|---|---|
| How to set up this attack: Saved preset, or Configure here (an app-made "Auto Beri PvP – Attack (auto)" preset with **Edit composition**) | Sim | Configure here, with no troops yet |
| Number of camps | Sim | 10 (`targetCount`) |
| How to pick targets: Nearest camps or Chosen players | Adv | Nearest camps (`targetMode: "count"`) |
| Look for camps | Adv | "No enemy camps seen yet." |
| Seconds between hits | Adv | 50 (`spacingSec`) |
| Attack while my Berimond protection is on | Adv | Off (`breakProtection`) |
| Horse travel boost | Adv | Horse / ship tier · coins (`horseTravelBoostId: 1007`) |

The preview notes "Preview uses base PvP tool limits. Edit Attack Presets to apply Hall flank bonuses."

### Auto Beri World

"Plays the Battle for Berimond: moves troops, attacks towers and builds your camp." (`deep/routines/09-auto-beri-world.txt`)

| Field | Mode | Default |
|---|---|---|
| Attack from, or donor castles | Sim, Adv | The main castle, or one donor |
| Attack preset | Adv | "Choose a CitadelOps preset", with Auto Battle Waves as the only choice (Simple uses troops and tools) |
| Priority: Rubies or Gallantry | Sim | Rubies |
| Use the Berimond Advisor | Adv | On in the UI (`advisor: null` in the config) |
| Keep marksmen full (coins) | Adv | Off |
| Smallest troop transfer, check the camp every (s), skip the transport time | Adv | 1, 30, off |
| Fill camp tools up to, tools per transfer, buy coin tools from the armorer, donor minimum per tool, coins to keep | Adv | 5,000, 1,000, on in the UI (`buyArmorerTools: null`), 0, 0 |
| Auto Beri Builder lane, camp to open (Camp 1 or 2) | Adv | Off, Camp 1 |
| The builder builds: My camp plan, or To a morale target (%) | Adv | To a morale target, 170 % |
| Allow demolition, spend rubies on buildings, skip construction time | Adv | Off |
| Troop loss limit | Sim | 1,000 (the check reads "Stops after losing 1,000 troops") |
| Only run with a Gallantry booster | Sim | Off, with **Refresh** |
| Daily attack limit | Sim | 0 |

### Auto Storm

"Plays the Storm Islands: builds your castle, attacks Storm forts and spends Aquamarine." (`deep/routines/10-auto-storm.txt`)

| Field | Mode | Default |
|---|---|---|
| Fort attack preset | Sim | None |
| Storm fort levels 40, 50, 60, 70, 80 | Sim | All listed (`forts.levels`) |
| Attack Storm forts | Adv | Off |
| Attack target priority | Adv | Forts 80 to 40, then large and small islands (`targetPriority`) |
| Import missing troops | Sim | Off |
| Transport missing resources, protected donor reserves (wood, stone, Aquamarine) | Adv | On, 0, 0, 0 |
| Open the Storm castle, castle to open | Adv | Off, "None offered by the game yet" |
| The builder builds: Nothing, The current layout, My castle plan | Sim | Nothing |
| Fill free space with Cargo ships | Sim | Off |
| Allow demolition, Automate Storm Harbor upgrades, spend rubies on buildings, skip construction time | Adv | Off |
| Luna rewards, Keep Aquamarine | Adv | Unavailable in the loaded catalog, 0 |
| Daily attack limit | Sim | 0 |

Setup checks: blocking "Turn on Attack Storm forts or another action".

### Auto Recruit

"Recruits the troops you choose in each castle, on your schedule." (`deep/routines/11-auto-recruit.txt`)

| Field | Mode | Default |
|---|---|---|
| Castles (chips) | Sim | All four on |
| Recruit level 10 if glory title is lost | Sim | Off (`recruitLevel10OnTitleLoss`) |
| Priority groups (**Add priority group**, move up and down), each with **Add troop**, a target, and "Count every tier" | Sim | Priority 1 with one troop, target 1 |
| Plan: Same for all castles, or Per castle | Adv | Same for all |

Setup checks in Simple: "Keeps 1 troop in stock, made in 3 castles." Advanced blocks with "Choose a troop and at least one castle." Recruiting checks every 300 s (`checkIntervalSec`).

### Auto Tool

"Keeps tool production running in the castles you choose." (`deep/routines/12-auto-tool.txt`)

| Field | Mode | Default |
|---|---|---|
| Suggested setup, with **Use this setup** and no summary line | Sim | |
| Castles (chips) | Sim, Adv | All four on |
| Plan: priority groups (**Add priority group**, move up and down), each with **Add tool** | Sim | Priority 1 with one tool |
| Per tool: a stock line, **Target**, an "All levels" switch, and **Remove** | Sim | Battering ram, "Not counted yet", 1,000, All levels on |
| Plan: Same for all castles, or Per castle | Adv | Same for all castles |
| Tool (**Choose tool**) | Adv | None chosen |

The values come from `deep/routines/12-auto-tool--simple-00.jpg`. The switch's accessible name is "Count every level of Battering ram" (`deep/selectors/routine-12-auto-tool--simple.json`). Simple passes with "Keeps 1 tool in stock, made in 4 castles." Advanced replaces the priority plan with a tool picker and blocks with "Choose a tool and at least one castle.", which the footer repeats (`deep/routines/12-auto-tool--advanced-00.jpg`). The guide says "Advanced holds per-castle lists and Calendar choices", "an empty proposal cannot be accepted", and "Uses the resources and time skips allowed by your settings". The config holds no `automation.autoTool` section, but the runtime has an `autoTool` automation.

### Auto Sceat Resources

"Turns Sceat resources into materials in your Refinery and Toolsmith." (`deep/routines/13-auto-sceat-resources.txt`)

| Field | Mode | Default |
|---|---|---|
| Recommended setup | Sim | "Craft the lowest-stock eligible components" |
| Castles | Sim | Need a reconnect to load |
| Craft dragon materials | Sim | Off, max 0 |
| Ruby recipes, keep coins, keep rubies | Adv | Off, 0, 0 |
| Resource logistics, surplus to Storm | Adv | Off, on (`useStormBuffer`) |
| Minimum shipment, overflow starts at %, source keeps % | Adv | 10,000, 90, 10 |
| Travel, transport time skips, ruby skips for surplus | Adv | No horse, off, off |

The guide says "Automatic mode keeps 10,000,000 coins, never spends rubies, and skips up to 5h."

### Auto Food Balance

"Moves food from castles with plenty to castles that run short." (`deep/routines/14-auto-food-balance.txt`)

Both the Simple and the Advanced captures show **Advanced** selected, and their text is identical (`deep/routines/14-auto-food-balance--simple-00.jpg`, `--advanced-00.jpg`). The Simple selector file also records Advanced as checked (`deep/selectors/routine-14-auto-food-balance--simple.json`). So every field below is in Advanced, and which of them Simple shows is unknown. The form has two sections, Castles and Resource transfers.

| Field | Default |
|---|---|
| Recommended setup | "standard transport and no time skips" |
| Castles (chips) | All four on |
| Resources (chips: food, Mead, Honey, Beef) | All on |
| Donors keep | 1,000 |
| Kingdom transport ("Allow kingdom transport") | On |
| Refill below (hours left), donors' own use (hours) | 8, 24 |
| Smallest kingdom shipment, smallest Storm delivery | 1,000, 10,000 |
| Fill idle storage, fill Storm to capacity | On, on |
| Travel: No horse, Horse (coins), Warhorse (rubies), Courser (rubies), or Travel feathers | No horse |
| Keep coins | 0 |
| Transport time skips | Off |

The values come from the `--simple-00.jpg` screenshot, and the Travel choices from the selector file. After the fields, a **Status** table lists each castle's last known stock of food, Mead, Honey, and Beef, with the note "Last known food stock; it updates once the game connection is current." The config section holds three intervals the form does not show: `checkIntervalSec: 60`, `logisticsRefreshIntervalSec: 300`, and `stateRefreshIntervalSec: 900` (`automation.autoFoodBalance`).

Setup check: "Refills castles whose food would run out within 8 h; donors keep 24 h of their own use." The guide names fields that the captured form does not show: "Food and mead reserve", and "per-castle reserves and shipment minimums" in Advanced. Inferred: the guide text is older than the form.

### Auto Builder

"Keeps every castle's build slots busy with the best upgrade you can afford." (`deep/routines/15-auto-builder.txt`)

| Field | Mode | Default |
|---|---|---|
| Castles | Sim | All four |
| Never upgrade (**Stop skipping The Keep**, **Add a building to skip**) | Sim | The Keep (`ignoredBuildings`) |
| Use Legendary Tokens, use building materials | Sim | Off, off |
| Per castle: buildings and target levels | Adv | None chosen |

Simple passes with "Builds in 4 castles in the Great Empire and the three kingdoms." and "Upgrades every building except 1 building type." Advanced blocks with "Choose at least one building and the level to upgrade it to." Inferred: Advanced replaces the automatic choice with a target list (`mode: "auto"` in the config).

### Auto Construction Items

"Places and renews temporary construction items for you." (`deep/routines/16-auto-construction-items.txt`)

The header has the switch, the timer, and the calendar, but no Simple/Advanced (`deep/routines/16-auto-construction-items--simple-00.jpg`). The item catalog did not load, so the panel holds only setup controls:

| Field | Default |
|---|---|
| An amber banner, "Load the item catalog to choose items", with **Retry** | |
| Suggested setup, with **Use this setup** disabled ("Item catalog unavailable") | |
| Preset dropdown, with **Apply** and a delete button | "Saved settings", the only choice (`deep/selectors/routine-16-auto-construction-items--simple.json`) |
| Save as preset: a name field and **Save as new** | Empty |

Setup checks read "Ready" with no passed items. The guide describes the missing form: "Change Construction items to choose an item and its minimum and maximum levels for each castle." It adds that "Saved rules remain listed; Remove deletes the selected rule from your draft", and that Save changes "updates the applied preset". The config has no section for it. The runtime calls it `autoTCI`.

### Auto Buyer

"Buys the shop items, specialists and feasts you pick, above the reserves you set." No Simple/Advanced (`deep/routines/17-auto-buyer.txt`).

| Field | Default |
|---|---|
| Deliver purchases to ("Shop troops and resources arrive here; account-wide items go to your inventory.") | The main castle |
| Rubies to keep ("Every ruby purchase leaves at least this many.") | 0 |
| Check shops every (minutes; "Ruby offers and the daily boost are checked as soon as they appear.") | 30 (`checkIntervalSec: 1800`) |
| Tabs: Shop items, Ruby offers, Specialists, Feast, Fortress boost | All off |

The purchase catalog did not load ("Purchase catalog unavailable. Saved purchases are kept."), so the tab contents are unknown. The guide says Shop items "works like the Live Ops shop" with an **Auto-buy** switch and a count per reset per card, and Fortress boost is "the daily 2,500-ruby fortress speed boost". The feast config has `minimumRemainingHours: 12`, `minimumFoodReserve`, and `maximumRubyCostPerPurchase`.

### Auto Freebies

"Collects the daily login reward, asks your alliance for repairs and keeps taxes running." (`deep/routines/18-auto-freebies.txt`)

Fields: Daily login reward, Auto tax, Alliance special, VIP special, and Repair help ("Always on while Auto Freebies runs"). Recommended setup: "daily rewards, taxes and free repair help". The config prefers rewards in the order time skips, VIP items, troops, coins (`dailyReward.prefer`), and the tax type is 4. The guide mentions Advanced, but the panel has no Advanced control.

### Auto Equipment Cleanup

"Sells old non-relic equipment and gems from your storage." (`deep/routines/19-auto-equipment-cleanup.txt`)

Fields: rarity chips (Ordinary, Rare, Epic, Legendary, Unique), **Review equipment**, and a check interval in minutes. A warning sits by the chips: "Sales are permanent. Review the rarities before turning this on." Recommended setup: "Ordinary only · checks every 60 s · starts off". Config: `checkIntervalSec: 60`, `rarities: null`.

### Auto Mail

"Handles your in-game mail by category." (`deep/routines/20-auto-mail.txt`)

| Mail kind | Default | Choices |
|---|---|---|
| Offers | Mark as read, delete when over | Keep, Mark as read, Mark as read and delete when over, Archive. Delete no sooner than 6, 12 (default), 24, or 48 hours, or 7 days |
| Reports against players | Keep | Keep, Mark as read, Share with alliance, Archive, Delete |
| NPC battle and spy reports | Delete | Same as reports against players |
| Event announcements and patch notes | Collect reward, then delete | Keep, Mark as read, Collect reward, Collect reward and then delete |
| Event and game news | Delete | Keep, Mark as read, Archive, Delete |
| Castle and system notices, gifts and rewards, alliance messages, alliance notices | Keep | Keep, Mark as read, Archive, Delete |
| Player messages | Keep | Same, plus Ignore sender |
| Alliance invitations | Keep | Same, plus Decline |

The choices come from `deep/selectors/routine-20-auto-mail--simple.json`. "Always kept: mail you archived, reports forwarded to you, and mail of a kind CitadelOps doesn't know." The guide adds a **Share** action that "forwards each new report to your whole alliance, at most 10 an hour", and says reports are deleted only after CitadelOps has saved them.

### Auto Hospital

"Heals wounded troops without spending rubies." (`deep/routines/21-auto-hospital.txt`)

Fields: castles, a Healing view (queue and wounded counts), and a check interval. The panel warns: "Never spends rubies. Wounded troops that can only be healed with rubies are automatically discharged and permanently lost." The config has no section for it.

### Auto Station

"Evacuates troops before attacks land and returns them when clear, keeping your listed troops home." (`deep/routines/22-auto-station.txt`)

The panel uses the Settings header described in [The routine panel](#the-routine-panel). Its control row has the switch, **Run for a set time**, and "No weekly schedule for this automation" in place of a calendar. It has no Simple/Advanced. The form has three parts: an **Evacuation** card, a **Protection filter** card that opens and closes ("More options"), and **Castles** (`deep/routines/22-auto-station--simple-00.jpg`, `--simple-01.jpg`).

| Field | Default |
|---|---|
| Evacuate before landing (min): "Troops leave this many minutes before the first incoming attack lands." | 1 |
| Recall when clear: "Bring evacuated troops home once no attack is incoming." | On |
| Allow rubies for gate openings: "Off by default. Save this permission to allow paid gate openings, including during purchased Protection Mode. The game sets each price; openings stop at your game's ruby confirmation threshold." | Off |
| Open gates as fallback: "When troops cannot be evacuated in time, open this castle's gates instead for six hours." | Off |
| Minimum protection days left: "Above 0, targets only alliance members with more than this many protection days remaining. Set 0 to allow members without protection." | 3 |
| Preferred target for Great Empire, Burning Sands, Everwinter Glacier, and Fire Peaks: Automatic or Enter coordinates…, each with **Clear** | Automatic |
| Per castle card: defense reserve (**Add troops**), and a copy button ("Copy to other castles…") | "No defense reserve" |

The defaults come from the screenshots, and the dropdown choices and switch states from `deep/selectors/routine-22-auto-station--simple.json`. Setup checks read "Ready" with no passed items. The guide is a five-step picture walkthrough on example data ("Evacuate before landing → minutes", then recall and gates, troops left to defend, the protection filter, then save and enable), a **Before enabling** list ("Open gates as fallback → possible ruby spending"), and a setting-by-setting reference that repeats the form.

### Auto Bird

The panel is titled "Auto Bird Settings" and, unlike every other panel, has no one-line description (`deep/routines/23-auto-bird.txt`). It uses the Settings header described in [The routine panel](#the-routine-panel), and its control row has the switch, **Run for a set time**, and **Calendar**. It has no Simple/Advanced. The form has a **Bird targets** card, a **Send timing and filters** card that opens and closes ("More options"), and **Castles** (`deep/routines/23-auto-bird--simple-00.jpg`, `--simple-01.jpg`).

| Field | Default |
|---|---|
| Minimum protection days left (same help text as Auto Station) | 3 (`minRPTDays`) |
| Preferred target for each of the four kingdoms: Automatic or Enter coordinates…, each with **Clear** | Automatic |
| Random delay range (hours), Min and Max | 6, 12 (`minDelay`, `maxDelay`) |
| Minimum to send (troops) | 0 (`minSend`) |
| Presets: **Load preset**, **Apply**, **Delete**, a preset name field, **Save as new** | "— Saved configuration (default) —", the only choice |
| Per castle card: ignored units (**Add unit**), and a copy button ("Copy to other castles…") | "No ignored units" |

The defaults come from the screenshots, and the dropdown choices from `deep/selectors/routine-23-auto-bird--simple.json`. When **Send timing and filters** is closed, its header shows a summary of the values instead: "Troops stay at the destination for a random 6–12 hours after arrival, then travel home · no minimum group size" (`deep/extra/01-auto-bird-settings.txt`). Setup checks read "Ready" with no passed items.

The guide is a five-step picture walkthrough on example data. It says "Troops kept home → castle → Add troops", while the form says "ignored units" and **Add unit**. Inferred: an ignored unit is a troop type that Auto Bird keeps home. Its **Before enabling** list adds "Unsuitable preferred target → nearest qualifying alliance castle" and "Save as new / Delete preset → immediate changes". The guide also names an optional Calendar step. The earlier doc reports, from the public guide, that Auto Bird can use a different preset per calendar period (citadelops.md). This capture shows the presets and the Calendar button, but not how they link.

### Auto Troops Manager

"Brings event troops home and moves troops where needed, with Auto Bird." (`deep/routines/24-auto-troops-manager.txt`)

| Field | Mode | Default |
|---|---|---|
| Hold event troops, bring troops home N h before | Sim | On after the recommended setup, 18 h (`leadHours`) |
| Redistribute troops ("Move troops every 3–6 h and before each bird") | Sim | Off in the recommended setup, on in the Advanced capture (`consolidation.enabled: true`) |
| Smallest move | Adv | 500 |
| Troops to move (**Add units**) | Adv | None |
| Keep in each castle (**Add reserve**) | Adv | None |
| Skip kingdom transfers with time skips | Adv | Off |
| Event calendar | Adv | "No event forecast is available from the game." |

Simple explains: "Keeps the troops you're likely to use in the weekly events (Nomad, Samurai, Glory, Towers and Storm Islands) at home, starting 18 h before each event." and "Moves troops you recruit in one castle to the castles that use them, automatically, every 3 to 6 hours and right before each Auto Bird send." Advanced warns when Auto Bird is off: "Troops only move right before an Auto Bird send, so turn on Auto Bird too."

## The other pages

- **Castle.** "Resources, troops and queues of the castle you pick." It has a castle dropdown, a resource table (stored, capacity, production per hour, a "Full" tag), production queues, and a troop table (in castle, stationed, traveling, in hospital) (`deep/cc/01-castle.txt`).
- **Live Ops.** "Do something once, right now, without an automation." The tabs are **Run once** and **Alliance**, each with a row of sub-tabs (`deep/cc/03-live-ops.txt`). Each sub-tab has its own address, `/dashboard?view=live-ops&tab=<id>`, with ids `decorations`, `shops`, `wheels`, `gachas`, `troopCleanup`, and `allianceBoosts` (`deep/log.txt`, lines 444 to 454). Only Decorations works offline. The other sub-tabs captured all show the same error card: "Shop data isn't available right now." (or Wheel, Gacha, Troop, or Alliance boost data), then "The account's bot answered with data this page can't read, usually because the bot and the Command Center are on different versions. It clears after the next bot update; contact Support if it stays.", a "Last tried" time, and **Retry**. Inferred: in saved-state mode no runtime answers, and the page reports that as a version mismatch.

  | Tab | Sub-tab | What it shows | Evidence |
  |---|---|---|---|
  | Run once | Decorations | A **Castle for this decoration layout** dropdown, with one choice per castle as name, kingdom, and coordinates (four here, one per kingdom). "Last read Jan 1, 1, 12:13 AM. Refresh to read it again." A required **Layout name** of up to 40 characters and **Save layout** ("Saves the decorations currently placed in this castle"). A **Decorations in this layout** count ("0 decorations"), and a **Saved layouts** list ("No layouts saved yet") | `deep/cc/03-live-ops--run-once--decorations.txt`, `deep/selectors/page-03-live-ops.json` |
  | Run once | Shops | A "Shops" heading with no description, then the error card | `deep/cc/03-live-ops--run-once--shops.txt` |
  | Run once | Wheels | "Spin a running event wheel a chosen number of times with your tickets. CitadelOps never spends rubies." Then the error card | `deep/cc/03-live-ops--run-once--wheels.txt` |
  | Run once | Gacha | "Spin a running gacha a chosen number of times with its event currency. CitadelOps never spends rubies." Then the error card | `deep/cc/03-live-ops--run-once--gacha.txt` |
  | Run once | Troop cleanup | "Pick troops at home in your castles and how many of each to discharge, once. Troops on the move, stationed in other castles or in the military hospital aren't listed. Castles holding the most of a troop give it up first." Then the error card | `deep/cc/03-live-ops--run-once--troop-cleanup.txt` |
  | Alliance | Alliance boosts | "Activate or extend a temporary alliance boost once, paid from the alliance treasury. Officers of rank General or above only." Then the error card | `deep/cc/03-live-ops--alliance.txt` |
  | Alliance | Alliance chat, Messages | Not captured | |

  Inferred: the "Jan 1, 1" date is an empty read time formatted as year 1.
- **Feature Stats.** "What each automation has done: attacks, loot and event points over time." Tabs **Event scores** and **Current activity**. A table lists each tracked automation with status, attacks today, attacks last hour, earned today, and earned last hour, plus Rift Maiden and Rift Replay (`deep/cc/04-feature-stats.txt`). A drill-down per automation has 24H, 7D, 30D, and All ranges and an **Open Auto Fortress** link (`deep/extra/10-feature-stats-auto-fortress.txt`).
- **Event worlds** (new). "Bots that play event worlds, each as its own bot next to your home world." Tabs: Beyond the Horizon: Secret Cities, and Outer Realms: Heritage hunter, Masters of might, and Snappy swap, all Beta (`deep/cc/05-event-worlds*.txt`). Each tab has a header card with a switch, chips ("Simple", "Joins only when you ask", "Home world: automatic", "Raid window 60 min", "Rubies: no limit"), and a gear, then automation cards (Dungeon farmer, Castle, Coin farm, Raids, Defence, Spending, Tax, Tower time skips). Dungeon farmer "spends the event server's rubies on 5 h skip packs (150 rubies each) whenever it has at least 150 rubies." The config section is `automation.horizon`, with `riskAcknowledgedAt: null` (inferred: the switch asks the player to accept a risk first).
- **Attack Presets.** "Attack setups the automations send." **New preset** and **Import formation**. Presets "are independent from the game's saved slots and can contain up to 30 complete attack waves" (`deep/cc/06-attack-presets.txt`). The editor first asks "Which targets is this for?" with eight target types (PvP, PvE, Glory Invasion, Nomad & Khan, Samurai & Daimyo, Berimond, Storm Islands, Rift Raid), each with its tool limits for the left flank, front, and right flank. Most are 30, 40, and 30. Berimond allows 40, 50, and 40 against level 69+ targets (`deep/extra/11-attack-preset-editor.txt`). Import takes a "Copy share string" from the game (`deep/extra/12-attack-import-formation.txt`).
- **Defense Presets.** "Save and apply castle defenses." Capture from a castle, **Update list from game**, **New preset**, **Save current setup** (`deep/cc/07-defense-presets.txt`). The editor sets wall allocation, per-flank defender and ranged percentages, wall and gate slots, three moat slots, courtyard allocation, and preserved courtyard and Sceat tools (`deep/extra/13-defense-preset-editor.txt`).
- **Hall of Legends.** "Skill builds for your Hall of Legends." Shows "10/11 points in use" and "Free reset available". The editor has six tiers with named skills and **Load current skills** (`deep/extra/14-hol-preset-editor.txt`).
- **Equipment.** Commander and Castellan tabs, **Swap gear…**, **Sell…**, a commander list, and an "Effective Battle Report" per commander against a chosen battle target (31 target types, from Main Castle to Rift Raid). Each effect shows its sources and the game's cap, for example "Weapon · Artifact · max +140%". Actions: PvP Stats, Upgrade equipment, Upgrade gems, Event set, Unequip…, Reconfigure (`deep/cc/09-equipment.txt`, `deep/selectors/page-09-equipment.json`).
- **Commanders.** Tabs **Functions**, **Live Movements**, and **Saved**. Functions is a matrix of commanders against ten attack routines, with a general dropdown per commander (`deep/cc/10-commanders.txt`). Live Movements lists status, kingdom, target, route, timing, troops, and movement ID per commander (`deep/extra/18-commanders-live-movements.txt`).
- **PvP Leaderboard and PvP Coach.** Both are locked behind **Share battle reports** and show example data. Coach gives "a score out of 100 and one piece of advice" per battle (`deep/cc/11-pvp-leaderboard.txt`, `deep/cc/12-pvp-coach.txt`).
- **My Stats.** Tabs Player & wallet, Troops, and Recorded history. It has stat tiles (might, glory, coins, rubies), ranges from 24H to 1Y, and a **More metrics** list of wallet currencies, time-skip stocks, and general shards. A sample is taken every 30 minutes and kept for a year (`history.playerSamples` in the checkpoint config). The Troops tab breaks troops down by melee, ranged, attack, and defense (`deep/extra/19-my-stats-troops.txt`).
- **Alliance Targets.** Pick a top-50 alliance. Filters: All targets, Attackable, Under bird. Columns: player, might, target, spy report, your castle, distance, actions (`deep/cc/14-alliance-targets.txt`).
- **Alliance Discord bot.** A four-step setup (connect Discord, link the game account, add the bot, pick the alerts channel), alert types (incoming attacks, pings, captures and losses, optional spy), and commands `/help`, `/link`, `/unlink`, `/status`, `/aboost`, `/boost`, `/citadel-setup`, `/alerts` (`deep/cc/15-alliance-discord-bot.txt`).
- **World Intel.** A world dropdown (this world, or "All worlds combined") and an event dropdown starting at "Base stats", which "list every player from the world's latest full scan" (`deep/cc/16-world-intel.txt`).
- **Rift Raid.** Tabs Send, Scores, Rewards (`deep/cc/17-rift-raid*.txt`).
  - Send has **Maiden attacks** (travel, attacks in this round, army per attack as one troop type or a preset, unit, an optional landing time with "Next :00" and "Next :00 / :30") and a **Timed attack** (source, preset, commander, travel, landing time).
  - Rewards lists the boss rewards per level for three bosses, and a personal track of 150 tiers.
- **Settings.** "Change any setting, then save." It has three sections with coloured jump chips: Game account, Attacks, and Preferences (`deep/extra/23-settings-full.jpg`).

  | Setting | Default | Config key |
  |---|---|---|
  | Safety locks | On | `automation.safety.enabled` |
  | Lock length after a game rejection (min) | 30 | `automation.safety.lockMinutes` |
  | Wait before reconnecting (min) | 5 | `session.reconnect.relogDelaySec: 300` |
  | Smallest market barrow shipment | 1,000 | Not identified |
  | Spy for my alliance's Discord alerts, spy missions per day | Off, 10 | `allianceDiscord` |
  | Share my defense in alliance alerts | Off | `allianceDiscord.shareDefense` |
  | Share battle reports | Off | `pvp.optIn` |
  | Minimum and maximum attack delay (s) | 4, 6 | `scheduler.minAttackDelay`, `maxAttackDelay` |
  | Automated attack priority | 1 Auto Fortress, 2 Auto Towers, 3 Rift Maiden Waves, 4 Rift Replays | `scheduler.attackPriorities` |
  | Display language, theme, spacing | Automatic, Dark, Compact | Browser only |
  | Export settings, import settings | | |

  The priority list reorders by drag or arrows ("No priority changes to save."). The config holds eight priority keys, where Auto Fortress has 60 and the others 50, but the page lists only four. Preferences "apply at once and stay in this browser. Save changes covers game settings only." In saved-state mode the page reads "Saved settings will be applied when the runtime connects."
- **Logs.** "Every action CitadelOps took on this account, and whether it worked." Filters: **Source** (Your action, System check, Background task · Alliance help, each routine, Auto Rift, Rift Raid) and **Result** (Succeeded, Failed, Skipped), plus "Show checks that changed nothing". In saved-state mode it failed with "This account is offline" (`deep/cc/19-logs.txt`, `deep/selectors/page-19-logs.json`).
- **What's new.** "You're on version 3.3.2." v3.3.2 is dated Dec 7, 2026 ("Auto Rift Follow-up mode and faster hub orders") (`deep/cc/20-what-s-new.txt`):
  - Added: three Auto Rift (closed beta) changes. Follow-up mode, where "a manager picks a breaker, and every included member's runtime follows the breaker's tooled attacks with courtyard hits that the alliance hub plans". An Attacks tab from which managers can recall attacks. Troops lost taken from real battle reports.
  - Fixed: Auto Hospital re-reads an out-of-date full queue. "One user can host up to 65 accounts, a full alliance."
  - Changed: the hub sends orders to runtimes directly. Rift travel times and predictions use current gear and measured return speed.

  The release list goes back to v1.0.0 (Dec 2024), with 11 releases in August 2026. Recent headlines: v3.3.1 (Dec 2) "Auto Mail, more Outer Realms runs and the Auto Rift closed beta", v3.3.0 (Nov 29) "Auto Daimyo, Beyond the Horizon and Outer Realms in beta, grouped settings", and v3.2.1 (Nov 13) "Phones to 4K screens, timed Rift attacks, Auto Bird Send now, runtime controls in the header and safer spending".
- **Support.** A Discord link, and a guide index with one entry per page and per routine (`deep/cc/21-support.txt`).

## Data model notes

**Account record** (`deep/runtime-api/api_hosted_accounts.json`). Each hosted account has an `id`, `name`, `game` (`gge` or `e4k`), `server`, `enabled`, `autoRenew`, `status` and `statusDetail` (with a translation descriptor, key `backend.status.trial_locked`), a `runtimeId`, a `placementEpoch`, `hasCredential`, an `observed` block (session state, logged in, socket ready, world, last checkpoint), `accessLevel`, `isOwner`, `trial.state`, the seven permissions, and `remoteControls`. The channel endpoint returns `{active: "stable", desired: "stable", writesAllowed: true}`.

**Configuration** (`deep/runtime-api/api_hosted_accounts_ACCT_config.json`). One document per account: `schemaVersion: 1`, `revision`, `updatedAt`, `sections`, and `sync`. The `sync` block shows the runtime has not applied it yet: `{state: "offline", desiredRevision: 2, desiredDigest, pending: true}`. The blocked writes show that the app saves one section at a time, with `PUT /api/hosted/accounts/:id/config/<section>`. There are 36 sections:

| Kind | Sections |
|---|---|
| One per routine | `automation.autoBeriInvasion`, `autoBeriPvp`, `autoBeriWorld`, `autoBird`, `autoBuilder`, `autoBuyer`, `autoDaimyo`, `autoEquipmentCleanup`, `autoFoodBalance`, `autoFortress`, `autoFreebies`, `autoInvasion`, `autoKhan`, `autoMail`, `autoNomad`, `autoSceatResources`, `autoStorm`, `autoTowers`, `autoTroopsManager`, `recruitTroops`, `horizon` |
| Blueprints | `automation.autoBeriWorldBlueprints`, `automation.autoStormBlueprints` (`activeId`, `blueprints`, `match`) |
| Cross-routine | `automation.enabled`, `automation.commanderFeatures` (`assignments`, `requirements`), `automation.safety`, `scheduler` |
| Presets | `attacks.presets`, `defense.presets`, `legend.presets` (`{presets: [], version: 1}`) |
| Account | `allianceDiscord`, `pvp.optIn`, `rift.attackPreferences`, `rift.templates`, `session.connection` (`mode: "full"`), `session.reconnect` |

Auto Tool, Auto Hospital, Auto Station, and Auto Construction Items have no section. Inferred: a section is created on the first save.

**How routines are stored.**

- *On or off* is not inside each routine's section. It is one map, `automation.enabled`, keyed in snake case. Ours held `{auto_buyer: false, auto_nomad: false}`, so inferred: a key appears only once a routine has been toggled or set up.
- *Mode* is `mode` (`simple`, `auto`, or `targets`) with `advancedFields`.
- *Shared field names* recur across routines: `dailyAttackLimit` and `simpleDailyAttackLimit`, `horseTravelBoostId` (-1 for travel feathers, 1007 for the coin horse) with `travelFeatherReserve`, `minimumRubyReserve`, `minimumCoinReserve`, `allowedTimeSkips` (`MS1` to `MS7`) with `timeSkipReserve`, `checkIntervalSec`, `mapRefreshIntervalSec`, `minimumRemainingSec`, `scoreTarget`, `sourceCastleId`, `presetId`, and `version`.
- *Auto Battle Waves* is the default when `presetId` is empty and `mode` is `auto`, with `autoUnitIds`, `autoToolIds`, `autoSpyCount`, and `autoFlagLimit` as its inputs.
- *The runtime splits routines* into more automations than the UI shows: `autoBeriWorldAttack`, `autoBeriWorldBuild`, `autoBeriWorldTools`, `autoKhan:cooldown`, `autoKhan:defense`, `autoKhan:rage`, `autoStormBuild`, `autoStormShop`, `autoSceatResLogistics`, `autoDaimyo:townships`, and five `horizon*` automations. Background automations also exist: `allianceBoostSchedules`, `autoAllianceHelp`, `autoInvasionRecovery`, `dailyAttackRefresh`, `sharedFortressScan`, and `sharedStormScan`. Each has `enabled`, `status`, `detail`, a translation descriptor, `nextCheckAt`, and a `safetyLock` with `observedAt`, `until`, and `clearedAt` (`checkpoint.state.automations`).

**How schedules are stored.** `scheduler` holds `attackPriorities`, `botLocked` (inferred: the "global automation lock" that Run for a set time mentions), `featureSchedules` (empty, inferred to hold each routine's weekly calendar), `minAttackDelay`, `maxAttackDelay`, `upgradeCoinThreshold`, and `upgradeEreDelayMs`. The app wrote this section by itself on page loads 11 times.

**How safety is stored.**

- `automation.safety` is `{enabled: true, lockMinutes: 30}`. Each automation's `safetyLock` records when a game rejection paused it and until when.
- `remoteControls` is a server-signed list of global locks with a version, rules, a `supersedesBaseline` flag, and a `signature`. Version 12 turns off alliance-help answering for every account ("Helping alliance members is turned off for now"), seeded "from the runtime baseline locks" on 2026-10-15 (`deep/runtime-api/api_remote-controls.json`). The runtime reports that automation as `remote-disabled`.
- `dailyAttacks` in the checkpoint holds `count`, `serverThreshold: 3500`, and `growthRate: 0.007`.

**Runtime operations.** Each game request is a typed operation with an `intent` (`report.battle.summary`), an `actor`, a `priority`, a `status`, a `phase`, and a `plan`. The plan holds an `effect` (`read`), `claims`, `resources` scoped to the account or session, and `steps`, each with the game opcode, payload, the reply opcode to wait for, a timeout, and success codes (`checkpoint.operations`).

## Compared with GGE-BOT

The GGE-BOT side comes from `packages/contracts/src/modules.ts` and the `pluginOptions` of `packages/bot-core/plugins/**/*.js`, read on `feat/short-sidebar` and checked against `origin/refactor/monorepo` at 25a948e5, where PRs #66 and #67 are merged. Plugin options are the same on both. Our docs pages are `apps/docs/src/content/docs/modules/<module>.mdoc`. To list every plugin option with its default, run this from `packages/bot-core`:

```sh
node -e 'const fs=require("fs"),p=require("path");for(const d of ["plugins","plugins/attack","plugins/discord"])for(const f of fs.readdirSync(d))if(f.endsWith(".js")&&!f.startsWith("shared")){const m=require(p.resolve(d,f));if(m&&m.pluginOptions)console.error(f,JSON.stringify(m.pluginOptions.filter(o=>o.key).map(o=>[o.key,o.default])))}' 2>&1 >/dev/null
```

It prints to stderr because some plugins write to stdout when loaded.

Shared across every routine:

| Topic | CitadelOps | GGE-BOT |
|---|---|---|
| Daily attack cap | Per routine (`dailyAttackLimit`), plus 4,500 in Simple | Account-wide `attackLimit` (4,500) in the `attack` plugin. Towers also has `maxPerDay` and `attacksPerHour` |
| Attack delay | 4 to 6 s random | `attackDelaySeconds` 4 plus `attackDelayRandomizationSeconds` 2 |
| Commanders | Allow list per routine, "Maiden-supported only" | `commanderWhiteList` and `vipCommanders` per plugin, drawn as one picker, plus the account `commander` map |
| Time skips | `allowedTimeSkips` and a Keep per size, per routine | Account-wide `skips` plugin with seven size switches, and `skipTypes` per plugin |
| Run for a set time | Per routine, server-side | Account-wide `shutoffTimer` (hours) |
| Weekly calendar | Per routine | None |
| Readiness checks | Live setup checks with Fix | Plugin run states with reason keys after the bot runs (`PluginState`) |
| Ruby spending | Opt-in per path, with a reserve | Per plugin: floors, caps, and choices that name rubies ("rented with rubies") |
| Dry run | None seen | `dryRun` and similar on most plugins |

Per routine:

| CitadelOps routine | Our module (plugins) | They have, we lack | We have, they lack |
|---|---|---|---|
| Auto Fortress | `fortress` (`attackFortressesBurningSands`, `…EverWinterGlacier`, `…FirePeaks`) | Direwolf purchases and split, Khan tablet reserve, kingdom order, a preset per kingdom, time-skip transfers, maiden-only | `searchRadius` (1,300), `unitOrder`, `supply` (food or mead), `deleteReports` |
| Auto Invasion | `invasion-events` (`attackForeign`, `attackBloodcrows`) | Auto Battle Waves, a tool picker | Difficulty up to Archmaster with ruby rental, `dethrone` with five currencies (their "Fortify"), banner order, `waveTemplate`, `attackUnderProtection`, `minTroopsHome` |
| Auto Beri Invasion | `green-berimond` (`attackBerimondInvasion`) | Faction choice by name, a reputation target number | `campSide` (all, red, blue), `eventToolsFrom` wave, `lowValueChests` |
| Auto Nomad / Samurai | `nom-sam-daimyo` (`attackNomads`, `attackSamurai`) | Advisor attacks with coin cost (we list `nomadAdvisor` as soon), booster chests per attack | `targetMode` (cycle with skips, cycle without, skip mode), `skipBudgetPerDay`, `attacksPerRun`, per-flank switches |
| Auto Towers | `towers` (`attackBarrons*` per kingdom) | Per-castle table with a towers-in-range preview, Copy to other castles, Loot first per castle (our `lootPriority` is soon), advisor with time skips, map scan interval | `towerFilter`, `widenSearch`, horse "By distance", `upgradeTowers`, `tools`, `attackWaves`, armourer `autoBuy` |
| Auto Khan | `khan` (`attackKhan`) | Defense preset reapplied between waves, castellan general and gear, protect offense on the wall, retaliation at full rage, rage chain limit, Khan points stop with gate opening | `rageWaves`, `boosterWaves`, `rageTools`, `tabletChests`, `tabletsOnly`, `pauseAtTaunts`, defense stock targets |
| Auto Daimyo | `nom-sam-daimyo` (`attackDaimyo`) | Township defense | Rank 1 to 4 choice, `targetMode` |
| Auto Beri PvP | None. Nearest is `attack-castle-lords` (`attackCastleLords`) | Berimond player camps, nearest-N or chosen players, protection break | Castle lord attacks by profile, log-only default |
| Auto Beri World | `berimond` (`berimondKingdom`) | Camp builder and morale target, armorer tools, Gallantry gate, troop loss limit, priority, advisor | Five named tower targets, `berimondResupplyAt` |
| Auto Storm | `storms` (`attackStormForts`, `meadReplaceStorm`, `foodSendStorm`) and `castle-builder` (`buildSupply`) | Opening and building the Storm castle, blueprints, harbor, Luna rewards, troop import, islands in the target order | Easy and hard fort levels, Aquamarine shop buys (coins, decoration, skips, XP), tool stock targets, mead and food refill |
| Auto Recruit | `recruit-tools-heal` (`recruitTools.troopTargets`) | Priority groups, "All tiers", account-wide stock, level-10 fallback | Coin and resource floors, `askAllianceHelp` |
| Auto Tool | `recruit-tools-heal` (`toolStockTargets`), `refinery-toolsmith` (`toolsmith`) | Priority groups, an "All levels" count per tool, a suggested setup (Battering ram, target 1,000) | Coin and resource floors (`coinFloor`, `resourceFloor`). Both can plan per castle: their Advanced **Per castle**, our `toolsmith.castleTargets` |
| Auto Sceat Resources | `refinery-toolsmith` (`refineryToolsmith`) | Automatic lowest-stock crafting, dragon materials, logistics to Storm, ruby skips for overflow | `craftRows` and `rentCoinCap` (10,000,000) |
| Auto Food Balance | Partly `storms` (`foodSendStorm`, `meadReplaceStorm`) and `send-resources`. `food-manager` is soon | Balancing food, Mead, Honey, and Beef across all castles and kingdoms, refilling at 8 h of food left while donors keep 24 h, filling idle storage, a per-castle stock table | Fixed cart sends with `cartSends` |
| Auto Builder | `castle-builder` (`build`) | Automatic best affordable upgrade, Legendary tokens, building materials | A written build plan, `skipTypes`, coin and resource floors |
| Auto Construction Items | None (`castle-manager` is soon) | Placing and renewing construction items, by item with a minimum and maximum level per castle (from their guide), named presets | None |
| Auto Buyer | `shops` (`eventShop*`, `buyTools`, `feast`) and `overseers` | Ruby offers (our `offerBuyer` is soon), fortress boost, one shared ruby reserve | Event shop timing rules, armourer margin and caps, overseer price limits |
| Auto Freebies | `daily-chores` (`loginBonus`, `taxCollector`, `helpRequests`) | VIP and Alliance specials, which our `loginBonus` does not claim (`apps/docs/src/content/docs/modules/daily-chores.mdoc`) | Reward choice in `loginBonusReward`. Both ask the alliance for help: their Repair help, our `helpRequests` |
| Auto Equipment Cleanup | `shops` (`sellStoredEquipment`) | Equipment review | Slot filters, `sellGemMaxLevel`, `sellWearer`, `sellMaxPerRun` |
| Auto Mail | None (`messages` is a chat bridge) | Mail cleanup by kind, report sharing | None |
| Auto Hospital | `recruit-tools-heal` (`healTroops`) | None found | Coin floor and spend cap, `askAllianceHelp` |
| Auto Station | `alert-autostation` (`autoStation`) | Automatic or coordinates chosen per kingdom, where our `stationDestination` picks automatic or fixed for every kingdom at once. The ruby permission as a separate switch | Lead time in seconds (20 to 600), fixed destinations, attack troops only, 6 or 12 h gates with a ruby cap (700), scope by castle kind, dry run |
| Auto Bird | None | Sheltering troops at protected allies on a random 6 to 12 h cycle, a preferred ally per kingdom, ignored units per castle, named presets, a calendar (a preset per calendar period, per their public guide) | None |
| Auto Troops Manager | `troop-transfer` (`troopTransfer`) | Event holds 18 h ahead, moves before Auto Bird sends | Tool rules beside troop rules |

**Our modules with no CitadelOps routine:** `wheel-spin` (they have Wheels as a one-off in Live Ops), `blade-coast`, `native-village`, `alliance-donations`, `asset-monitor`, `send-resources`, `discord-attacks` and `discord-events` (channel feeds, where they have a Discord bot instead), `live-view`, `live-map`, and the `ggeTracker` account setting. `virtual-presets` is our nearest page to their Attack Presets.

**Their pages with no GGE-BOT page:** Castle, Feature Stats, Event worlds, Defense Presets, Hall of Legends, Equipment, Commanders, PvP Leaderboard, PvP Coach, My Stats, Alliance Targets, World Intel, Rift Raid (our `rift-raid` is soon), and What's new.

## UI lessons for our stack

### Where we stand

On `feat/short-sidebar`, PR #68 gives the player app a sidebar of **Operations** (Overview, Automation, Live view, Live map, Virtual presets, Trackers, Logs) and **System** (Plan, Settings), with Search for every module (`apps/client/src/nav.ts`). That matches their two-group sidebar. PRs #66 (account cards) and #67 (Automation page, Shops module) are merged.

### Their Automation page against ours

| | CitadelOps | GGE-BOT (`apps/client/src/components/AutomationGroups.tsx`) |
|---|---|---|
| Unit | One routine per row | One module per card, with a switch per plugin |
| Columns at 1440 px | Two | Three |
| Per item | Switch, icon, name, Beta tag, then timer, stats, and gear buttons | Icon, name, description, "N of M on", a row per plugin with switch and status pill, a **Set up** or **Edit** button |
| Groups | Four, always open, no counts | Six live groups and Coming soon. Each opens and closes and shows "N on · N need attention · N off" |
| Height | Offense, Production, and most of Resources fit in 900 px (`deep/cc/02-automation.jpg`) | The page is 3,542 px tall at 1440 px with three groups open, measured on a PR #67 screenshot with demo data |
| Phone | Icon buttons fold into "…" | Cards stack |
| Entry help | Choose a goal, Run-for-a-set-time tip | None |

Their row is short because a routine is one switch. Our module can hold up to six plugins (Shops), so a card with a switch per plugin is the honest shape for us. The lesson is to make the card shorter, not to copy the row.

### Their routine panel against our module page

| | CitadelOps routine panel | GGE-BOT module page (`apps/client/src/pages/Module.tsx`) |
|---|---|---|
| Container | A large modal over the Automation page | A full page with **Back to Automation** |
| Header | Icon, name, one-line description, switch, timer, calendar, Simple/Advanced, Guide | Page title with icon, the description as body text, and a **Status** card with every plugin switch and **Stop the bot** |
| Form | Labels left, controls right, bold section headings, no collapsing | antd form, two columns, `Label` options as headings, a tab per plugin for multi-plugin modules |
| Sections | Setup, Attack, Travel, Troops and tools, Defense, Limits, Purchases, Building, Commanders | The plugin's own `Label` options (for example `targetSettings`, `limitSettings`, `horseSettings`, `attackSettings`, `armourySettings`), or `card` groups (`attackCastleLords` only) |
| Readiness | Setup checks column with Fix | None before running |
| Saving | Footer always shown: state text, Cancel, Save changes | A save bar that appears only when something changed (`gge-savebar`), with Discard |
| Help | Guide view, spend line | Per-option help text from the `bot` catalog |
| Still to come | None | A "Still to come" card |

### Recommendations for PR 4

PR 4 adds collapsible option cards and a module header to module pages. Each item below says whether it changes layout only or changes behaviour.

1. **Build the module header from their panel header.** Put the icon, the name, and the one-line description in one block. Then put the switch for a single-plugin module, and a **Guide** link to the module's docs page. Move the description out of the body. Reason: their header answers "what is this and is it on" in one line. Ours spreads it across the title bar, a paragraph, and the Status card. *Layout only.*
2. **Make each option group a card that opens and closes, and use our existing `Label` options as the boundaries.** Every `Label` already starts a group (`sharedBarronAttackLogic.js` has five, `attackStormForts.js` five, `eventCamps.js` four). The `card` field already exists on option defs but only `attackCastleLords` uses it. Reason: their sections give a long form a shape, and Station's "More options" shows that collapsing works for rarely used fields. *Layout only.*
3. **Show a one-line summary in a closed card's header,** built from the current values, for example "Travel: feather, keep 0". Reason: Auto Bird already does this. Its closed "Send timing and filters" card shows "Troops stay at the destination for a random 6–12 hours after arrival, then travel home · no minimum group size" (`deep/extra/01-auto-bird-settings.txt`), and their passed checks ("Travel uses travel feathers and keeps 0.") work the same way. *Layout only.* It reads values and changes nothing.
4. **Open the cards that hold required or invalid fields, and keep the rest closed.** Remember each choice per module the way `gge.automationOpen` remembers groups. Reason: their **Fix** jumps to the field that blocks. Opening the card that holds it is our cheap version. *Layout only.*
5. **Give the commander picker its own card, last, with Allow all and Allow none.** Reason: every attack routine of theirs ends this way, and our picker already draws one picker for all plugins of a module (`PluginCheckDef`). *Layout only.*
6. **Keep the save bar visible at all times, with a state on the left.** Use "No changes", "N unsaved changes", or the first invalid field by name. Keep Discard. Reason: their footer tells the player why Save is disabled, and ours disappears when nothing changed, which hides the form's state. *Layout only.* It shows validation we already run.
7. **Gather the spending options of a plugin into a "Spending" card that starts open.** These are coin and ruby floors, caps, armourer spend, and ruby-rented choices. Reason: their spending line and "Spending and destructive changes" checks put money first. Ours are spread across groups. *Layout only* if the card regroups existing options and changes no defaults.

### Follow-ups after PR 4

These change behaviour, so they need their own PRs and tests.

1. **Setup checks beside the form.** Start with checks the client can compute from values and the catalog (a castle chosen, a troop chosen, a score set, the account cap against `dailyAsked`), each with a Fix that opens and focuses the field. Add game-state checks from the runner later. Reason: this is the biggest gap. Our players learn of a bad setup only from a plugin's run state after the bot starts. *Behaviour.*
2. **Recommended setup per plugin.** A button that writes a named set of option values and shows its one-line summary. Reason: it gives a new player a working start. *Behaviour*, because it writes settings.
3. **Simple and Advanced.** First as an Advanced disclosure that hides options marked advanced, which is layout only. A real Simple mode with its own defaults or an automatic wave planner changes behaviour.
4. **Run a module for a set time, and a weekly calendar per module.** Our `shutoffTimer` covers the whole account only. Reason: their timer on every row is the most visible control after the switch. *Behaviour*, in the runner.
5. **A compact density for the Automation page.** Drop the description and keep name, switches, and pills when the player picks compact. Their Preferences offer Compact and Comfortable spacing per browser. *Layout only.*
6. **Choose a goal.** A dialog of player goals that each open one module page. *Layout only.*
7. **A stats link per module** to its Live view or Logs filter, like their bar-chart button. *Layout only.*

## What the evidence could not show

- **Row status lines and counters.** The November guide shows a status line, a counter, and a "Before you start" line on each routine card. In saved-state mode the rows had none. It is not known whether a live runtime adds them.
- **Live Ops controls.** Shops, Wheels, Gacha, Troop cleanup, and Alliance boosts show only their description and a "data isn't available" card offline, so their controls are unknown. Alliance chat and Messages were not captured.
- **Auto Buyer tabs.** The purchase catalog did not load, so the Ruby offers, Specialists, Feast, and Fortress boost tabs are empty.
- **Auto Construction Items fields.** The item catalog did not load. Only the guide describes the rules form.
- **Auto Food Balance Simple.** Both captures show Advanced selected, so the fields that Simple shows are unknown.
- **Auto Fortress Simple.** Its Simple and Advanced captures are identical.
- **The header layers button.** Its purpose is inferred.
- **Defaults that are shown only inside fields.** The text captures hold labels, not values. Values here come from the config response or screenshots, and a few fields have neither.
- **The dropdown pass.** `deep/selectors/` holds every page and all 24 routines, except `routine-01-auto-fortress--advanced.json`. It ran twice: a first run numbered 01 to 07 covered the seven routines in `deep/routines/routines.json`, and a second run numbered 01 to 24 covered all of them. Unlocked event difficulties, purchase catalogs, and item catalogs did not load offline, so those dropdowns are nearly empty.
