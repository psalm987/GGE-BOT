# Problems and Bans Pages Plan

> **For agentic workers:** REQUIRED: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can see which refusals are rising and on whose accounts, and can review each ban with the evidence kept for it.

**Specs:** `docs/superpowers/specs/2026-12-25-admin-a-incident-control-design.md`, section 4, and `2026-12-25-admin-b-account-page-ban-review-design.md`, section 3.

**State on 2026-12-27:** both pages work on `feat/admin-problems-bans` in every language, with API tests and browser checks. The code is the reference, so this plan holds the decisions and what is left. Nothing is pushed.

## Decisions the specs left open

| Question | Decision |
|---|---|
| Restarting a banned account saves another report | A report is of a new ban only when the bot played after the account's report before it. Otherwise no login succeeded between them, and they are one ban. The first report stands for it, as it is nearest to the play. The row says how often the ban was found again. |
| Counting began inside the range, or too late for the period before | The rate covers only the hours counted, the earlier rate says "No earlier data", and nothing is marked New. |
| How a refusal is worded | Plugin key, command and error code, as on the Audit page. The plain sentences live in the player app. |
| Plugins every bot runs (`force` or `hidden`) | Left out of the plugin count and of what bans share: they are in every ban. |
| When an attack count is a floor | The kept lines don't reach back the full hour, and either the 500-line cap was met or the hour is past the 7 days lines are kept. |
| Settings the player changed since the last play | A warning with the times of the `account.update` audit entries between the last play and the ban being found. |
| The proxy on a ban | It is the one the refused login used. If the proxy changed between the last play and that login, the page doesn't say so. |
| The note's audit entry | It is filed under the account, with the report's id and without the text. |
| Pull requests | One for both pages. They share the server list, the URL filters and the navigation. |

## Not in this work

- **Turn off plugin** on a Problems row. It needs the kill switch, spec A section 1.
- The account page. Until it exists, both pages link to the user page's Accounts tab with the account open.
- Reading snapshots of another `version`. There is only version 1.

## Where things are

| Part | Files |
|---|---|
| Contract | `packages/contracts/src/admin-problems.ts`, `admin-bans.ts` |
| API | `apps/api/src/services/problems.ts`, `bans.ts`, `search.ts`, and `routers/admin.ts` |
| Pages | `apps/admin/src/pages/Problems.tsx`, `Bans.tsx`, `BanDetail.tsx`, `components/ban-text.tsx` |
| Shared | `useListParams` takes a pattern as well as a list; `LogTerminal` has `saved` for a log that never grows |
| Tests | `apps/api/test/admin-problems.test.ts`, `admin-bans.test.ts` |
| Browser checks | `DRIVE_ONLY=problems` and `DRIVE_ONLY=bans` in `drive-admin.cjs` |

## What is left

### Task 1: Translations

`packages/i18n/test/catalogs.test.ts` ("are consistent") fails until this is done.

- [x] Read `packages/i18n/GLOSSARY.md` and `REVIEW.md`.
- [x] Add the new `nav.problems`, `nav.bans`, `problems.*` and `bans.*` keys to `admin.json` in every other locale (counts are worded so none needs plural forms), and `BAN_NOT_FOUND` to `errors.json`.
- [x] Run `pnpm --filter @gge/i18n test`. Expected: all pass.
- [x] Open both pages in German and Arabic at 1440 and 390. Expected: no English text, no horizontal overflow, and right-to-left in Arabic.

### Task 2: Docs

- [x] `docs/deployment/operations.md`: say where to look when refusals rise (Problems) and after a ban (Bans).
- [x] `.claude/skills/verify/SKILL.md`: describe the two new `DRIVE_ONLY` steps.
- [x] Run the docs build: `pnpm build` in `apps/docs`. CI isn't running, and a new error code can break it.

### Task 3: Review and full checks

- [x] Say in the skill that both steps run alone. They clear `problem_hours` and `ban_reports` in the dev database.
- [x] Have an independent reviewer read the branch, above all the SQL in `bans.ts`.
- [x] Run the API, UI and i18n suites one at a time, then typecheck and lint.
- [x] Before each commit that changes code, run the project's `verify` skill.
- [ ] Ask the user before pushing. The pull request goes to `refactor/monorepo`, never `main`.
