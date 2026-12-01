#!/usr/bin/env node
// Renders the generated parts of the profile README:
// the banner and one card per repository (assets/repos/) from public GitHub data,
// the introduction from intro.txt, and the matching sections of README.md.
// Local run: GITHUB_TOKEN=$(gh auth token) node scripts/render.mjs

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LOGIN = process.env.GITHUB_REPOSITORY_OWNER ?? "WANAB3";
const ROOT = new URL("../", import.meta.url);

// Banner layout in px: 840 wide, height follows ROWS.
const W = 840;
const ROW = 24;
const ROWS = 8; // rows per pane
const VISITED = 4; // repositories the cursor visits before it rests on the first
const AVATAR = { x: 20, y: 48, size: 64 };
const BAND = AVATAR.y + AVATAR.size + 12; // bottom of the account summary
const PANES = BAND + 38; // top of the three panes
const BOTTOM = PANES + ROWS * ROW;
const STATUS = BOTTOM + 12;
const H = BOTTOM + 48;
const LEFT = { x: 14, w: 200 };
const MID = { x: 234, w: 270 };
const RIGHT = { x: 526, w: 300 };

// Repository cards: two of them and the space between inline images are as wide as the banner.
const CARD = { w: 418, h: 150, pad: 16 };
const CARDS = 12;

// The banner and the introduction are drawn twice. On a profile page the README column is
// narrower than 600px below a 1040px viewport, and a wide drawing would be scaled down until
// its text is too small to read. There the page shows the narrow drawing, as wide as a card.
const NARROW_BELOW = 1040; // px of viewport width
const NARROW = { w: CARD.w, avatar: { x: 20, y: 48, size: 56 }, rows: 5 };

const BG = "#0d1117";
const CHROME = "#161b22";
const BORDER = "#30363d";
const LINE = "#21262d";
const MUTED = "#8b949e";
const BLUE = "#58a6ff";
const GREEN = "#3fb950";

// Advance of the widest monospace font in the stack (SF Mono) as a share of the font size.
// It only decides how much text fits; right-aligned text is anchored by the renderer.
const ADVANCE = 0.62;
const fit = (px, fontSize = 14) => Math.floor(px / (fontSize * ADVANCE));

// Every animation runs once and ends by itself in under five seconds: an image cannot offer
// a pause control. `at` turns a moment in seconds into a keyframe offset.
const MOTION = 4.6;
const at = (seconds, nudge = 0) => `${+((seconds / MOTION) * 100 + nudge).toFixed(2)}%`;

const STYLE = `text { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; font-size: 14px; fill: #c9d1d9; }
.dim { fill: ${MUTED}; }
.dir { fill: ${BLUE}; }
.sel { fill: ${BG}; font-weight: 600; }
.bright { fill: #f0f6fc; font-weight: 600; }
.bold { font-weight: 600; }
.big { font-size: 17px; }
.small { font-size: 13px; }
.tiny { font-size: 12px; }`;

const ICONS = `<path id="dir" d="M1 3.5A1.5 1.5 0 0 1 2.5 2h3.4l1.6 1.8h6A1.5 1.5 0 0 1 15 5.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5z"/>
<path id="file" d="M4.5 1.5h4.6a1 1 0 0 1 .7.3l3.4 3.4a1 1 0 0 1 .3.7V13a1.5 1.5 0 0 1-1.5 1.5h-7.5A1.5 1.5 0 0 1 3 13V3a1.5 1.5 0 0 1 1.5-1.5z"/>`;

const QUERY = `
query ($login: String!) {
  user(login: $login) {
    login
    name
    createdAt
    avatarUrl(size: ${AVATAR.size * 2})
    followers { totalCount }
    repositories(first: 100, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, orderBy: { field: STARGAZERS, direction: DESC }) {
      nodes {
        name
        url
        description
        isArchived
        createdAt
        stargazerCount
        licenseInfo { spdxId }
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
        defaultBranchRef {
          name
          target {
            ... on Commit {
              history { totalCount }
              tree { entries { name type object { ... on Blob { byteSize } } } }
            }
          }
        }
      }
    }
  }
}`;

