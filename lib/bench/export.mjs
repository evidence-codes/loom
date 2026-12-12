// loom bench export: turn the captures into a blind vote. Each brief's entries
// get shuffled letters, images are renamed by letter and shrunk, and every pair
// of entries becomes one vote with random sides. The letter-to-arm key stays in
// key.json next to the bench, outside the folder that gets published.

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, openSync, readSync, closeSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const here = dirname(fileURLToPath(import.meta.url))
const LETTERS = "ABCDEFGH"

export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle(list, rand) {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// Every unordered pair once, each with a random left/right.
export function pairsFor(briefId, letters, rand) {
  const out = []
  for (let i = 0; i < letters.length; i++)
    for (let j = i + 1; j < letters.length; j++) {
      const [left, right] = rand() < 0.5 ? [letters[i], letters[j]] : [letters[j], letters[i]]
      out.push({ id: `${briefId}-${[letters[i], letters[j]].join("")}`, brief: briefId, left, right })
    }
  return out
}

function pngWidth(file) {
  const fd = openSync(file, "r")
  const buf = Buffer.alloc(24)
  readSync(fd, buf, 0, 24, 0)
  closeSync(fd)
  return buf.readUInt32BE(16)
}

const hasSips = () => process.platform === "darwin" && spawnSync("sips", ["--help"], { stdio: "ignore" }).status === 0

// Shrink to a width people can compare side by side, as JPEG where macOS can.
function shrink(src, destBase, maxWidth, sips) {
  if (!sips) {
    copyFileSync(src, `${destBase}.png`)
    return `${destBase}.png`
  }
  const args = ["-s", "format", "jpeg", "-s", "formatOptions", "82"]
  if (pngWidth(src) > maxWidth) args.push("--resampleWidth", String(maxWidth))
  const r = spawnSync("sips", [...args, src, "--out", `${destBase}.jpg`], { encoding: "utf8" })
  if (r.status !== 0) throw new Error(`sips couldn't convert ${src}: ${r.stderr}`)
  return `${destBase}.jpg`
}

// opts: { out, briefs, arms, seed, log }
export function exportVote(opts) {
  const log = opts.log ?? (() => {})
  const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31)
  const rand = rng(seed)
  const voteDir = join(opts.out, "vote")
  rmSync(voteDir, { recursive: true, force: true })
  mkdirSync(join(voteDir, "img"), { recursive: true })
  const sips = hasSips()
  const data = { title: "Design bake-off", created: new Date().toISOString().slice(0, 10), briefs: [], pairs: [] }
  const key = { seed, briefs: {} }

  for (const brief of opts.briefs) {
    const usable = []
    const excluded = []
    for (const arm of opts.arms) {
      const f = join(opts.out, brief.id, arm, "capture.json")
      if (!existsSync(f)) continue
      const c = JSON.parse(readFileSync(f, "utf8"))
      const missing = brief.vote.filter((k) => !c.images?.[k])
      if (!c.valid || missing.length) excluded.push({ arm, reason: !c.valid ? c.warnings.find((w) => /capture:|no index/.test(w)) ?? "invalid capture" : `missing ${missing.join(", ")}` })
      else usable.push({ arm, capture: c })
    }
    if (usable.length < 2) {
      log(`${brief.id}: only ${usable.length} usable entr${usable.length === 1 ? "y" : "ies"}, left out of the vote`)
      key.briefs[brief.id] = { letters: {}, excluded }
      continue
    }
    const letters = {}
    const entries = {}
    shuffle(usable, rand).forEach((u, i) => {
      const L = LETTERS[i]
      letters[L] = u.arm
      entries[L] = brief.vote.map((k, n) => {
        const max = k.startsWith("mobile") ? 600 : 1200
        const file = shrink(u.capture.images[k], join(voteDir, "img", `${brief.id}-${L}-${n + 1}`), max, sips)
        return `img/${file.split("/").pop()}`
      })
    })
    key.briefs[brief.id] = { letters, excluded }
    data.briefs.push({ id: brief.id, title: brief.title, medium: brief.medium, prompt: brief.prompt, entries })
    data.pairs.push(...pairsFor(brief.id, Object.keys(letters), rand))
    log(`${brief.id}: ${Object.keys(letters).length} entries${excluded.length ? `, ${excluded.length} left out (${excluded.map((e) => e.reason).join("; ")})` : ""}`)
  }
  data.pairs = shuffle(data.pairs, rand)
  writeFileSync(join(voteDir, "data.json"), JSON.stringify(data, null, 2))
  copyFileSync(join(here, "vote/index.html"), join(voteDir, "index.html"))
  writeFileSync(join(opts.out, "key.json"), JSON.stringify(key, null, 2))
  return { voteDir, pairs: data.pairs.length, briefs: data.briefs.length, key: join(opts.out, "key.json") }
}
