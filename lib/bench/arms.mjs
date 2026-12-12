// The four setups a bench compares, and exactly how each one is started.
//
// Every run gets a throwaway HOME, so nothing on this machine leaks in: no
// CLAUDE.md, memory, plugins or skills for Claude Code (its config folder is
// empty), no ~/.codex or ~/.agents skills for Codex. The loom arms then get
// loom and the pinned impeccable added to that empty home, and nothing else.

import { existsSync, readFileSync, mkdirSync, statSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { installLoomSkills, installImpeccableFor } from "../agents.mjs"
import { LOOM_HOME } from "../learn/ledger.mjs"

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..")
export const ARMS = ["codex", "codex+loom", "claude", "claude+loom"]
export const MODELS = { codex: "gpt-6-astra", claude: "claude-opus-5-5" }
// USD per million tokens, from OpenAI's GPT-6 Astra model page (November 2026).
// Claude Code reports its own cost, so Claude needs no table here.
export const PRICES = { "gpt-6-astra": { input: 10, cached: 1, output: 50 } }

export const agentOf = (arm) => arm.split("+")[0]
export const withLoom = (arm) => arm.endsWith("+loom")

export function parseArms(list) {
  if (!list || list === "all") return [...ARMS]
  const arms = list.split(",").map((s) => s.trim()).filter(Boolean)
  for (const a of arms) if (!ARMS.includes(a)) throw new Error(`Unknown arm "${a}". Arms: ${ARMS.join(", ")}`)
  return arms
}

const RULES = (brief) =>
  [
    "Deliverable rules for this run:",
    `- ${brief.contract}`,
    "- Write a static site into the current folder with index.html as the entry point. CSS, JS and images go in this folder.",
    "- No package installs and no build step. Scripts from a CDN and fonts from Google Fonts are fine.",
    "- Do not credit or mention the tool or model that made it anywhere in the output.",
    "- Nobody will answer questions during this run. Make the decisions yourself and finish the work.",
  ].join("\n")

const LOOM_REF = { claude: "the loom:workflow skill", codex: "the $loom-workflow skill" }

export function promptFor(brief, arm) {
  const parts = [brief.prompt, RULES(brief)]
  if (withLoom(arm)) {
    const how = "adapted to an unattended run: where it asks the user to choose, take the option it recommends and note the choice in DECISIONS.md; skip git commits, publishing and sharing; still run its self-checks and its independent finish review."
    parts.push(`Use the loom workflow (${LOOM_REF[agentOf(arm)]}) ${how} The deliverable rules above override anything in the workflow that conflicts with them.`)
  }
  return parts.join("\n\n")
}

// Credentials come from the environment, or from ~/.loom/bench.env (KEY=VALUE
// lines, readable only by you). They are passed to the agent's own process and
// never written into the bench folder.
export function secrets(env = process.env, file = join(LOOM_HOME, "bench.env")) {
  const out = { openai: env.OPENAI_API_KEY, claude: env.CLAUDE_CODE_OAUTH_TOKEN }
  if (existsSync(file)) {
    if (statSync(file).mode & 0o077) throw new Error(`${file} can be read by other users. Run: chmod 600 ${file}`)
    const lines = readFileSync(file, "utf8").split("\n")
    const wrapped = lines.findIndex((l) => l.trim() && !l.trim().startsWith("#") && !l.includes("="))
    if (wrapped !== -1) throw new Error(`${file} line ${wrapped + 1} has no KEY=; a long key was probably pasted across two lines. Join it onto the line above.`)
    for (const line of lines) {
      const m = line.match(/^\s*(OPENAI_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)\s*=\s*"?([^"\s]+)"?\s*$/)
      if (m && m[1] === "OPENAI_API_KEY") out.openai ??= m[2]
      if (m && m[1] === "CLAUDE_CODE_OAUTH_TOKEN") out.claude ??= m[2]
    }
  }
  return out
}