// ── Text ────────────────────────────────────────────────────────────────────

// Characters a terminal draws two cells wide (CJK, fullwidth forms, emoji).
const WIDE_SET = String.raw`\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\p{Extended_Pictographic}`;
const WIDE = new RegExp(`[${WIDE_SET}]`, "u");
const PIECES = new RegExp(`[${WIDE_SET}]|[^${WIDE_SET}]+`, "gu");

function cells(s) {
  let n = 0;
  for (const ch of s) n += WIDE.test(ch) ? 2 : 1;
  return n;
}

// Longest prefix of `s` that fits in `max` cells.
function take(s, max) {
  let out = "";
  let n = 0;
  for (const ch of s) {
    n += WIDE.test(ch) ? 2 : 1;
    if (n > max) break;
    out += ch;
  }
  return out;
}

const truncate = (s, max) => (cells(s) <= max ? s : `${take(s, max - 1)}…`);

// Word-wraps to `max` cells; wide characters may break anywhere. Text past `maxLines` is cut with an ellipsis.
function wrap(text, max, maxLines) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let gap = " ";
    for (let piece of word.match(PIECES)) {
      const joined = line ? line + gap + piece : piece;
      gap = "";
      if (cells(joined) <= max) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      for (; cells(piece) > max; piece = piece.slice(take(piece, max).length)) lines.push(take(piece, max));
      line = piece;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), truncate(`${lines[maxLines - 1]}…`, max)];
}

// "a · b · c" from as many leading parts as fit in `max` cells, so nothing is cut mid-word.
function fitted(parts, max) {
  let out = "";
  for (const part of parts.filter(Boolean)) {
    const next = out ? `${out} · ${part}` : part;
    if (cells(next) > max) break;
    out = next;
  }
  return out;
}

function size(bytes) {
  const units = ["B", "K", "M", "G"];
  let n = bytes;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return (unit && n < 10 ? n.toFixed(1) : Math.round(n)) + units[unit];
}

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const num = (n) => +n.toFixed(2);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const cls = (...names) => {
  const list = names.filter(Boolean).join(" ");
  return list && ` class="${list}"`;
};
// Japanese text declares its language, so that renderers pick Japanese glyphs for kanji.
const lang = (s) => (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s) ? ' xml:lang="ja"' : "");

// ── Data ────────────────────────────────────────────────────────────────────

// [{ name, color, size }] → largest first, each with its share of the total.
function shares(languages) {
  const total = languages.reduce((sum, l) => sum + l.size, 0);
  return languages.map((l) => ({ ...l, share: l.size / total })).sort((a, b) => b.share - a.share);
}

