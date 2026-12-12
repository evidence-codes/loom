// loom bench capture: screenshot every finished run the way a visitor sees it,
// and measure what the browser painted. Outputs are served by loom's own static
// server, so nothing the agents wrote is executed outside the browser.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { serveStatic } from "../adapters/static-server.mjs"
import { capture, captureDefaults, parseViewports } from "../capture.mjs"
import { renderedCensus } from "../adopt/rendered.mjs"

export function metricsOf(census, viewports) {
  if (!census || census.error) return { error: census?.error ?? "no census" }
  const first = viewports[0]
  return {
    colors: census.palette?.length ?? null,
    typeFamilies: census.families?.length ?? null,
    typeSizes: census.sizeScale?.length ?? null,
    textStyles: census.distinctTextStyles ?? null,
    lowContrast: (census.lowContrast ?? []).filter((c) => !c.uncertain).length,
    overflow: viewports.filter((v) => v.checks?.overflowX).map((v) => v.width),
    consoleErrors: viewports.reduce((n, v) => n + (v.log?.consoleErrors?.length ?? 0), 0),
    brokenImages: viewports.reduce((n, v) => n + (v.checks?.brokenImages?.length ?? 0), 0),
    fontsFailed: [...new Set(viewports.flatMap((v) => v.checks?.fontsFailed ?? []))],
    pageHeight: first?.pageHeight ?? null,
  }
}

// opts: { out, briefs, arms, log, renderer, force }
export async function captureBench(opts) {
  const log = opts.log ?? (() => {})
  const done = []
  for (const brief of opts.briefs) {
    for (const arm of opts.arms) {
      const dir = join(opts.out, brief.id, arm)
      const runFile = join(dir, "run.json")
      if (!existsSync(runFile)) continue
      const run = JSON.parse(readFileSync(runFile, "utf8"))
      const outFile = join(dir, "capture.json")
      if (existsSync(outFile) && !opts.force) {
        done.push(JSON.parse(readFileSync(outFile, "utf8")))
        continue
      }
      if (!run.hasIndex) {
        const rec = { brief: brief.id, arm, valid: false, warnings: ["the run produced no index.html"] }
        writeFileSync(outFile, JSON.stringify(rec, null, 2))
        done.push(rec)
        log(`${brief.id} / ${arm}: nothing to capture`)
        continue
      }
      const server = await serveStatic(join(dir, "site"), 0)
      const url = `http://127.0.0.1:${server.address().port}/`
      try {
        log(`${brief.id} / ${arm}: capturing`)
        const viewports = parseViewports(brief.capture.viewports)
        const m = await capture({
          ...captureDefaults(),
          ...(opts.renderer ? { renderer: opts.renderer } : {}),
          url,
          viewports,
          out: join(dir, "captures"),
          full: brief.capture.full,
          frames: brief.capture.frames ?? false,
          quiet: true,
        })
        const census = await renderedCensus(url, { width: viewports[0].width, height: viewports[0].height, renderer: opts.renderer }).catch((e) => ({ error: e.message }))
        const images = {}
        for (const v of m.viewports) {
          if (v.files.first) images[`${v.name}-first`] = v.files.first
          if (v.files.full?.length) images[`${v.name}-full`] = v.files.full[0]
        }
        const rec = {
          brief: brief.id,
          arm,
          valid: m.valid,
          warnings: m.viewports.flatMap((v) => v.warnings.map((w) => `${v.width}px: ${w}`)),
          images,
          metrics: metricsOf(census, m.viewports),
        }
        writeFileSync(outFile, JSON.stringify(rec, null, 2))
        done.push(rec)
        log(`${brief.id} / ${arm}: ${rec.valid ? "valid" : "INVALID"} capture`)
      } finally {
        server.close()
      }
    }
  }
  return done
}