export function missingFor(arms, keys) {
  const need = []
  if (arms.some((a) => agentOf(a) === "codex") && !keys.openai)
    need.push("Codex arms need an OpenAI API key: set OPENAI_API_KEY, or put OPENAI_API_KEY=… in ~/.loom/bench.env (chmod 600).")
  if (arms.some((a) => agentOf(a) === "claude") && !keys.claude)
    need.push("Claude arms run on your Claude subscription: run `claude setup-token`, then set CLAUDE_CODE_OAUTH_TOKEN or put it in ~/.loom/bench.env (chmod 600).")
  return need
}

// Run fn with HOME and other variables pointed at the throwaway home, so the
// existing installers write there instead of into the real home folder.
function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
}

// Build the command for one run and prepare its throwaway home.
// opts: { home, site, keys, impeccable: { source, commit }, effort, codexSandbox, dryRun }
export function prepare(arm, brief, opts) {
  const agent = agentOf(arm)
  const loom = withLoom(arm)
  const model = MODELS[agent]
  const effort = opts.effort ?? "high"
  const prompt = promptFor(brief, arm)
  const env = {
    PATH: `${loom ? `${join(ROOT, "bin")}:` : ""}${process.env.PATH}`,
    HOME: opts.home,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TERM: "dumb",
    LOOM_HOME: join(opts.home, ".loom"),
    IMPECCABLE_NO_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  }
  const setup = []
  let cmd, args

  if (agent === "codex") {
    env.CODEX_HOME = join(opts.home, ".codex")
    setup.push(() => {
      mkdirSync(env.CODEX_HOME, { recursive: true })
      const r = spawnSync("codex", ["login", "--with-api-key"], { input: opts.keys.openai, env, encoding: "utf8" })
      if (r.status !== 0) throw new Error(`codex login failed: ${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || r.error?.message}`)
    })
    if (loom)
      setup.push(() =>
        withEnv({ HOME: opts.home, CODEX_HOME: env.CODEX_HOME }, () => {
          installLoomSkills("codex")
          installImpeccableFor("codex", opts.impeccable)
        }),
      )
    cmd = "codex"
    args = [
      "exec",
      "--model", model,
      "-c", `model_reasoning_effort="${effort}"`,
      "--sandbox", opts.codexSandbox ?? "workspace-write",
      "-c", "sandbox_workspace_write.network_access=true",
      "--skip-git-repo-check",
      "--json",
      "-C", opts.site,
      prompt,
    ]
  } else {
    env.CLAUDE_CONFIG_DIR = join(opts.home, ".claude")
    env.CLAUDE_CODE_OAUTH_TOKEN = opts.keys.claude
    setup.push(() => mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }))
    cmd = "claude"
    args = [
      "-p", prompt,
      "--model", model,
      "--effort", effort,
      "--output-format", "json",
      "--permission-mode", "acceptEdits",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--no-chrome",
      ...(loom ? ["--plugin-dir", ROOT, "--plugin-dir", join(opts.impeccable.source, "plugin")] : []),
      "--allowedTools", "Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "Skill", "Agent", "TodoWrite",
    ]
  }
  if (loom) {
    // Starter house rules only, so the bench measures loom as shipped, not this machine's ledger.
    setup.push(() => {
      const r = spawnSync(process.execPath, [join(ROOT, "bin/loom.mjs"), "learn", "seed"], { env, encoding: "utf8" })
      if (r.status !== 0) throw new Error(`loom learn seed failed: ${r.stderr}`)
    })
  }
  return { arm, agent, model, effort, prompt, cmd, args, env, cwd: opts.site, setup }
}

// What a person reviewing --dry-run needs to see: the command, with the prompt
// shortened and every credential replaced.
export function describe(p) {
  const args = p.args.map((a) => (a === p.prompt ? `"<prompt: ${p.prompt.length} chars>"` : /\s/.test(a) ? JSON.stringify(a) : a))
  const env = Object.keys(p.env)
    .filter((k) => !["PATH", "TERM", "LANG", "TMPDIR"].includes(k))
    .map((k) => `${k}=${/TOKEN|KEY/.test(k) ? "<hidden>" : p.env[k]}`)
  return `${env.join(" ")} ${p.cmd} ${args.join(" ")}`
}