async function load(login, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `bearer ${token}`, "content-type": "application/json", "user-agent": "profile-banner" },
    body: JSON.stringify({ query: QUERY, variables: { login } }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body)}`);
  const { user } = body.data;

  // PNG on request: the CDN otherwise picks a format per client, and the bytes land in the SVG.
  const avatar = await fetch(user.avatarUrl, { headers: { accept: "image/png" } });
  if (!avatar.ok) throw new Error(`Avatar ${avatar.status}: ${user.avatarUrl}`);

  const repos = user.repositories.nodes
    // The profile repository itself, archived work and empty repositories are not projects to show.
    .filter((r) => r.name !== user.login && !r.isArchived && r.defaultBranchRef)
    .sort((a, b) => b.stargazerCount - a.stargazerCount || b.createdAt.localeCompare(a.createdAt))
    .map((r) => {
      const commit = r.defaultBranchRef.target;
      const license = r.licenseInfo?.spdxId;
      return {
        name: r.name,
        url: r.url,
        description: r.description?.trim() ?? "",
        stars: r.stargazerCount,
        license: license === "NOASSERTION" ? undefined : license,
        branch: r.defaultBranchRef.name,
        commits: commit.history.totalCount,
        languages: shares(r.languages.edges.map((e) => ({ name: e.node.name, color: e.node.color ?? MUTED, size: e.size }))),
        // As yazi lists a directory: hidden files off, directories first, case-insensitive.
        entries: commit.tree.entries
          .filter((e) => !e.name.startsWith("."))
          .map((e) => ({ name: e.name, dir: e.type === "tree", size: e.object?.byteSize }))
          .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" })),
      };
    });

  const totals = new Map();
  for (const l of repos.flatMap((r) => r.languages)) {
    totals.set(l.name, { name: l.name, color: l.color, size: (totals.get(l.name)?.size ?? 0) + l.size });
  }

  return {
    login: user.login,
    name: user.name ?? user.login,
    since: user.createdAt.slice(0, 4),
    avatar: `data:${avatar.headers.get("content-type")};base64,${Buffer.from(await avatar.arrayBuffer()).toString("base64")}`,
    followers: user.followers.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stars, 0),
    commits: repos.reduce((sum, r) => sum + r.commits, 0),
    languages: shares([...totals.values()]),
    repos,
  };
}

// ── Shared drawing ──────────────────────────────────────────────────────────

// A rounded window with a 36px title strip.
const frame = (w, h) => `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="${BG}" stroke="${BORDER}"/>
<path d="M1 36V10.5A9.5 9.5 0 0 1 10.5 1h${w - 21}a9.5 9.5 0 0 1 9.5 9.5V36z" fill="${CHROME}"/>
<path d="M1 36.5h${w - 2}" stroke="${BORDER}"/>`;

// A terminal window: the frame, its three buttons and what runs in it.
const terminal = (w, h, program) => `${frame(w, h)}
<circle cx="22" cy="18.5" r="6" fill="#ff5f57"/><circle cx="42" cy="18.5" r="6" fill="#febc2e"/><circle cx="62" cy="18.5" r="6" fill="#28c840"/>
<text x="${w / 2}" y="23" text-anchor="middle" class="dim small">${program}</text>`;

// Languages worth drawing: at most `max`, at least 1% each; the rest is folded into "Other".
function segments(languages, max) {
  if (!languages.length) return [];
  const top = languages.filter((l) => Math.round(l.share * 100) >= 1).slice(0, max);
  const rest = 1 - top.reduce((sum, l) => sum + l.share, 0);
  return Math.round(rest * 100) >= 1 ? [...top, { name: "Other", color: MUTED, share: rest }] : top;
}

function bar(languages, x, y, w, h) {
  const parts = segments(languages, 6);
  const gap = 2;
  const scale = (w - gap * (parts.length - 1)) / parts.reduce((sum, l) => sum + l.share, 0);
  let left = x;
  return parts
    .map((l) => {
      const width = l.share * scale;
      const rect = `<rect x="${num(left)}" y="${y}" width="${num(width)}" height="${h}" rx="${h / 2}" fill="${l.color}"/>`;
      left += width + gap;
      return rect;
    })
    .join("");
}

// "● TypeScript 82%  ● Rust 10%" from x; stops before it would pass x + w.
function legend(languages, x, y, w) {
  const items = [];
  let left = x;
  for (const l of segments(languages, 3)) {
    const label = `${l.name} ${Math.round(l.share * 100)}%`;
    const width = 14 + cells(label) * 12 * ADVANCE;
    if (left + width > x + w) break;
    items.push(`<circle cx="${num(left + 4)}" cy="${y - 4}" r="4" fill="${l.color}"/><text x="${num(left + 14)}" y="${y}" class="dim tiny">${esc(label)}</text>`);
    left += width + 16;
  }
  return items.join("");
}

const repoFacts = (repo) => [repo.license, count(repo.commits, "commit"), repo.stars && `★ ${repo.stars}`];

// README markup for a drawing that has a narrow version for small screens.
const picture = (name, alt) => `<p>
  <picture>
    <source media="(max-width: ${NARROW_BELOW - 1}px)" srcset="assets/${name}-narrow.svg">
    <img src="assets/${name}.svg" alt="${esc(alt)}">
  </picture>
