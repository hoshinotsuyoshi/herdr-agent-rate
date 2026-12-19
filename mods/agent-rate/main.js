import { View, div, image, PathBuilder } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home, props, readTextFile, theme, writeTextFile } from "herdr";

// The 5-hour and weekly rate-limit windows of Claude, Codex and Antigravity, through agent-rate (bin/agent-rate).
// Claude: `agent-rate statusline`, the Claude Code status line command, writes the status
// line's rate_limits to ~/.cache/claude/rate-limits.json, and this reads that file.
// Codex: `agent-rate codex` prints the last rate_limits in Codex's newest session logs.
// Antigravity: `agent-rate statusline`, configured in Antigravity CLI's settings.json,
// writes the converted rate limits to ~/.cache/antigravity/rate-limits.json, and this reads that file.
// All are the account's values and change whenever any session gets a reply.
// No shell: the same code runs on macOS, Linux and Windows.
//
// Each window has two bars. The top one is the time gone in the window (the pace, the
// tortoise), the bottom one is the usage (the hare). When usage gets ahead, it turns red.
const pad = (n) => String(n).padStart(2, "0");
const clamp = (x) => Math.max(0, Math.min(100, x));
// The month in English, so no one reads the date in the wrong order (11/12 is December 11 in much of the world)
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const WINDOWS = [
  { key: "five_hour", label: "5h", seconds: 5 * 3600, sampleEvery: 300, when: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}` },
  { key: "seven_day", label: "week", seconds: 7 * 86400, sampleEvery: 7200, when: (d) => `${MONTHS[d.getMonth()]} ${d.getDate()}`, whenUsed: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}` },
];

// Each returns the JSON text, or null. A missing file or agent-rate shows "—" for that source
const readClaude = () => readTextFile(`${home()}/.cache/claude/rate-limits.json`);
const readAgy = () => readTextFile(`${home()}/.cache/antigravity/rate-limits.json`);
// agent-rate on PATH, else in ~/.local/bin: a login shell's PATH may not have it, though an
// interactive one does
const AGENT_RATE = ["agent-rate", `${home()}/.local/bin/agent-rate`];
const readCodex = async () => {
  for (const cmd of AGENT_RATE) {
    try {
      const r = await exec(cmd, ["codex"], { timeout: 10000 });
      return r.code === 0 ? r.stdout : null;
    } catch {
      // not there (exec rejects when it can't start): try the next one
    }
  }
  return null;
};

const SOURCES = [
  // Icons that ship with Herdr in ~/.config/herdr-app/icons (in color, so drawn with image)
  { key: "claude", label: "Claude", icon: "icons/claude.svg", read: readClaude },
  { key: "codex", label: "Codex", icon: "icons/codex.svg", read: readCodex },
  { key: "agy", label: "Antigravity", icon: "icons/antigravity.svg", read: readAgy },
];

const liveReading = (rate, w, now) => {
  const v = rate?.[w.key];
  return Number.isFinite(v?.resets_at) && Number.isFinite(v.used_percentage) &&
    v.resets_at > now ? v : null;
};

function updateHistory(previous, rate, now) {
  const history = {};
  for (const { key } of SOURCES) {
    for (const w of WINDOWS) {
      const id = `${key}-${w.key}`;
      const reading = liveReading(rate[key], w, now);
      const old = previous?.[id];
      const reset = reading?.resets_at ?? old?.reset;
      if (!Number.isFinite(reset) || reset <= now || reset - w.seconds > now) continue;
      const start = reset - w.seconds;
      const bucket = (at) => Math.floor((at - start) / w.sampleEvery);
      const samples = [];
      if (old?.reset === reset && Array.isArray(old.samples)) {
        for (const sample of old.samples) {
          if (!Array.isArray(sample)) continue;
          const [at, used] = sample;
          if (!Number.isFinite(at) || at < start || at > now ||
              !Number.isFinite(used) || used < 0 || used > 100) continue;
          const last = samples.at(-1);
          if (!last || bucket(at) > bucket(last[0])) samples.push([at, used]);
        }
      }
      if (reading) {
        const point = [now, clamp(reading.used_percentage)];
        const last = samples.at(-1);
        if (!last || bucket(now) > bucket(last[0])) samples.push(point);
        else if (last[1] !== point[1]) samples[samples.length - 1] = point;
      }
      history[id] = { reset, samples };
    }
  }
  return history;
}

const PLOT = { width: 188, height: 43, inset: 3 };
const plotX = (fraction) => PLOT.inset + fraction * (PLOT.width - 2 * PLOT.inset);
const plotY = (percent) => PLOT.height - PLOT.inset - percent / 100 * (PLOT.height - 2 * PLOT.inset);

