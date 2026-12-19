# Agent rate

A compact sidebar row for the 5-hour and weekly rate limits of Claude Code, Codex, and Antigravity. Click it to open the detail popover above the row. Each window in the popover has a "time" bar (how much of the window has gone by) over a "used" bar (how much of the limit is used); when used gets ahead of time, the used bar turns red.

![Agent rate](preview.png)

## What you see

A 32px layout block across the sidebar, on the `chrome` background with a 1px `border` line on top. Its clickable row is 31px high, with 14px horizontal padding and 11px text. Active sources appear side by side, 8px apart, each with a 12px color icon (3px from its percentages) and its 5h / week used percentages. If all three active sources do not fit, the row shows each source's weekly percentage, falling back to 5h when week is missing. With no active source it says "Rate —". An up arrow changes to a down arrow while the popover is open; hovering or opening the row uses `hover` for its background.

The popover opens above the row and can be dismissed by clicking outside. Its detail panel is 252px wide, with 12px horizontal and 10px vertical padding, 8px between sources, 11px text, a 1px `border`, 6px rounded corners, and a shadow on `chrome`. It shows Claude, Codex, and Antigravity from top to bottom, including sources with no current value. Each source has a header with its 12px color icon and name in `dim`, 5px apart. The 5h and week groups sit 3px below the preceding row; each has a 30px `dim` label and, 8px to the right, two bars stacked (13px tall each):

- **time**: "time" (28px, `dim`), a track (5px tall, radius 3, `hover`) filled with `muted` to the percent, the percent as an integer (30px, `foreground`), and the reset value (40px, `dim`): `HH:MM` for 5h, `Nov 19` (English month, then the day) for week, in local time.
- **used**: "used", a track filled with `accent` to the percent (`blocked` when used is greater than time, and the percent text turns `blocked` too), the percent, and the weekly reset time (`HH:MM`, 24-hour local time) on the right in the same 40px `dim` column. The 5h row leaves that column empty.
- **chart**: below each active window's bars, a 188×43px plot with 0%/100% labels, a dashed even-pace line, and a native `PathBuilder` usage line (or dot when only one sample exists), colored `blocked` when usage is ahead of time.

A window with no value, or whose reset time has passed, shows empty tracks and "—" in `dim` for both percents.

## How it behaves

- Reads all three sources when it starts and every 10 seconds after that, and redraws each time, so the time bars move even when nothing new arrives.
- Persists samples for active windows to `${appHome()}/agent-rate-history.json` (every 5 minutes for 5h, every 2 hours for week; updates the latest bucket if the percentage changes) and clears old samples after reset.
- Time percent = 100 − (resets_at − now) / window length × 100, clamped to 0–100. Window lengths: 5h = 18000 s, week = 604800 s. Used percent is the source's, clamped to 0–100.
- Clicking the row opens or closes the popover; clicking outside closes it. Hovering the row changes its background to `hover`.
- The values are the account's: any session of that tool updates them, but only when it gets a reply. After a reset, the window shows "—" until a session replies again.

## Built from

- One mod, `mods/agent-rate/` (`mod.json`: `"place": "none"`, title "Claude / Codex / Antigravity rate limits"), placed by the layout as a block: `{ "type": "block", "content": { "mod": "agent-rate" }, "size": { "px": 32 } }`. No props.
- `gpui-kit` (`View`, `div`, `image`, `PathBuilder`), `gpui-base` (`Popover`, `h_flex`, `v_flex`), `herdr` (`appHome`, `checking`, `exec`, `home`, `props`, `readTextFile`, `theme`, `writeTextFile`). Theme colors: `chrome`, `border`, `dim`, `muted`, `accent`, `blocked`, `foreground`, `hover`.
- `cx.timer.every(10000, ...)` and `cx.spawn` reading each source in turn, then `cx.notify()`. No shell, so it runs the same on macOS, Linux and Windows.
- Icons are Herdr's own `icons/claude.svg`, `icons/codex.svg`, and `icons/antigravity.svg`, drawn with `image(...)` (they are in color).
- Claude source: `readTextFile` on `${home()}/.cache/claude/rate-limits.json`, a JSON object `{ "five_hour": { "used_percentage", "resets_at" }, "seven_day": { ... }, "updated_at" }` (`resets_at` in Unix seconds). Herdr doesn't write it: the Claude Code status line command must. This repo's `agent-rate statusline` does (or the jq snippet in the README).
- Codex source: `exec("agent-rate", ["codex"], { timeout: 10000 })`, and when that rejects (not on the login shell's PATH), `${home()}/.local/bin/agent-rate`; whose stdout is already in the Claude shape (`{}` when there is none). `agent-rate` (`bin/agent-rate`, prebuilt with Spinel) looks at the 5 most recently written `rollout-*.jsonl` under `$CODEX_HOME` or `~/.codex` (`sessions/YYYY/MM/DD/`); from the first that has one, it takes the last line containing `"rate_limits":{`. That line is `{ "payload": { "rate_limits": { "primary": { "used_percent", "window_minutes", "resets_at" }, "secondary": { ... } } } }`; `window_minutes` 300 is the 5h window and 10080 the week. The mod can't do this itself: the logs are bigger than `readTextFile`'s 1 MiB and there is no folder listing.
- Antigravity source: `readTextFile` on `${home()}/.cache/antigravity/rate-limits.json`, in the same two-window shape. Antigravity CLI runs `agent-rate statusline` from `~/.gemini/antigravity-cli/settings.json`; it converts only the `gemini-5h` and `gemini-weekly` quota entries and writes this file.

## Watch out

- A window whose `resets_at` has passed must show "—", not the old percent: the tool has started counting from 0 but nothing has told the mod yet.
- Codex's newest log may have no `rate_limits` yet (a session that just started), so look at more than one file. Match `"rate_limits":{` so that only lines with an object count.
- Codex names the windows primary / secondary; tell them apart by `window_minutes`, not by order.
- Bars and text need fixed widths (28 / 30 / 40px) or the tracks don't line up across rows.
- Write the week's date with the English month (`Nov 19`), not `11/19`: in much of the world that reads day first. Put its local 24-hour time on the used row without increasing the group's size.
- Any read or parse failure shows "—" for that source; it must not stop the other one.
- The layout needs 32px for the row; the detail panel is an overlay and does not take layout height.

## Done when

- `herdr-app check mods/agent-rate` passes.
- With `~/.cache/claude/rate-limits.json` holding a future `resets_at`, Claude's bars show the percents and the reset time (date above time for week); set `used_percentage` above the time percent and the used bar and its number turn red.
- After a Codex reply, the Codex percents match the last `rate_limits` in the newest rollout log.
- After an Antigravity reply, its percents match the `gemini-5h` and `gemini-weekly` quota entries, ignoring other quota names.
- Clicking the compact row opens the popover above it with 5h and week bars for all three sources.
- With the file missing, or `resets_at` in the past, that window shows "—" and empty tracks.