</p>`;

// ── Banner ──────────────────────────────────────────────────────────────────

const bannerTitle = (p) => `${p.login}'s GitHub profile as a terminal: account summary and a yazi-style view of public repositories`;

// A status-bar chip at height y. `anchor` is its left edge, or its right edge when `end` is set.
function chip(label, anchor, y, fill, tone, end = false) {
  const w = Math.round(cells(label) * 13 * ADVANCE) + 16;
  const x = end ? anchor - w : anchor;
  const svg = `<rect x="${x}" y="${y}" width="${w}" height="22" rx="5" fill="${fill}"/><text x="${x + w / 2}" y="${y + 16}" text-anchor="middle"${cls(tone, "small")}>${esc(label)}</text>`;
  return { svg, x, right: x + w };
}

const corner = (side) => Math.round(side * 0.22);
const avatarClip = ({ x, y, size: side }) => `<clipPath id="avatar"><rect x="${x}" y="${y}" width="${side}" height="${side}" rx="${corner(side)}"/></clipPath>`;

// Account summary: avatar, name, counts, and the languages across all repositories.
function summary(p, { avatar, nameCells, textWidth, languages }) {
  const { x, y, size: side } = avatar;
  const textX = x + side + 14;
  const facts = [
    count(p.repos.length, "repo"),
    count(p.commits, "commit"),
    p.stars && `★ ${p.stars}`,
    p.followers && count(p.followers, "follower"),
    `since ${p.since}`,
  ];
  const handle = p.name === p.login ? "" : `<tspan class="dim small"> @${esc(p.login)}</tspan>`;
  return [
    `<image href="${p.avatar}" x="${x}" y="${y}" width="${side}" height="${side}" clip-path="url(#avatar)"/>`,
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="${side - 1}" height="${side - 1}" rx="${corner(side) - 0.5}" fill="none" stroke="${BORDER}"/>`,
    `<text x="${textX}" y="${y + side / 2 - 4}" class="bright big">${esc(truncate(p.name, nameCells))}${handle}</text>`,
    `<text x="${textX}" y="${y + side / 2 + 19}" class="dim small">${esc(fitted(facts, fit(textWidth, 13)))}</text>`,
    bar(p.languages, languages.x, languages.y, languages.w, 8),
    legend(p.languages, languages.x, languages.legend, languages.w),
  ].join("\n");
}

// A pane of repositories. The marked one is the directory being browsed (muted mark) or,
// with `cursor`, the hovered entry (the blue cursor line).
function repoRows(repos, marked, pane, top, capacity, cursor = false) {
  const shown = repos.length > capacity ? repos.slice(0, capacity - 1) : repos;
  const right = pane.x + pane.w;
  const rows = shown.map((repo, i) => {
    const y = top + i * ROW;
    const on = i === marked;
    const hover = on && cursor;
    const primary = repo.languages[0];
    const stars = repo.stars ? `★ ${repo.stars}` : "";
    const taken = 54 + (stars ? cells(stars) * 12 * ADVANCE + 8 : 0);
    return [
      on ? `<rect x="${pane.x}" y="${y}" width="${pane.w}" height="${ROW}" rx="5" fill="${hover ? BLUE : LINE}"/>` : "",
      `<use href="#dir" x="${pane.x + 8}" y="${y + 4}" class="${hover ? "sel" : "dir"}"/>`,
      `<text x="${pane.x + 30}" y="${y + 17}" class="${hover ? "sel" : on ? "bright" : "dir"}">${esc(truncate(repo.name, fit(pane.w - taken)))}</text>`,
      stars ? `<text x="${right - 22}" y="${y + 17}" text-anchor="end" class="${hover ? "sel" : "dim"} tiny">${stars}</text>` : "",
      primary ? `<circle cx="${right - 12}" cy="${y + 12}" r="4" fill="${primary.color}"${hover ? ` stroke="${BG}" stroke-width="1.5"` : ""}/>` : "",
    ].join("");
  });
  if (shown.length < repos.length) {
    rows.push(`<text x="${pane.x + 30}" y="${top + (capacity - 1) * ROW + 17}" class="dim">+${repos.length - shown.length} more</text>`);
  }
  return rows.join("\n");
}

// Current pane: the repository's top level, README hovered and scrolled into view.
function fileRows(entries, hover, start) {
  return entries
    .slice(start, start + ROWS)
    .map((entry, i) => {
      const y = PANES + i * ROW;
      const on = start + i === hover;
      return [
        on ? `<rect x="${MID.x}" y="${y}" width="${MID.w}" height="${ROW}" rx="5" fill="${BLUE}"/>` : "",
        `<use href="#${entry.dir ? "dir" : "file"}" x="${MID.x + 8}" y="${y + 4}" class="${on ? "sel" : entry.dir ? "dir" : "dim"}"/>`,
        `<text x="${MID.x + 30}" y="${y + 17}"${cls(on ? "sel" : entry.dir && "dir")}>${esc(truncate(entry.name, fit(MID.w - 96)))}</text>`,
        entry.size == null ? "" : `<text x="${MID.x + MID.w - 10}" y="${y + 17}" text-anchor="end" class="${on ? "sel" : "dim"} tiny">${size(entry.size)}</text>`,
      ].join("");
    })
    .join("\n");
}

// Preview pane: what the hovered README is about.
function preview(repo) {
  return [
    `<text x="${RIGHT.x}" y="${PANES + 17}"><tspan class="dim"># </tspan><tspan class="bright">${esc(truncate(repo.name, fit(RIGHT.w) - 2))}</tspan></text>`,
    ...wrap(repo.description, fit(RIGHT.w), 4).map((line, i) => `<text x="${RIGHT.x}" y="${PANES + 47 + i * 21}"${lang(repo.description)}>${esc(line)}</text>`),
    bar(repo.languages, RIGHT.x, BOTTOM - 54, RIGHT.w, 6),
    legend(repo.languages, RIGHT.x, BOTTOM - 30, RIGHT.w),
    `<text x="${RIGHT.x}" y="${BOTTOM - 8}" class="dim tiny">${esc(fitted(repoFacts(repo), fit(RIGHT.w, 12)))}</text>`,
  ].join("\n");
}

