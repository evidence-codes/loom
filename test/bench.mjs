// Bench self-test: the whole pipeline with stand-in agents, so nothing is spent.
// Checks each setup's isolation, what gets recorded, real captures of the
// results, that the vote export leaks no setup names, and the unblinded ranking.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync, rmSync } from "node:fs"
import { tmpdir, homedir } from "node:os"
import { join } from "node:path"

const work = mkdtempSync(join(tmpdir(), "loom-bench-test-"))
process.env.LOOM_HOME = join(work, "loomhome")
const realHome = homedir()

// Stand-in agents: write a small page into their working folder, note what
// they were started with, and print usage the way the real CLIs do.
const stubs = join(work, "stubs")
mkdirSync(stubs)
const page = (color) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;height:1350px;background:${color};font:64px/1.2 Georgia,serif;color:#111;display:grid;place-items:center}</style></head><body><h1>Night Market</h1></body></html>`
writeFileSync(
  join(stubs, "codex"),
  `#!/usr/bin/env node
const fs = require("fs"), path = require("path")
const a = process.argv.slice(2)
if (a[0] === "--version") process.exit(0)
if (a[0] === "login") { const key = fs.readFileSync(0, "utf8"); fs.mkdirSync(process.env.CODEX_HOME, { recursive: true }); fs.writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), JSON.stringify({ key })); process.exit(0) }
const dir = a[a.indexOf("-C") + 1]
const skills = fs.existsSync(path.join(process.env.CODEX_HOME, "skills")) ? fs.readdirSync(path.join(process.env.CODEX_HOME, "skills")) : []
const loom = skills.includes("loom-workflow")
fs.writeFileSync(path.join(dir, "index.html"), ${JSON.stringify(page("#f2d8a0"))}.replace("#f2d8a0", loom ? "#c9e4d0" : "#f2d8a0"))
fs.writeFileSync(path.join(dir, "stub.json"), JSON.stringify({ args: a, home: process.env.HOME, codexHome: process.env.CODEX_HOME, skills, authed: fs.existsSync(path.join(process.env.CODEX_HOME, "auth.json")), loomHome: process.env.LOOM_HOME, rules: fs.existsSync(path.join(process.env.LOOM_HOME, "house-rules.md")) }))
console.log(JSON.stringify({ type: "thread.started" }))
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 120000, cached_input_tokens: 100000, output_tokens: 30000 } }))
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 80000, cached_input_tokens: 0, output_tokens: 10000 } }))
`,
)
writeFileSync(
  join(stubs, "claude"),
  `#!/usr/bin/env node
const fs = require("fs"), path = require("path")
const a = process.argv.slice(2)
if (a[0] === "--version") process.exit(0)
const loom = a.includes("--plugin-dir")
fs.writeFileSync("index.html", ${JSON.stringify(page("#d9def7"))}.replace("#d9def7", loom ? "#f7d9e4" : "#d9def7"))
fs.writeFileSync("stub.json", JSON.stringify({ args: a, home: process.env.HOME, config: process.env.CLAUDE_CONFIG_DIR, token: (process.env.CLAUDE_CODE_OAUTH_TOKEN || "").length, configEmpty: fs.readdirSync(process.env.CLAUDE_CONFIG_DIR).length === 0, rules: fs.existsSync(path.join(process.env.LOOM_HOME, "house-rules.md")) }))
console.log(JSON.stringify({ type: "result", total_cost_usd: 3.21, num_turns: 14, is_error: false, usage: { input_tokens: 5000, cache_creation_input_tokens: 1000, cache_read_input_tokens: 90000, output_tokens: 22000 } }))
`,
)
chmodSync(join(stubs, "codex"), 0o755)
chmodSync(join(stubs, "claude"), 0o755)
process.env.PATH = `${stubs}:${process.env.PATH}`

// A stand-in for the pinned impeccable checkout: the plugin and the Codex build.
const imp = join(work, "impeccable")
mkdirSync(join(imp, "plugin/.claude-plugin"), { recursive: true })
writeFileSync(join(imp, "plugin/.claude-plugin/plugin.json"), JSON.stringify({ name: "impeccable", version: "4.6.0" }))
mkdirSync(join(imp, ".agents/skills/impeccable"), { recursive: true })
writeFileSync(join(imp, ".agents/skills/impeccable/SKILL.md"), "---\nname: impeccable\nversion: 4.6.0\n---\n")

