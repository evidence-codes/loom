# Changelog

## Unreleased

- **feat(bench)**: `loom bench` is a blind design bake-off. Six briefs across web, mobile, desktop, deck, report and flier are built by Codex (GPT-6 Astra) and Claude Code (Opus 5.5), each with and without loom. Every run is isolated in an empty home. Results are captured with loom capture and measured as rendered. A blind pairwise vote page is exported with the answer key kept local, and `bench results` ranks the setups with Bradley–Terry and 90% intervals, next to rendered metrics, time and cost. Failed runs are retried, a Codex spend cap stops new runs, the Mac is kept awake during runs, and a key wrapped across two lines in `bench.env` is refused with a plain message.
- **capture**: `captureDefaults()` is exported so other commands start from the same capture settings as the CLI.

## 0.5.1

- **fix(learn)**: `add`, `retire` and `seed` recompile house rules, so new lessons are no longer left out until `loom learn rules` is run.
- **doctor** warns when house rules are out of date with the ledger. If you recorded lessons before 0.5.1, run `loom learn rules` once.

## 0.5.0

- **feat(agents)**: loom works in Cursor, Codex and Antigravity as well as Claude Code. `loom agents install` adds its skills as `loom-workflow`, `loom-adopt`, `loom-capture` and `loom-learn` to each agent's skills folder, or to a repo's with `--project`; `loom agents` shows what is installed where.
- **feat(setup)**: `loom setup` installs the pinned impeccable into every agent on the machine, using the build impeccable ships for each one (with its reviewer and documenter agents in Cursor and Codex). `--agents` picks which.
- **feat(installer)**: `install.sh` offers the other agents it finds, and gains `--no-agents` and `--no-impeccable`.
- **feat(plugin)**: the skills no longer assume Claude Code: reviewer names per agent, a disclosed fallback where impeccable ships no reviewer agent, and a note on sandboxed shells.
- **doctor** reports each agent's loom skills and impeccable.
- **fix(capture)**: reveals driven by GSAP or other scripted animation are waited out instead of captured half-faded, and a first screen that is 90% one colour is now flagged invalid.

## 0.4.1

- **fix(installer)**: `install.sh` was published empty in 0.4.0, so the one-line install did nothing. It is restored, and a new installer self-test runs the real script against a throwaway home.

## 0.4.0 — first public release

- **capture**: review-grade screenshots at true device widths, full pages stitched from viewport slices, a reduced-motion still record, waiting for animations to finish, GPU WebGL, and validity checks.
- **adopt**: an evidence report for an existing project. It covers stack, routes, tokens and drift, Tailwind v4 dead config, undefined colour utilities, unapplied fonts, a rendered census with contrast, and a supply-chain scan.
- **learn**: a lesson ledger, compiled house rules, and mechanical checks proven against real bugs.
- **preview / adapt**: run Next.js, Vite, Expo web and static projects safely and get a link; plain-language stack briefs.
- **report**: one readable page of the evidence, for people who don't use a terminal.
- **setup**: installs impeccable as its official Claude Code plugin, pinned to a reviewed commit.
- **Claude Code plugin**: skills `/loom:workflow`, `/loom:adopt`, `/loom:capture`, `/loom:learn`.
- **Installer**: a one-line install that checks prerequisites in plain English, plus a guided `loom` menu.