const MODE = chip("NOR", 14, STATUS, BLUE, "sel");

// Everything that changes when the cursor moves to another repository.
function state(p, index) {
  const repo = p.repos[index];
  const { entries } = repo;
  const hover = Math.max(0, entries.findIndex((e) => /^readme(\.md)?$/i.test(e.name)));
  const start = Math.max(0, Math.min(hover - 3, entries.length - ROWS));
  const hovered = entries[hover];

  const sizeChip = hovered?.size == null ? null : chip(size(hovered.size), MODE.right + 6, STATUS, LINE, "");
  const position = chip(`${hovered ? hover + 1 : 0}/${entries.length}`, W - 14, STATUS, BLUE, "sel", true);
  return [
    `<g class="${index ? `s s${index}` : "s0"}">`,
    `<text x="20" y="${PANES - 14}" class="dir bold">github.com/${esc(p.login)}/<tspan class="bright">${esc(truncate(repo.name, 60))}</tspan></text>`,
    repoRows(p.repos, index, LEFT, PANES, ROWS),
    fileRows(entries, hover, start),
    preview(repo),
    sizeChip?.svg ?? "",
    hovered ? `<text x="${(sizeChip ?? MODE).right + 10}" y="${STATUS + 16}">${esc(truncate(hovered.name, 40))}</text>` : "",
    `<text x="${position.x - 10}" y="${STATUS + 16}" text-anchor="end" class="dim small">${esc(truncate(repo.branch, 24))}</text>`,
    position.svg,
    "</g>",
  ].join("\n");
}