const { ARMS, secrets, promptFor } = await import("../lib/bench/arms.mjs")
const { runBench, pickBriefs, readUsage } = await import("../lib/bench/run.mjs")
const { captureBench } = await import("../lib/bench/capture.mjs")
const { exportVote } = await import("../lib/bench/export.mjs")
const { results, bradleyTerry } = await import("../lib/bench/results.mjs")

const out = join(work, "bench")
const briefs = pickBriefs("flier")
const keys = { openai: "fake-openai-SECRET", claude: "fake-claude-SECRET" }
const impeccable = { source: imp, commit: "test" }
const expect = []

// Dry run: commands only, credentials hidden, plugins only for the loom arm.
const dry = await runBench({ out, briefs, arms: ARMS, dryRun: true, keys, impeccable })
const cmd = Object.fromEntries(dry.map((d) => [d.arm, d.command]))
expect.push(["dry run lists every setup", dry.length === 4 && !existsSync(join(out, "flier"))])
expect.push(["dry run hides credentials", !Object.values(cmd).some((c) => c.includes("SECRET")) && cmd.claude.includes("CLAUDE_CODE_OAUTH_TOKEN=<hidden>")])
expect.push(["only claude+loom loads plugins", cmd["claude+loom"].includes("--plugin-dir") && !cmd.claude.includes("--plugin-dir")])
expect.push(["loom is asked for only in loom arms", /loom workflow/.test(promptFor(briefs[0], "codex+loom")) && !/loom/i.test(promptFor(briefs[0], "codex"))])

expect.push(["loom setups run the workflow unattended, review included; plain setups get no loom line", /loom workflow/.test(promptFor(briefs[0], "claude+loom")) && /finish review/.test(promptFor(briefs[0], "claude+loom")) && !/loom/.test(promptFor(briefs[0], "claude"))])

// Real (stand-in) runs.
const runs = await runBench({ out, briefs, arms: ARMS, keys, impeccable })
const stub = (arm) => JSON.parse(readFileSync(join(out, "flier", arm, "site/stub.json"), "utf8"))
const rec = (arm) => JSON.parse(readFileSync(join(out, "flier", arm, "run.json"), "utf8"))
expect.push(["every run finished", runs.every((r) => r.ok)])
expect.push(["runs never use the real home", ARMS.every((a) => stub(a).home !== realHome && stub(a).home.includes("loom-bench-home-"))])
expect.push(["throwaway homes (with credentials) are deleted", ARMS.every((a) => !existsSync(stub(a).home))])
expect.push(["codex is logged in inside its throwaway home", stub("codex").authed && stub("codex").codexHome.startsWith(stub("codex").home)])
expect.push(["bare codex has no skills", stub("codex").skills.length === 0])
expect.push(["codex+loom has loom and impeccable, nothing else", ["impeccable", "loom-adopt", "loom-capture", "loom-learn", "loom-workflow"].every((s) => stub("codex+loom").skills.includes(s)) && stub("codex+loom").skills.every((s) => s === "impeccable" || s.startsWith("loom-"))])
expect.push(["loom arms get the starter house rules", stub("codex+loom").rules && stub("claude+loom").rules && !stub("claude").rules])
expect.push(["claude starts from an empty config folder", stub("claude").configEmpty && stub("claude").config.startsWith(stub("claude").home)])
expect.push(["claude gets the subscription token", stub("claude").token === keys.claude.length])
expect.push(["claude+loom loads loom and impeccable plugins", stub("claude+loom").args.filter((x) => x === "--plugin-dir").length === 2 && stub("claude+loom").args.includes(join(imp, "plugin"))])
expect.push(["codex cost at API prices", rec("codex").usage.costUsd === 3.1 && rec("codex").usage.output === 40000])
expect.push(["claude usage recorded", rec("claude").usage.output === 22000 && rec("claude").usage.costUsd === 3.21])
expect.push(["no credential in the bench folder", !readdirSync(out, { recursive: true }).some((f) => { const p = join(out, f); try { return readFileSync(p, "utf8").includes("SECRET") } catch { return false } })])
expect.push(["finished runs are skipped on a rerun", (await runBench({ out, briefs, arms: ["codex"], keys, impeccable })).length === 1 && rec("codex").startedAt === runs[0].startedAt])

const capped = await runBench({ out, briefs, arms: ["codex"], keys, impeccable, force: true, maxUsd: 3 })
expect.push(["spend cap stops new Codex runs", capped[0].skipped === true && rec("codex").startedAt === runs[0].startedAt])

