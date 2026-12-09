# Shop capture

These scripts log every game WebSocket frame while a person plays in a headed browser. They were used for the shop captures in `.audit/shop-capture/` and `docs/protocol/kings-market.md`. Neither script sends a game command of its own. Every purchase in a capture is a click in the game's own window.

Both scripts load Playwright from `~/.cache/gge-bot-verify/pw/node_modules/playwright`. Each one keeps its browser profile, which holds the game login, in `~/.cache/gge-bot-shopcap/<PROFILE>`, outside the repo.

They mask passwords and tokens (`PW`, `password`, `token`, `LT`, `RCT`) before writing. The frames still carry player names, castle ids and coordinates, so trim them before anything goes into `docs/` or a test fixture.

## capture.cjs

```sh
node tools/protocol/shopcap/capture.cjs <out-dir>
```

It writes `frames.jsonl`, and a screenshot every 4 s to `shots/`. Close the browser window to stop.

## control.cjs

```sh
PROFILE=profile-acct3 CREDS=<path to credentials.json> node tools/protocol/shopcap/control.cjs <out-dir>
```

It writes `frames.jsonl`, with a `mark` on each frame. It also serves `127.0.0.1:7788` so an agent can drive the page:

| Route | Query | Does |
|---|---|---|
| `/click`, `/move` | `x`, `y` | Moves the mouse and clicks, like a person |
| `/wheel` | `x`, `y`, `dy` | Scrolls |
| `/key`, `/type` | `k` or `text` | Keyboard |
| `/typecred` | `i`, `field=id\|password` | Types that account's login from `CREDS` without printing it |

Every route also takes:
- `mark`, which labels the frames that follow;
- `wait`, in ms, default 1200;
- `name`, the name of the screenshot saved to `steps/NNN-<name>.jpg` after the action.

Live use follows the account rules in the project memory: only the accounts the user cleared, `BOT_HUMANIZE` pacing, and short sessions.
