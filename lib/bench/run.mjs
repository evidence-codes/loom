// loom bench run: build every brief with every arm, one isolated run at a time,
// and record what each run cost and produced. Spends real money and
// subscription usage, so --dry-run shows the exact commands first.

import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, createWriteStream } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { prepare, describe, secrets, missingFor, agentOf, withLoom, PRICES } from "./arms.mjs"

const here = dirname(fileURLToPath(import.meta.url))
export const BRIEFS = JSON.parse(readFileSync(join(here, "briefs.json"), "utf8"))

export function pickBriefs(list) {
  if (!list || list === "all") return BRIEFS
  const ids = list.split(",").map((s) => s.trim())
  for (const id of ids) if (!BRIEFS.some((b) => b.id === id)) throw new Error(`Unknown brief "${id}". Briefs: ${BRIEFS.map((b) => b.id).join(", ")}`)
  return BRIEFS.filter((b) => ids.includes(b.id))
}

// Token usage from an agent's output. Claude Code prints one JSON result;
// codex exec --json prints events, and each finished turn carries its usage.
export function readUsage(agent, stdout, model) {
  if (agent === "claude") {
    const lines = stdout.trim().split("\n")
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const r = JSON.parse(lines[i])
        if (r.type !== "result" && r.total_cost_usd === undefined) continue
        const u = r.usage ?? {}
        return {
          input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          cached: u.cache_read_input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          costUsd: r.total_cost_usd ?? null,
          costNote: "Claude Code's estimate at API prices; on a subscription this is usage, not a bill",
          turns: r.num_turns ?? null,
          error: r.is_error ? String(r.result ?? "error").slice(0, 300) : null,
        }
      } catch {}
    }
    return null
  }
  const total = { input: 0, cached: 0, output: 0, turns: 0, error: null }
  let seen = false
  for (const line of stdout.split("\n")) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    // Only finished turns, so no token is counted twice. input_tokens includes the cached ones.
    const u = e.type === "turn.completed" ? e.usage : null
    if (u && typeof u.input_tokens === "number") {
      seen = true
      total.turns++
      total.cached += u.cached_input_tokens ?? 0
      total.input += (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)
      total.output += u.output_tokens ?? 0
    }
    if (e.type === "error" || e.type === "turn.failed") total.error = String(e.message ?? e.error?.message ?? "error").slice(0, 300)
  }
  if (!seen) return total.error ? total : null
  const p = PRICES[model]
  total.costUsd = p ? +((total.input * p.input + total.cached * p.cached + total.output * p.output) / 1e6).toFixed(2) : null
  total.costNote = p ? `OpenAI API list price for ${model}` : "no price table for this model"
  return total
}

function countFiles(dir) {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).length
}

function exec(p, { timeoutMs, transcript, errors }) {
  return new Promise((resolve) => {
    const child = spawn(p.cmd, p.args, { cwd: p.cwd, env: p.env, stdio: ["ignore", "pipe", "pipe"] })
    const out = createWriteStream(transcript)
    const err = createWriteStream(errors)
    let stdout = ""
    child.stdout.on("data", (d) => {
      stdout += d
      out.write(d)
    })
    child.stderr.on("data", (d) => err.write(d))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), 5000).unref()
    }, timeoutMs)
    const done = (code, error) => {
      clearTimeout(timer)
      out.end()
      err.end()
      resolve({ code, timedOut, stdout, error })
    }
    child.on("error", (e) => done(null, e.message))
    child.on("close", (code) => done(code))
  })
}

