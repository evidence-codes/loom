// loom bench results: unblind the votes and say which setup made the better
// designs, how sure we can be, and what each setup cost.
//
// Ranking is Bradley–Terry (the model behind chess-style ratings for pairwise
// choices), with ties counted as half a win each way and a 90% interval from
// resampling the votes.

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { rng } from "./export.mjs"

// Votes as stored by the vote page: one document per voter,
// { choices: { "<pairId>": { pick: "A" | "B" | … | "tie", why?: string } } }.
// Accepts an exported list in any wrapping and finds those documents.
export function readVotes(raw) {
  const found = []
  const walk = (v) => {
    if (!v || typeof v !== "object") return
    if (v.choices && typeof v.choices === "object" && !Array.isArray(v.choices)) found.push(v)
    else for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x)
  }
  walk(raw)
  const out = []
  found.forEach((doc, voter) => {
    for (const [pair, c] of Object.entries(doc.choices)) {
      if (!c || typeof c.pick !== "string") continue
      out.push({ voter, pair, pick: c.pick, why: typeof c.why === "string" ? c.why.slice(0, 280) : "" })
    }
  })
  return out
}

// Votes -> comparisons between arms, using the letter key.
export function unblind(votes, key) {
  const out = []
  for (const v of votes) {
    const m = v.pair.match(/^(.+)-([A-H])([A-H])$/)
    if (!m) continue
    const [, brief, x, y] = m
    const letters = key.briefs[brief]?.letters
    if (!letters?.[x] || !letters?.[y]) continue
    if (v.pick !== "tie" && v.pick !== x && v.pick !== y) continue
    const a = letters[x], b = letters[y]
    out.push({ brief, a, b, winner: v.pick === "tie" ? null : letters[v.pick], why: v.why, voter: v.voter })
  }
  return out
}

// Bradley–Terry strengths by the standard MM iteration, geometric mean 1.
export function bradleyTerry(arms, comps) {
  const idx = Object.fromEntries(arms.map((a, i) => [a, i]))
  const n = arms.length
  const wins = Array(n).fill(0)
  const games = Array.from({ length: n }, () => Array(n).fill(0))
  const add = (i, j, w) => {
    games[i][j] += 1
    games[j][i] += 1
    if (w === i) wins[i] += 1
    else if (w === j) wins[j] += 1
    else {
      wins[i] += 0.5
      wins[j] += 0.5
    }
  }
  // A small tie between every pair keeps a setup with no wins from going to zero.
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { games[i][j] += 0.2; games[j][i] += 0.2; wins[i] += 0.1; wins[j] += 0.1 }
  for (const c of comps) if (c.a in idx && c.b in idx) add(idx[c.a], idx[c.b], c.winner == null ? null : idx[c.winner])
  let p = Array(n).fill(1)
  for (let it = 0; it < 500; it++) {
    const next = p.map((pi, i) => {
      let d = 0
      for (let j = 0; j < n; j++) if (j !== i && games[i][j]) d += games[i][j] / (pi + p[j])
      return d ? wins[i] / d : pi
    })
    const g = Math.exp(next.reduce((s, x) => s + Math.log(x), 0) / n)
    const done = next.every((x, i) => Math.abs(x / g - p[i]) < 1e-9)
    p = next.map((x) => x / g)
    if (done) break
  }
  return Object.fromEntries(arms.map((a, i) => [a, p[i]]))
}

// Chance of beating a setup of average strength (strength 1).
const vsAverage = (s) => s / (s + 1)

export function rank(arms, comps, { samples = 1000, seed = 7 } = {}) {
  const base = bradleyTerry(arms, comps)
  const rand = rng(seed)
  const draws = Object.fromEntries(arms.map((a) => [a, []]))
  for (let s = 0; s < samples && comps.length; s++) {
    const pick = Array.from({ length: comps.length }, () => comps[Math.floor(rand() * comps.length)])
    const bt = bradleyTerry(arms, pick)
    for (const a of arms) draws[a].push(vsAverage(bt[a]))
  }
  const pct = (xs, q) => (xs.length ? [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.floor(q * xs.length))] : null)
  return arms
    .map((a) => {
      const mine = comps.filter((c) => c.a === a || c.b === a)
      return {
        arm: a,
        votes: mine.length,
        wins: mine.filter((c) => c.winner === a).length,
        ties: mine.filter((c) => c.winner == null).length,
        losses: mine.filter((c) => c.winner && c.winner !== a).length,
        strength: vsAverage(base[a]),
        low: pct(draws[a], 0.05),
        high: pct(draws[a], 0.95),
      }
    })
    .sort((x, y) => y.strength - x.strength)
}