// Like agent-usage's quota chart, paint bounded native paths over a fixed plot.
// Cache the geometry so unrelated Herdr updates don't rebuild native paths.
function usagePath(samples, start, seconds) {
  const [at, used] = samples[0];
  const path = PathBuilder.stroke(1.5).move_to(plotX((at - start) / seconds), plotY(used));
  for (const [at, used] of samples.slice(1)) {
    path.line_to(plotX((at - start) / seconds), plotY(used));
  }
  return path.build();
}

export default class Rate extends View {
  init(_props, cx) {
    this.rate = {};
    this.history = {};
    this.plotPaths = new Map();
    this.open = false;
    if (checking()) return;
    // Let the preview's window and pane acquire focus before opening.
    if (props()?.initialOpen) {
      cx.timer.after(2000, (cx) => {
        this.open = true;
        cx.notify();
      });
    }
    // The time bars move too, so redraw even when the files don't change
    cx.timer.every(10000, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        const rate = {};
        for (const src of SOURCES) {
          try {
            const text = await src.read();
            rate[src.key] = text?.trim() ? JSON.parse(text) : null;
          } catch {
            rate[src.key] = null;
          }
        }
        const file = `${appHome()}/agent-rate-history.json`;
        const now = Math.floor(Date.now() / 1000);
        this.rate = rate;
        // Compare-and-swap keeps two copies from overwriting a newer reading.
        // On an I/O error the chart can still accumulate samples in memory.
        this.history = updateHistory(this.history, rate, now);
        try {
          const saved = await readTextFile(file);
          let previous;
          try { previous = JSON.parse(saved); } catch {}
          if (previous) this.history = updateHistory(previous, rate, now);
          const next = JSON.stringify(this.history);
          if (next !== (saved ?? "{}")) await writeTextFile(file, next, saved);
        } catch {
          // A concurrent writer's samples will be read on the next refresh.
        }
      } finally {
        this.refreshing = false;
        cx.notify();
      }
    });
  }

  chart(id, s, t) {
    const { reset, samples } = this.history[id] ?? {};
    if (!s.live || reset !== s.resetAt || !samples?.length ||
        typeof globalThis.window?.paint_path !== "function") return null;

    const start = reset - s.w.seconds;
    const key = JSON.stringify([reset, samples]);
    let plot = this.plotPaths.get(id);
    if (plot?.key !== key) {
      const pace = this.pacePath ??= PathBuilder.stroke(1)
        .move_to(plotX(0), plotY(0)).line_to(plotX(1), plotY(100)).dash_array([3, 2]).build();
      plot = { key, pace, usage: samples.length > 1 ? usagePath(samples, start, s.w.seconds) : null };
      this.plotPaths.set(id, plot);
    }
    const paint = (path, color) =>
      globalThis.window.paint_path(path, color).absolute().top(0).left(0).size_full();
    const [at, used] = samples.at(-1);
    const color = s.over ? t.blocked : t.accent;
    return h_flex().gap(8)
      .child(v_flex().w(30).flex_none().h(PLOT.height).justify_between().items_end()
        .text_size(9).text_color(t.dim).child("100%").child("0%"))
      .child(div().relative().w(PLOT.width).h(PLOT.height).overflow_hidden().rounded(3).bg(t.surface)
        .child(div().absolute().left(3).right(3).top(plotY(50)).h(1).bg(t.border))
        .child(paint(plot.pace, t.muted))
        .when(plot.usage, (el) => el.child(paint(plot.usage, color)))
        .child(div().absolute().left(plotX((at - start) / s.w.seconds) - 2).top(plotY(used) - 2)
          .size(4).rounded(2).bg(color)));
  }

  render() {
    const t = theme();
    const now = Date.now() / 1000;

    const windowState = (src, w) => {
      const v = liveReading(this.rate[src.key], w, now);
      // Once the window expires, wait for a reading with the new reset time.
      const live = Boolean(v);
      const time = live ? clamp(100 - ((v.resets_at - now) / w.seconds) * 100) : null;
      const used = live ? clamp(v.used_percentage) : null;
      const over = live && used > time;
      const reset = live ? new Date(v.resets_at * 1000) : null;
      return { w, live, time, used, over, reset, resetAt: v?.resets_at };
    };

    const snapshots = SOURCES.map((src) => {
      const windows = WINDOWS.map((w) => windowState(src, w));
      return { src, windows, live: windows.some((s) => s.live) };
    });
    const active = snapshots.filter((s) => s.live);

    const formatPct = (s) => (s.live ? `${Math.round(s.used)}` : "—");
    const pctColor = (s) => (!s.live ? t.dim : s.over ? t.blocked : t.foreground);

    const compactTextLen = (snap, weekOnly) => {
      const [five, week] = snap.windows;
      if (weekOnly) {
        const target = week.live ? week : five;
        return formatPct(target).length + 1;
      }
      if (week.live) return formatPct(five).length + 1 + formatPct(week).length + 1;
      return formatPct(five).length + 3;
    };

    // Estimate width at 11px (~7px/char + 12px icon + 3px gap) inside a ~224px trigger area;
    // if 3 active sources wouldn't fit with both windows, fall back to week-only.
    const estimatedWidth = (weekOnly) =>
      active.reduce((sum, s) => sum + 15 + compactTextLen(s, weekOnly) * 7, 0) +
      Math.max(0, active.length - 1) * 8;
    const weekOnly = active.length >= 3 && estimatedWidth(false) > 216;

    const compactItem = (snap) => {
      const [five, week] = snap.windows;
      const parts = [];
      if (weekOnly) {
        const target = week.live ? week : five;
        parts.push(
          div().text_color(pctColor(target)).child(formatPct(target)),
          div().text_color(t.dim).child("%"),
        );
      } else if (week.live) {
        parts.push(
          div().text_color(pctColor(five)).child(formatPct(five)),
          div().text_color(t.dim).child("/"),
          div().text_color(pctColor(week)).child(formatPct(week)),
          div().text_color(t.dim).child("%"),
        );
      } else {
        parts.push(
          div().text_color(pctColor(five)).child(formatPct(five)),
          div().text_color(t.dim).child("%/—"),
        );
      }
      return h_flex().id(`compact-${snap.src.key}`).gap(3).items_center().flex_none()
        .child(image(snap.src.icon).size(12).flex_none())
        .child(h_flex().items_center().whitespace_nowrap().children(parts));
    };

    const trigger = h_flex()
      .id("agent-rate-trigger")
      .w_full()
      .h(31)
      .px(14)
      .gap(6)
      .items_center()
      .justify_between()
      .cursor_pointer()
      .bg(this.open ? t.hover : t.chrome)
      .hover((el) => el.bg(t.hover))
      .child(
        h_flex().flex_1().min_w(0).gap(8).items_center().overflow_hidden()
          .children(
            active.length > 0
              ? active.map(compactItem)
              : [div().text_color(t.dim).whitespace_nowrap().child("Rate —")],
          ),
      )
      .child(
        div().flex_none().text_color(this.open ? t.foreground : t.dim)
          .child(this.open ? "▾" : "▴"),
      );

    const bar = (id, name, pct, color, text, right) =>
      h_flex().id(id).h(13).gap(6).items_center()
        .child(div().w(28).flex_none().text_color(t.dim).child(name))
        .child(div().flex_1().h(5).rounded(3).bg(t.hover)
          .child(div().h_full().rounded(3).bg(color).w(`${pct ?? 0}%`)))
        .child(div().w(30).flex_none().text_color(pct === null ? t.dim : color === t.blocked ? t.blocked : t.foreground).child(text))
        .child(div().w(40).flex_none().text_color(t.dim).child(right));

    const group = (src, s) => {
      const id = `${src.key}-${s.w.key}`;
      const chart = this.open ? this.chart(id, s, t) : null;
      return v_flex().id(id).gap(3)
        .child(h_flex().gap(8).items_start()
          .child(div().w(30).flex_none().text_color(t.dim).child(s.w.label))
          .child(v_flex().flex_1().min_w(0)
            .child(bar(`${id}-time`, "time", s.time, t.muted, s.live ? `${Math.round(s.time)}%` : "—", s.reset ? s.w.when(s.reset) : ""))
            .child(bar(`${id}-used`, "used", s.used, s.over ? t.blocked : t.accent, s.live ? `${Math.round(s.used)}%` : "—", s.reset && s.w.whenUsed ? s.w.whenUsed(s.reset) : ""))))
        .when(chart, (el) => el.child(chart));
    };

    const detail = v_flex()
      .id("agent-rate-detail")
      .w(252)
      .mb(4)
      .px(12)
      .py(10)
      .gap(8)
      .text_size(11)
      .bg(t.chrome)
      .border_1()
      .border_color(t.border)
      .rounded(6)
      .shadow_lg()
      .when(active.length > 0, (el) => el.child(
        h_flex().justify_between().text_size(10)
          .child(div().text_color(t.foreground).child("Usage history"))
          .child(div().text_color(t.muted).child("Dashed = even pace")),
      ))
      .children(
        snapshots.map(({ src, windows }) =>
          v_flex().id(src.key).gap(3)
            .child(h_flex().gap(5).items_center()
              .child(image(src.icon).size(12).flex_none())
              .child(div().text_color(t.dim).child(src.label)))
            .children(windows.map((s) => group(src, s))),
        ),
      );

    return v_flex()
      .size_full()
      .justify_center()
      .text_size(11)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .child(
        Popover.new("agent-rate-popover")
          .anchor("bottom_left")
          .open(this.open)
          .overlay_closable(true)
          .on_open_change((open, cx) => {
            this.open = open;
            cx.notify();
          })
          .trigger(trigger)
          .content(detail),
      );
  }
}