// opts: { out, briefs, arms, dryRun, timeoutMs, effort, codexSandbox, keys, impeccable, log, force }
export async function runBench(opts) {
  const log = opts.log ?? (() => {})
  const keys = opts.keys ?? secrets()
  const need = opts.dryRun ? [] : missingFor(opts.arms, keys)
  if (need.length) throw new Error(need.join("\n"))
  const needImpeccable = opts.arms.some(withLoom)
  const impeccable = needImpeccable ? (opts.impeccable ?? (opts.dryRun ? { source: "<impeccable checkout>" } : await pinnedImpeccable(log))) : null

  mkdirSync(opts.out, { recursive: true })
  // Keep the Mac awake while runs are going (a closed lid without an external display still sleeps).
  if (!opts.dryRun && process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref()
  const results = []
  for (const brief of opts.briefs) {
    for (const arm of opts.arms) {
      const dir = join(opts.out, brief.id, arm)
      const site = join(dir, "site")
      // Finished runs are kept; failed ones are tried again.
      const prior = !opts.dryRun && existsSync(join(dir, "run.json")) ? JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) : null
      if (prior?.ok && !opts.force) {
        log(`${brief.id} / ${arm}: already done, skipping (--force reruns)`)
        results.push(prior)
        continue
      }
      // A Codex run reports its cost only when it ends, so the cap stops new runs, not one in progress.
      if (!opts.dryRun && agentOf(arm) === "codex" && opts.maxUsd != null && codexSpent(opts.out) >= opts.maxUsd) {
        log(`${brief.id} / ${arm}: skipped, Codex spend in this bench has reached the $${opts.maxUsd} cap`)
        results.push({ brief: brief.id, arm, skipped: true, reason: `Codex spend cap $${opts.maxUsd} reached` })
        continue
      }
      const home = opts.dryRun ? "<throwaway home>" : mkdtempSync(join(tmpdir(), "loom-bench-home-"))
      const p = prepare(arm, brief, { home, site, keys, impeccable, effort: opts.effort, codexSandbox: opts.codexSandbox })
      if (opts.dryRun) {
        log(`${brief.id} / ${arm}\n  ${describe(p)}`)
        results.push({ brief: brief.id, arm, dryRun: true, command: describe(p) })
        continue
      }
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(site, { recursive: true })
      writeFileSync(join(dir, "prompt.txt"), p.prompt)
      const record = { brief: brief.id, medium: brief.medium, arm, agent: agentOf(arm), model: p.model, effort: p.effort, command: describe(p), startedAt: new Date().toISOString() }
      const t0 = Date.now()
      try {
        for (const step of p.setup) step()
        log(`${brief.id} / ${arm}: running ${p.cmd} (${p.model})`)
        const r = await exec(p, { timeoutMs: opts.timeoutMs ?? 60 * 60 * 1000, transcript: join(dir, "transcript.jsonl"), errors: join(dir, "stderr.log") })
        record.exitCode = r.code
        record.timedOut = r.timedOut
        if (r.error) record.error = r.error
        record.usage = readUsage(p.agent, r.stdout, p.model)
      } catch (e) {
        record.error = e.message
      } finally {
        // The throwaway home holds a copy of the credential (Codex's auth.json); never keep it.
        rmSync(home, { recursive: true, force: true })
      }
      record.seconds = Math.round((Date.now() - t0) / 1000)
      record.files = countFiles(site)
      record.hasIndex = existsSync(join(site, "index.html"))
      record.ok = record.hasIndex && !record.timedOut && !record.error && record.exitCode === 0
      writeFileSync(join(dir, "run.json"), JSON.stringify(record, null, 2))
      const cost = record.usage?.costUsd != null ? `, ~$${record.usage.costUsd}` : ""
      log(`${brief.id} / ${arm}: ${record.ok ? "done" : "FAILED"} in ${Math.round(record.seconds / 60)} min${cost}${record.error ? ` (${record.error})` : ""}`)
      results.push(record)
    }
  }
  return results
}

// What the Codex runs recorded in this bench folder have cost so far.
export function codexSpent(out) {
  if (!existsSync(out)) return 0
  let total = 0
  for (const brief of readdirSync(out)) {
    const dir = join(out, brief)
    let arms = []
    try { arms = readdirSync(dir) } catch { continue }
    for (const arm of arms.filter((a) => agentOf(a) === "codex")) {
      const f = join(dir, arm, "run.json")
      if (existsSync(f)) total += JSON.parse(readFileSync(f, "utf8")).usage?.costUsd ?? 0
    }
  }
  return total
}

async function pinnedImpeccable(log) {
  const { fetchImpeccable, IMPECCABLE } = await import("../setup.mjs")
  return { source: fetchImpeccable({ log }), commit: IMPECCABLE.commit }
}