// One pass over the visited repositories, then rest on the first.
function tour(states) {
  if (states < 2) return "";
  const first = 1.2;
  const step = (MOTION - first) / (states - 1);
  const frames = [`@keyframes s0 { 0%, ${at(first)} { opacity: 1; } ${at(first, 0.01)}, 100% { opacity: 0; } }`];
  for (let i = 1; i < states; i++) {
    const from = first + (i - 1) * step;
    const to = first + i * step;
    const hide = i === states - 1 ? "" : ` ${at(to, 0.01)}, 100% { opacity: 0; }`;
    frames.push(`@keyframes s${i} { 0%, ${at(from)} { opacity: 0; } ${at(from, 0.01)}, ${at(to)} { opacity: 1; }${hide} }`);
  }
  const rules = frames.map((_, i) => `  .s${i} { animation: s${i} ${MOTION}s; }`);
  return `${frames.join("\n")}\n@media (prefers-reduced-motion: no-preference) {\n${rules.join("\n")}\n}`;
}

// Three panes: the repositories, the files of the one being browsed, and what its README says.
export function renderBanner(p) {
  const states = Math.min(p.repos.length, VISITED);
  const languages = { x: 470, y: AVATAR.y + 18, w: W - 14 - 470, legend: AVATAR.y + 51 };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="title">
<title id="title">${esc(bannerTitle(p))}</title>
<style>
${STYLE}
.s { opacity: 0; }
${tour(states)}
</style>
<defs>
${ICONS}
${avatarClip(AVATAR)}
</defs>
${terminal(W, H, "yazi")}
${summary(p, { avatar: AVATAR, nameCells: 20, textWidth: languages.x - 16 - (AVATAR.x + AVATAR.size + 14), languages })}
<path d="M1 ${BAND}.5h${W - 2}" stroke="${LINE}"/>
<path d="M224.5 ${PANES}v${ROWS * ROW}M514.5 ${PANES}v${ROWS * ROW}" stroke="${LINE}"/>
${MODE.svg}
${Array.from({ length: states }, (_, i) => state(p, i)).join("\n")}
</svg>
`;
}

// One pane: the account summary above the list of repositories, the first one hovered. No motion.
export function renderBannerNarrow(p) {
  const { w, avatar, rows: capacity } = NARROW;
  const languages = { x: 20, y: avatar.y + avatar.size + 12, w: w - 40 };
  languages.legend = languages.y + 28;
  const line = languages.legend + 12;
  const path = line + 24;
  const top = path + 12;
  const rows = Math.min(p.repos.length, capacity);
  const status = top + rows * ROW + 12;
  const h = status + 36;
  const mode = chip("NOR", 14, status, BLUE, "sel");
  const position = chip(`${p.repos.length ? 1 : 0}/${p.repos.length}`, w - 14, status, BLUE, "sel", true);
  const hovered = p.repos[0];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">
<title id="title">${esc(bannerTitle(p))}</title>
<style>
${STYLE}
</style>
<defs>
${ICONS}
${avatarClip(avatar)}
</defs>
${terminal(w, h, "yazi")}
${summary(p, { avatar, nameCells: 14, textWidth: w - 20 - (avatar.x + avatar.size + 14), languages })}
<path d="M1 ${line}.5h${w - 2}" stroke="${LINE}"/>
<text x="20" y="${path}" class="dir bold">github.com/${esc(p.login)}</text>
${repoRows(p.repos, 0, { x: 14, w: w - 28 }, top, capacity, true)}
${mode.svg}
${hovered ? `<text x="${mode.right + 10}" y="${status + 16}">${esc(truncate(hovered.name, fit(position.x - mode.right - 24)))}</text>` : ""}
${position.svg}
</svg>
`;
}

// ── Introduction ────────────────────────────────────────────────────────────

const COMMAND = "whoami";
const TYPED = { x: 54, cell: 8.4 }; // the command's advance is forced, so each step uncovers exactly one character