// Usage from codex events counts each finished turn once.
const u = readUsage("codex", '{"type":"turn.completed","usage":{"input_tokens":1000000,"cached_input_tokens":0,"output_tokens":1000000}}\n{"type":"item.completed"}', "gpt-6-astra")
expect.push(["codex usage priced per turn", u.costUsd === 60 && u.turns === 1])

// Credentials file must be private.
writeFileSync(join(work, "bench.env"), "OPENAI_API_KEY=sk-from-file\n")
chmodSync(join(work, "bench.env"), 0o644)
let refused = false
try { secrets({}, join(work, "bench.env")) } catch { refused = true }
chmodSync(join(work, "bench.env"), 0o600)
expect.push(["credentials file must be chmod 600", refused && secrets({}, join(work, "bench.env")).openai === "sk-from-file"])

writeFileSync(join(work, "wrapped.env"), "CLAUDE_CODE_OAUTH_TOKEN=fake-token-part-one\n part-two\n")
chmodSync(join(work, "wrapped.env"), 0o600)
let wrappedRefused = false
try { secrets({}, join(work, "wrapped.env")) } catch (e) { wrappedRefused = /two lines/.test(e.message) }
expect.push(["a key wrapped onto two lines is refused", wrappedRefused])

// Captures of what the stand-ins made.
const caps = await captureBench({ out, briefs, arms: ARMS })
expect.push(["every result captured and valid", caps.length === 4 && caps.every((c) => c.valid && c.images["desktop-first"] && existsSync(c.images["desktop-first"]))])
expect.push(["rendered metrics recorded", caps.every((c) => typeof c.metrics.colors === "number" && typeof c.metrics.typeSizes === "number")])

// Blind export.
const ex = exportVote({ out, briefs, arms: ARMS, seed: 42 })
const dataText = readFileSync(join(ex.voteDir, "data.json"), "utf8")
const data = JSON.parse(dataText)
const key = JSON.parse(readFileSync(join(out, "key.json"), "utf8"))
const voteFiles = readdirSync(ex.voteDir, { recursive: true }).join(" ")
expect.push(["vote page names no setup", !/codex|claude|loom|astra|opus/i.test(dataText + voteFiles)])
expect.push(["every pair once", data.pairs.length === 6 && new Set(data.pairs.map((p) => p.id)).size === 6])
expect.push(["key stays outside the published folder", !existsSync(join(ex.voteDir, "key.json")) && Object.keys(key.briefs.flier.letters).length === 4])
expect.push(["vote page shipped", existsSync(join(ex.voteDir, "index.html"))])

// Unblinding: votes that favour claude+loom, then codex, then claude, then codex+loom.
const letterOf = Object.fromEntries(Object.entries(key.briefs.flier.letters).map(([l, a]) => [a, l]))
const order = ["claude+loom", "codex", "claude", "codex+loom"]
const voters = [0, 1, 2, 3, 4].map((v) => {
  const choices = {}
  for (const p of data.pairs) {
    const [x, y] = p.id.split("-")[1].split("")
    const ax = key.briefs.flier.letters[x], ay = key.briefs.flier.letters[y]
    const better = order.indexOf(ax) < order.indexOf(ay) ? x : y
    choices[p.id] = { pick: v === 4 ? "tie" : better, why: better === letterOf["claude+loom"] ? "calmer hierarchy" : "" }
  }
  return { id: `u${v}`, data: { choices } }
})
const r = results({ out, briefs, arms: ARMS, votes: { docs: voters } })
expect.push(["ranking recovers the voted order", r.overall.map((x) => x.arm).join(",") === order.join(",")])
expect.push(["results page written with reasons", existsSync(join(out, "results.md")) && r.md.includes("calmer hierarchy") && r.md.includes("$3.10")])
const bt = bradleyTerry(["a", "b"], [])
expect.push(["no votes means equal strength", Math.abs(bt.a - bt.b) < 1e-9])

rmSync(work, { recursive: true, force: true })
let failed = 0
for (const [name, ok] of expect) {
  console.log(`${ok ? "✓" : "✗"} ${name}`)
  if (!ok) failed++
}
console.log(failed ? `\n${failed} bench check(s) failed` : `\nall ${expect.length} bench checks passed`)
process.exit(failed ? 1 : 0)
