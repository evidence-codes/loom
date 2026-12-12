// loom bench: command-line entry.

import { resolve, join } from "node:path"
import { existsSync, readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { ARMS, MODELS, parseArms } from "./arms.mjs"
import { BRIEFS, pickBriefs, runBench } from "./run.mjs"
import { captureBench } from "./capture.mjs"
import { exportVote } from "./export.mjs"
import { results } from "./results.mjs"

export const BENCH_HELP = `loom bench <step> [options]

A blind design bake-off. The same briefs are built by each setup, captured
the way a visitor sees them, and voted on by people who don't know which
setup made which design.

Steps, in order
  run        Build every brief with every setup (spends API credit and subscription usage)
  capture    Screenshot and measure every finished run
  export     Write the blind vote page to <out>/vote and the answer key to <out>/key.json
  results    Unblind the votes (--votes FILE) and write <out>/results.md
  briefs     List the briefs

Setups: ${ARMS.join(", ")}
  codex arms run Codex CLI with ${MODELS.codex} on an OpenAI API key;
  claude arms run Claude Code with ${MODELS.claude} on your Claude subscription.
  Every run starts from an empty home folder, so nothing on this machine leaks in.

Options
  --out DIR          Bench folder                        (default .design/bench)
  --brief LIST       Brief ids, comma separated, or all  (default all)
  --arm LIST         Setups, comma separated, or all     (default all)
  --dry-run          run: print each command and spend nothing
  --force            Redo runs or captures that already exist
  --timeout MIN      run: minutes before a run is stopped (default 60)
  --effort LEVEL     run: reasoning effort for both agents (default high)
  --codex-sandbox M  run: Codex sandbox mode             (default workspace-write)
  --max-usd N        run: start no new Codex run once this bench's Codex
                       spend reaches N dollars (a run in progress finishes)
  --seed N           export: fix the shuffle so the export can be reproduced
  --votes FILE       results: the votes exported from the vote page

Credentials (never written to the bench folder)
  OPENAI_API_KEY and CLAUDE_CODE_OAUTH_TOKEN (from \`claude setup-token\`), in the
  environment or in ~/.loom/bench.env as KEY=VALUE lines (chmod 600).
`

function parse(argv) {
  const o = { out: ".design/bench" }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === "--out") o.out = val()
    else if (a === "--brief") o.brief = val()
    else if (a === "--arm") o.arm = val()
    else if (a === "--dry-run") o.dryRun = true
    else if (a === "--force") o.force = true
    else if (a === "--timeout") o.timeout = +val()
    else if (a === "--effort") o.effort = val()
    else if (a === "--codex-sandbox") o.codexSandbox = val()
    else if (a === "--seed") o.seed = +val()
    else if (a === "--max-usd") o.maxUsd = +val()
    else if (a === "--votes") o.votes = val()
    else if (a === "--renderer") o.renderer = val()
    else if (a === "-h" || a === "--help") o.help = true
    else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`)
    else rest.push(a)
  }
  return { o, step: rest[0] }
}

const log = (m) => process.stderr.write(`  · ${m}\n`)

export async function runBenchCli(argv) {
  const { o, step } = parse(argv)
  if (o.help || !step) return console.log(BENCH_HELP)
  const out = resolve(o.out)
  const briefs = pickBriefs(o.brief)
  const arms = parseArms(o.arm)

  if (step === "briefs") {
    for (const b of BRIEFS) console.log(`${b.id.padEnd(9)} ${b.title} (${b.medium}): ${b.capture.viewports}`)
    return
  }
  if (step === "run") {
    for (const tool of new Set(arms.map((a) => a.split("+")[0]))) {
      if (!o.dryRun && spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0)
        throw new Error(tool === "codex" ? "Codex CLI isn't installed. Install it with Homebrew: brew install codex" : "Claude Code isn't installed (https://claude.com/claude-code).")
    }
    if (!o.dryRun) console.log(`Running ${briefs.length} brief(s) × ${arms.length} setup(s) = ${briefs.length * arms.length} runs, one at a time.`)
    const r = await runBench({ out, briefs, arms, dryRun: o.dryRun, force: o.force, timeoutMs: (o.timeout ?? 60) * 60000, effort: o.effort, codexSandbox: o.codexSandbox, maxUsd: o.maxUsd, log })
    if (o.dryRun) return console.log(`\nDry run: nothing was started. ${r.length} run(s) would go to ${out}.`)
    const skipped = r.filter((x) => x.skipped)
    const failed = r.filter((x) => !x.ok && !x.skipped)
    const spent = r.reduce((s, x) => s + (x.agent === "codex" ? (x.usage?.costUsd ?? 0) : 0), 0)
    console.log(`\n${r.length - failed.length - skipped.length}/${r.length} runs finished${skipped.length ? `, ${skipped.length} skipped by the spend cap` : ""}${spent ? `; Codex API spend about $${spent.toFixed(2)}` : ""}.`)
    for (const f of failed) console.log(`  ✗ ${f.brief} / ${f.arm}: ${f.error ?? (f.timedOut ? "timed out" : !f.hasIndex ? "no index.html" : `exit ${f.exitCode}`)} (see ${join(out, f.brief, f.arm, "stderr.log")})`)
    console.log(`Next: loom bench capture --out ${o.out}`)
    process.exitCode = failed.length ? 1 : 0
    return
  }
  if (step === "capture") {
    const r = await captureBench({ out, briefs, arms, force: o.force, renderer: o.renderer, log })
    const bad = r.filter((x) => !x.valid)
    console.log(`\n${r.length - bad.length}/${r.length} captures valid.`)
    for (const b of bad) console.log(`  ! ${b.brief} / ${b.arm}: ${b.warnings.find((w) => /capture:|no index/.test(w)) ?? b.warnings[0] ?? "invalid"}`)
    console.log(`Next: loom bench export --out ${o.out}`)
    return
  }
  if (step === "export") {
    const r = exportVote({ out, briefs, arms, seed: o.seed, log })
    console.log(`\n${r.pairs} matchups across ${r.briefs} briefs in ${r.voteDir}\nAnswer key: ${r.key} (keep it private until voting closes).`)
    return
  }
  if (step === "results") {
    if (!o.votes || !existsSync(o.votes)) throw new Error("results needs --votes FILE: the votes exported from the vote page")
    const r = results({ out, briefs, arms, votes: JSON.parse(readFileSync(o.votes, "utf8")) })
    console.log(r.md)
    console.log(`written ${r.file}`)
    return
  }
  throw new Error(`Unknown bench step "${step}". Steps: run, capture, export, results, briefs`)
}