// "~ ❯" at a baseline.
const prompt = (y) =>
  `<text x="20" y="${y}" class="dir bold">~</text><path d="M37 ${y - 9.5}l4.5 4.5-4.5 4.5" fill="none" stroke="${GREEN}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
const cursor = (x, y) => `<rect x="${x}" y="${y - 13.5}" width="${TYPED.cell}" height="17" rx="1" fill="${BLUE}"/>`;

// The narrow drawing has larger body text: on a phone it is still scaled down a little.
export const INTRO = {
  wide: { w: W, hero: 30, body: 14, perLine: 2, rows: 5 },
  narrow: { w: NARROW.w, hero: 28, body: 16, perLine: 3, rows: 6 },
};

// The introduction as what `whoami` prints: the first line large, the rest as plain output.
// With motion allowed the command is typed, the output follows, and the cursor blinks twice.
export function renderIntro(lines, login, layout) {
  const { w } = layout;
  const [headline, ...rest] = lines;
  const body = rest
    .flatMap((line) => wrap(line, fit(w - 40, layout.body), layout.perLine).map((text) => ({ text, lang: lang(line) })))
    .slice(0, layout.rows);
  const pitch = layout.body + 8;
  const first = 62;
  const hero = first + layout.hero + 10;
  const bodyY = hero + layout.body + 14;
  const last = (body.length ? bodyY + (body.length - 1) * pitch : hero) + 32;
  const h = last + 20;

  const width = COMMAND.length * TYPED.cell;
  const typing = 0.5; // the cursor waits at the prompt until then
  const typed = typing + COMMAND.length * 0.09;
  const printed = typed + 0.3;
  const ready = printed + 0.36;
  const shift = `transform: translateX(${num(width)}px);`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">
<title id="title">${esc(lines.join(" / "))}</title>
<style>
${STYLE}
.hero { font-size: ${layout.hero}px; font-weight: 700; fill: url(#hero); }
.body { font-size: ${layout.body}px; }
.type { opacity: 0; }
@keyframes type {
  0%, ${at(typing)} { transform: translateX(0); opacity: 1; animation-timing-function: steps(${COMMAND.length}, end); }
  ${at(typed)}, ${at(printed)} { ${shift} opacity: 1; }
  ${at(printed, 0.01)}, 100% { ${shift} opacity: 0; }
}
@keyframes printed { 0%, ${at(printed)} { opacity: 0; } ${at(printed, 0.01)}, 100% { opacity: 1; } }
@keyframes ready { 0%, ${at(ready)} { opacity: 0; } ${at(ready, 0.01)}, 100% { opacity: 1; } }
@keyframes blink { 0%, ${at(2.3)} { opacity: 1; } ${at(2.3, 0.01)}, ${at(2.8)} { opacity: 0; } ${at(2.8, 0.01)}, ${at(3.4)} { opacity: 1; } ${at(3.4, 0.01)}, ${at(3.9)} { opacity: 0; } ${at(3.9, 0.01)}, 100% { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .type { animation: type ${MOTION}s; }
  .printed { animation: printed ${MOTION}s; }
  .ready { animation: ready ${MOTION}s; }
  .blink { animation: blink ${MOTION}s; }
}
</style>
<defs>
<linearGradient id="hero"><stop offset="0" stop-color="#79c0ff"/><stop offset="1" stop-color="#d2a8ff"/></linearGradient>
</defs>
${terminal(w, h, "zsh")}
${prompt(first)}
<text x="${w - 20}" y="${first}" text-anchor="end" class="dim small">${esc(login)}@github</text>
<text x="${TYPED.x}" y="${first}" textLength="${num(width)}" class="bright">${COMMAND}</text>
<g class="type"><rect x="${TYPED.x}" y="${first - 16}" width="${num(width + 12)}" height="22" fill="${BG}"/>${cursor(TYPED.x, first)}</g>
<g class="printed">
<text x="20" y="${hero}" class="hero"${lang(headline)}>${esc(truncate(headline, fit(w - 40, layout.hero)))}</text>
${body.map((line, i) => `<text x="20" y="${bodyY + i * pitch}" class="body"${line.lang}>${esc(line.text)}</text>`).join("\n")}
</g>
<g class="ready">${prompt(last)}<g class="blink">${cursor(TYPED.x, last)}</g></g>
</svg>
`;
}

