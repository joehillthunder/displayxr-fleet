# CLAUDE.md

This is a concept demo: OBD-II fleet telematics over multi-profile eSIM, in glasses-free 3D on
DisplayXR. A simulated 24-vehicle fleet does three things:
- AI predicts engine faults from PIDs before the DTC,
- an SGP.32-style eIM switches eSIM profiles using a coverage map the fleet learns itself,
- telemetry adapts to the AI's risk level.

It's a static site with no build step (served from `main` root by GitHub Pages, `.nojekyll`). It
was created 2026-12-07 at the user's request: "obd fleet management data visualization, make it
smart, targeting esim use case".

The render/XR plumbing in `js/main.js` is copied from `displayxr-datarobot` (itself from
`displayxr-flight-lines`, panel-verified). Read flight-lines' CLAUDE.md for the reasoning behind
each DisplayXR rule.

## Honesty rules

- **The fleet, city, carriers and faults are simulated; say so.**
  - **Editions.** On 2026-12-09 the user asked for an etisalat (telco) edition. It is now the
    default, and `?brand=generic` keeps carriers A/B/C. Edition naming lives only in `city.js`
    (`EDITION`, `CURRENCY`) and in `.eti` / `.gen` elements.
  - **Naming.** Name etisalat as text only, with no logo files. Use no other real carrier, eSIM
    vendor or telematics brand.
  - **What the page may claim.** Only what the README's sources say: AIO, AI Connect slicing,
    private 5G, M2M Control Centre, the Emirates Transport MoU, and GITEX 2026 stand facts. Don't
    present eSIM switching, CAMARA or RedCap as an etisalat offer; the sources don't mention them.
  - **Disclaimers.** Keep the footer and README ones, including "independent, not endorsed".
- **The AI and the fleet agent never read `v.fault`.** `ai.js` sees only `v.pid` and the operating point. Keep it that
  way: the "caught before the DTC" claim depends on it.
- **No hard-coded results.** Every number on the page comes from `Fleet.stats()` or live state. If
  you change the sim, rerun `tools/simtest.html` and quote what it prints.
  - Last run, 2026-12-07, 3 sim-hours, seeds 7 and 3: 74 of 74 faults flagged, diagnosis right on
    all of them, 0 false alarms, 0 missed.
  - Average warning before the DTC: 7.3 and 9.3 min.
  - Smart eSIM connected 98.1% against 77.9% and 81.1% for a single carrier; about 90% less data
    than always-on.
- Telco run, 2026-12-09, same seeds: fleet figures unchanged; uptime 98.1%.
  - Alert-data p95: 85 and 95 ms on the slice, against 284 and 266 ms best effort.
  - Over 1 s: 4 vs 40 and 14 vs 41.
  - Early in a session the gap is smaller, because few congestion surges have happened yet.
- **Testing gotchas.** cdp.py profiles cache modules, so use a fresh `--port`. Its `--step` runs before the shot with the same index, not after. Ring and mesh
  `visible` must be a real boolean: three.js treats `undefined` as visible.
- Payload sizes, per-MB rates and the latency model are assumptions; they're stated in the README. Keep them labelled
  "illustrative".

## DisplayXR rules (don't break these)

- Keep one inline-3D session and one canvas for the life of the page.
- No CSS `filter`, `opacity`, `backdrop-filter` or shadow on the canvas or its ancestors.
  Overlays use plain `rgba` tints and `data-inline3d-overlay`.
- Cover the canvas until `handle.firstWoven` (and until the warm-up ends), then hard-cut it.
- Validate views before clearing; replay the last good frame. Clamp the side-by-side buffer to GPU limits.
- **Units are metres** on a 0.12 m virtual display. z = 0 is the glass, +z toward the viewer.
  - The map sits at z = -0.036, tilted 0.88 rad.
  - The tallest risk column (`COL_MAX`) at the near edge stays under about 2 cm of pop-out.
  - Drag yaw is clamped to ±0.6 rad for that reason.
- Move content, never the eyes. Picking uses `pickCam` (midpoint between the eyes).
- Labels are sprites with `depthTest: false`, drawn last.
- Log `[fleet] firstWoven woven=… confirmed=…` and `[fleet] frames=…` every 5 s; displayxr-compat parses both.

## Models and design (2026-12-10)

- **Tripo models** live in `assets/models` and are listed in `assets/manifest.json`.
  - Pipeline: `python tools/run_jobs.py`, then `python tools/prep_assets.py`. Raw GLBs go to
    `assets/_raw`, which is git-ignored.
  - Prompts must stay brand-free: no logos, liveries or real landmarks.
  - `YAW` in prep_assets.py: van 0 and depot 0, the rest -90.
  - `models.js` wraps each model to z-up with its front along +x, and `place()` scales it by
    length, width or height.
- **Vehicles** keep their texture. Status is shown by emissive tint plus a puck; don't recolour
  the base map.
- **Buildings** come from `FleetScene.buildCity`: seeded, grouped by district, lower in the near
  (south) rows for the pop-out budget, and kept clear of masts, depots and the river.
- **Design tokens** come in three tiers; see the README. The etisalat edition is a light shell
  around a black stage.
  - Never add a background, radius or shadow to `.stage-wrap` or its ancestors. Only `body` has a
    background.
  - The "Unofficial concept" chip stays in the header.

## Testing

- **Serve:** `python -m http.server 8847 --bind 127.0.0.1`, or `tools/serve.ps1`. Port 8812 is
  taken by another session's listener.
- **Sim only:** open `tools/simtest.html?h=3&seed=7` and read `#out`.
- **Smoke test:** `pwsh -NoProfile -File tools/smoke.ps1 -Base http://127.0.0.1:8847/ -Out <dir> -Port 9473 -Extra "&nosway&mono"`.
  The first lens can time out on a cold CDN cache; rerun it.
- **Panel:** `powershell -NoProfile -ExecutionPolicy Bypass -File ..\displayxr-compat\scripts\run-demo.ps1 -Demo <url> -Seconds 45`.
  It goes fullscreen on the user's screen, so ask first.

Report only what a log or tool actually printed.

## Conventions

ES modules, 2-space indent, a block comment at the top of each file, no dependencies beyond the
pinned CDN imports. Commit to `main`; end commit messages with the session's Co-Authored-By line.