const pc = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`)
const avg = (xs) => {
  const v = xs.filter((x) => typeof x === "number")
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null
}
const fmt = (x, d = 1) => (x == null ? "–" : (Math.round(x * 10 ** d) / 10 ** d).toString())

// opts: { out, briefs, arms, votes (parsed JSON) }
export function results(opts) {
  const key = JSON.parse(readFileSync(join(opts.out, "key.json"), "utf8"))
  const votes = readVotes(opts.votes)
  const comps = unblind(votes, key)
  const overall = rank(opts.arms, comps)
  const voters = new Set(votes.map((v) => v.voter)).size

  const perBrief = opts.briefs.map((b) => {
    const cs = comps.filter((c) => c.brief === b.id)
    const row = { brief: b.id, title: b.title, votes: cs.length }
    for (const a of opts.arms) {
      const mine = cs.filter((c) => c.a === a || c.b === a)
      row[a] = mine.length ? (mine.filter((c) => c.winner === a).length + mine.filter((c) => c.winner == null).length / 2) / mine.length : null
    }
    return row
  })

  const runs = (a) =>
    opts.briefs
      .map((b) => {
        const f = join(opts.out, b.id, a, "run.json")
        const c = join(opts.out, b.id, a, "capture.json")
        return { run: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null, cap: existsSync(c) ? JSON.parse(readFileSync(c, "utf8")) : null }
      })
      .filter((x) => x.run)
  const cost = opts.arms.map((a) => {
    const rs = runs(a)
    return {
      arm: a,
      runs: rs.length,
      failed: rs.filter((r) => !r.run.ok).length,
      minutes: avg(rs.map((r) => r.run.seconds / 60)),
      outputTokens: avg(rs.map((r) => r.run.usage?.output)),
      costUsd: rs.reduce((s, r) => s + (r.run.usage?.costUsd ?? 0), 0),
      costNote: rs.find((r) => r.run.usage?.costNote)?.run.usage.costNote ?? "",
      colors: avg(rs.map((r) => r.cap?.metrics?.colors)),
      typeSizes: avg(rs.map((r) => r.cap?.metrics?.typeSizes)),
      textStyles: avg(rs.map((r) => r.cap?.metrics?.textStyles)),
      lowContrast: avg(rs.map((r) => r.cap?.metrics?.lowContrast)),
      overflow: rs.filter((r) => r.cap?.metrics?.overflow?.length).length,
      consoleErrors: rs.reduce((s, r) => s + (r.cap?.metrics?.consoleErrors ?? 0), 0),
    }
  })

  const reasons = Object.fromEntries(opts.arms.map((a) => [a, comps.filter((c) => c.winner === a && c.why).map((c) => c.why)]))
  const excluded = Object.entries(key.briefs).flatMap(([b, k]) => k.excluded.map((e) => `${b} / ${e.arm}: ${e.reason}`))

  const L = []
  L.push(`# Bench results\n`)
  L.push(`${comps.length} blind votes from ${voters} voter${voters === 1 ? "" : "s"} across ${perBrief.filter((r) => r.votes).length} briefs.`)
  if (comps.length < 60) L.push(`\nFew votes so far: treat the order as provisional until the intervals stop overlapping.`)
  L.push(`\n## Overall\n\n"Beats average" is the modelled chance of winning against a setup of average strength; the range is a 90% interval.\n`)
  L.push(`| Setup | Beats average | 90% range | Won | Tied | Lost |`)
  L.push(`|---|---|---|---|---|---|`)
  for (const r of overall) L.push(`| ${r.arm} | ${pc(r.strength)} | ${pc(r.low)}–${pc(r.high)} | ${r.wins} | ${r.ties} | ${r.losses} |`)
  L.push(`\n## By brief\n\nShare of that brief's matchups won (ties count half).\n`)
  L.push(`| Brief | Votes | ${opts.arms.join(" | ")} |`)
  L.push(`|---|---|${opts.arms.map(() => "---").join("|")}|`)
  for (const r of perBrief) L.push(`| ${r.title} | ${r.votes} | ${opts.arms.map((a) => pc(r[a])).join(" | ")} |`)
  L.push(`\n## What the browser painted, and what it cost\n\nAverages per run. Fewer colours, type sizes and text styles usually means a tighter system; low contrast counts text below WCAG AA on a solid background.\n`)
  L.push(`| Setup | Runs | Failed | Minutes | Output tokens | Cost | Colours | Type sizes | Text styles | Low contrast | Overflowing runs | Console errors |`)
  L.push(`|---|---|---|---|---|---|---|---|---|---|---|---|`)
  for (const c of cost)
    L.push(`| ${c.arm} | ${c.runs} | ${c.failed} | ${fmt(c.minutes)} | ${c.outputTokens == null ? "–" : Math.round(c.outputTokens).toLocaleString("en")} | ${c.costUsd ? `$${c.costUsd.toFixed(2)}` : "–"} | ${fmt(c.colors)} | ${fmt(c.typeSizes)} | ${fmt(c.textStyles)} | ${fmt(c.lowContrast)} | ${c.overflow} | ${c.consoleErrors} |`)
  const notes = [...new Set(cost.map((c) => c.costNote).filter(Boolean))]
  if (notes.length) L.push(`\nCost: ${notes.join("; ")}.`)
  L.push(`\n## Why voters picked each setup\n`)
  for (const a of opts.arms) {
    L.push(`**${a}**`)
    L.push(reasons[a].length ? reasons[a].slice(0, 15).map((w) => `- ${w}`).join("\n") : "- (no reasons given)")
    L.push("")
  }
  if (excluded.length) L.push(`## Left out of the vote\n\n${excluded.map((e) => `- ${e}`).join("\n")}\n`)

  const md = L.join("\n") + "\n"
  writeFileSync(join(opts.out, "results.md"), md)
  writeFileSync(join(opts.out, "results.json"), JSON.stringify({ overall, perBrief, cost, voters, votes: comps.length }, null, 2))
  return { md, overall, perBrief, cost, file: join(opts.out, "results.md") }
}