// ── Repository cards ────────────────────────────────────────────────────────

const label = (repo) => repo.name + (repo.description && ` — ${repo.description}`);

export function renderCard(repo) {
  const { w, h, pad } = CARD;
  const inner = w - pad * 2;
  const meta = fitted(repoFacts(repo), fit(inner / 2, 12));
  const name = truncate(repo.name, fit(inner - 40 - cells(meta) * 12 * ADVANCE));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">
<title id="title">${esc(label(repo))}</title>
<style>
${STYLE}
</style>
<defs>
${ICONS}
</defs>
${frame(w, h)}
<use href="#dir" x="${pad - 2}" y="10" class="dir"/>
<text x="${pad + 22}" y="23" class="bright">${esc(name)}</text>
<text x="${w - pad}" y="23" text-anchor="end" class="dim tiny">${esc(meta)}</text>
${wrap(repo.description, fit(inner), 3)
  .map((line, i) => `<text x="${pad}" y="${61 + i * 21}"${lang(repo.description)}>${esc(line)}</text>`)
  .join("\n")}
${bar(repo.languages, pad, h - 34, inner, 6)}
${legend(repo.languages, pad, h - 11, inner)}
</svg>
`;
}

const cards = (p) => p.repos.slice(0, CARDS);

// One linked card per repository, as an HTML block: the images flow side by side where the
// column is wide enough, whatever the renderer does with line breaks.
export function renderProjects(p) {
  const links = cards(p).map((repo) => `  <a href="${repo.url}"><img src="assets/repos/${repo.name}.svg" alt="${esc(label(repo))}"></a>`);
  return links.length ? `<p>\n${links.join("\n")}\n</p>` : "";
}

// ── README ──────────────────────────────────────────────────────────────────

// Replaces what stands between <!-- name:start --> and <!-- name:end -->.
function section(readme, name, content) {
  const start = `<!-- ${name}:start -->`;
  const end = `<!-- ${name}:end -->`;
  const from = readme.indexOf(start);
  const to = readme.indexOf(end);
  if (from < 0 || to < from) throw new Error(`README.md needs ${start} and ${end}`);
  return `${readme.slice(0, from + start.length)}\n${content && `${content}\n`}${readme.slice(to)}`;
}

export function renderReadme(readme, p, intro) {
  const sections = {
    banner: picture("banner", bannerTitle(p)),
    intro: intro.length ? picture("intro", intro.join(" / ")) : "",
    projects: renderProjects(p),
  };
  return Object.entries(sections).reduce((text, [name, content]) => section(text, name, content), readme);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set. Locally: GITHUB_TOKEN=$(gh auth token) node scripts/render.mjs");
  const profile = await load(LOGIN, token);
  const asset = (name) => new URL(`assets/${name}`, ROOT);

  writeFileSync(asset("banner.svg"), renderBanner(profile));
  writeFileSync(asset("banner-narrow.svg"), renderBannerNarrow(profile));

  // intro.txt: the first line is shown large, the following lines below it. Empty means no introduction.
  const intro = readFileSync(new URL("intro.txt", ROOT), "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  for (const [file, layout] of [["intro.svg", INTRO.wide], ["intro-narrow.svg", INTRO.narrow]]) {
    if (intro.length) writeFileSync(asset(file), renderIntro(intro, profile.login, layout));
    else rmSync(asset(file), { force: true });
  }

  // Rebuilt from scratch so that cards of renamed or deleted repositories do not linger.
  rmSync(asset("repos/"), { recursive: true, force: true });
  mkdirSync(asset("repos/"));
  for (const repo of cards(profile)) writeFileSync(asset(`repos/${repo.name}.svg`), renderCard(repo));

  const readme = new URL("README.md", ROOT);
  writeFileSync(readme, renderReadme(readFileSync(readme, "utf8"), profile, intro));
  console.log(`${count(profile.repos.length, "repo")} → README.md and assets/`);
}
