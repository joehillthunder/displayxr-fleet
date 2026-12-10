# Smart Fleet 3D: OBD-II telematics over eSIM (DisplayXR concept)

A concept demo for connected-vehicle and eSIM partners. A simulated 24-vehicle delivery fleet
drives a city table in glasses-free 3D. Every vehicle has an OBD-II dongle with a multi-profile
eSIM. The page shows three things running live in the browser:

1. **Predictive maintenance from OBD-II PIDs.** The AI learns what a healthy engine reads at each
   operating point (fleet-wide recursive least squares) and each vehicle's own normal. It watches
   four systems for drift: charging, cooling, ignition (misfire) and fuel trim (lean). It then:
   - flags the fault,
   - names the system,
   - forecasts when the ECU's limit will be hit,
   - routes the vehicle to the nearest depot **before the DTC sets**.

   The risk score is depth: worried-about vehicles rise toward you.
2. **Smart multi-profile eSIM.** Each modem scans three (fictional) carriers and reports. The
   fleet builds its **own coverage map** from those scans. An eIM in the style of GSMA SGP.32 then:
   - switches a vehicle's profile **before** it drives into a stretch the map says is dark on its
     current carrier,
   - falls back reactively where the map hasn't learned yet,
   - leaves the expensive roaming profile once a cheaper one is solid.

   Connected time is compared live with a single-carrier SIM on the same routes.
3. **Adaptive telemetry.** Healthy vehicles send a sparse heartbeat. The AI's watch and alert levels
   raise the rate for the implicated PIDs only, and a DTC sends a freeze frame. With no link, data
   waits in a store-and-forward buffer. Data volume is compared live with streaming every PID once
   a second.

4. **Telco services (etisalat edition).** The page opens in an etisalat edition by default. The
   home eSIM profile is named after the operator, and four network services, modelled on what
   etisalat describes publicly, are added:
   - **Priority network slice.** When the AI alerts on a vehicle, its traffic moves to a priority
     slice until it's repaired. A slice exists only on the home network, so the eIM also steers a
     flagged vehicle back to the home profile wherever that profile is solid.
   - **Cell congestion.** Sites carry background load, with occasional local surges (an event, a
     shift change). For every alert and freeze-frame packet, the page computes the latency it got
     and what best effort would have given at the same moment, and shows the p95 of both.
   - **Depot private 5G.** Each vehicle logs every PID once a second on board. At a depot it
     uploads the whole log over the depot's private 5G, so the AI gets full-resolution data to
     retrain on without using cellular data.
   - **Fleet agent.** After a dispatch, an agent books the depot bay, reserves the part the AI
     diagnosed (never the injected fault), hands the open jobs to the nearest healthy vehicle and
     updates ETAs. Its actions are scripted from live state; it isn't a language model.

   A panel under the stage summarises etisalat at GITEX GLOBAL 2026 (8–11 December, Expo City
   Dubai) and maps each item to the part of the demo that shows it. Add `?brand=generic` for the
   unbranded version.

5. **Realistic city (Tripo models).** Vans, box trucks, service cars, lattice cell masts, depots,
   glass towers, offices, apartments, villas, warehouses and palms are Tripo text-to-model meshes
   (`assets/models`, about 2 MB, Draco and WebP). Buildings are placed per district: towers downtown,
   warehouses in the industrial and harbour blocks, villas on the ridge. They are lower toward the
   viewer, so nothing tall stands in front of the data. A vehicle keeps its real paint; its status
   or carrier shows as a tint and a puck under it. `?nomodels` uses the original simple shapes.

## Design system (etisalat edition)

Tokens are in three tiers, in `index.html` and mirrored in `js/sim/city.js` (`MAPSTYLE`) and
`js/scene/fleetscene.js` (`LEVEL_COLOR`):

1. **Brand core:** etisalat red `#e10801`, black `#0b0b0f` and white. Red is kept for action: the
   primary button, the edition chip, the GITEX accent and AI alerts.
2. **Neutral surfaces:** a light page (`#f4f4f6`), white cards with soft shadows, and Inter as a web
   stand-in for the brand's grotesk, whose fonts aren't licensed for this page. The 3D stage stays
   black, as the woven display needs.
3. **Functional data:** the status colours (green, amber, red, blue), the carriers (etisalat red,
   partner violet, roaming yellow), the slice (cyan) and congestion (orange), on a graphite map.

The red and type are taken from public descriptions of the 2022 identity, not from an official
guideline. No logo files are used, and the header carries an "Unofficial concept" tag.

Live: https://joehillthunder.github.io/displayxr-fleet/ (once published)

## Controls

| | |
|---|---|
| `1` `2` `3` | Vehicle health · eSIM network · Data flow lenses |
| Click / tap a vehicle | Its card: live PIDs with sparklines, the AI's evidence per system, the forecast, eSIM profiles with RSRP |
| `I` | Inject a fault (on the selected vehicle, or a random one). The AI isn't told |
| `Space` | Pause · speed 1×, 5×, 20× (default), 60× |
| Drag · wheel / pinch | Turn the table · zoom |
| `F` · `S` | Full view · sway |

URL options:
- `?lens=health|network|data`
- `&speed=1|5|20|60`
- `&seed=N` (a different city day)
- `&select=N`
- `&ff=N` (fast-forward N sim-seconds)
- `&fill`, `&nosway`, `&paused`
- `&mono` (skip inline-3D)
- `&brand=generic` (fictional carriers A/B/C, no operator panel, prices in $, the original dark theme)
- `&nomodels` (skip the Tripo models)

## What is real and what is assumed

- **Simulated:** the fleet, the city, the three carriers and their radio coverage (log-distance path
  loss, smooth shadowing, a river valley and a ridge), and the faults. Faults are injected on a
  schedule or by the presenter, and they develop gradually.
- **Standard:** the PIDs are SAE J1979 mode-01 parameters: speed, RPM, load, throttle, coolant,
  control-module voltage, STFT/LTFT, MAF and fuel level. Crank roughness is RPM σ within each
  second, as a 10 Hz dongle can compute. The DTCs are standard generic codes: P0562, P0217, P0300
  and P0171.
- **Computed live, never hard-coded:**
  - detection, diagnosis and forecasts, which see only the PIDs and never the injected fault,
  - lead time before the DTC, faults prevented, missed and false alarms,
  - the learned coverage map, switch counts, connected time against a single carrier, and bytes.
- **Assumed:**
  - **Payload model:** GPS 56 B every 10 s, heartbeat 210 B every 60 s, watch record 104 B every
    5 s, alert record 128 B every 1 s, freeze frame 480 B, radio scan 28 B every 5 s, plus 40 B
    transport overhead per packet. The always-on baseline is 260 B + 40 B every second.
  - **Rates:** illustrative per-MB prices of $0.35 (A), $0.45 (B) and $1.40 (C, roaming). A month
    is 10 h × 22 days.
  - **Switching:** a profile switch takes 6 s, during which the vehicle is offline.
  - **Latency model (illustrative):** 32 ms base, plus 2.5 ms per dB below -98 dBm, plus a
    queueing term of 22 ms × u / (1 − u) for best effort or 6 ms for the priority slice, both with
    exponential jitter. u is the serving site's load.
  - **Cell load:** a slow swing around a per-site base, plus surges to 92–98% that last 5–11 min.
    Each site starts a surge with probability 1/2600 per second.
  - **Currency:** the etisalat edition shows the same illustrative rates in AED, at 3.6725 per USD.

## Sources for the etisalat edition

Read 2026-12-09. The page quotes only what these say.

- etisalat at GITEX GLOBAL 2026: South Hall, stand H1-D10/D05, 8–11 Dec, about 125 demos, AIO, private 5G, a port digital twin.
  [Gulf News, 7 Dec 2026](https://gulfnews.com/gn-focus/from-vision-to-reality-etisalat-showcases-its-next-chapter-connecting-intelligence-at-gitex-2026-1.500772964)
- AIO's ten stacks, AI Connect (dynamic slicing, workload-aware bandwidth, self-healing routing),
  and agentic AI. [Intelligent CIO, 18 Nov 2026](https://www.intelligentcio.com/me/2026/11/18/etisalat-builds-a-sovereign-ai-ecosystem-for-the-autonomous-future/)
- M2M Control Centre. [eand.ae](https://www.eand.ae/en/enterprise-and-government/solutions/m2m-iot-connectivity/m2m-control-center.html)
- Connected Cars. [eand.ae](https://www.eand.ae/en/enterprise-and-government/enterprise-solutions/m2m-iot-connectivity/connected-cars.html)
- Connected Logistics & Transportation. [eand.ae](https://www.eand.ae/en/enterprise-and-government/industry-solutions/logistics-transportation.html)
- Emirates Transport and e& enterprise MoU (telematics, predictive maintenance).
  [Zawya](https://www.zawya.com/en/press-release/companies-news/emirates-transport-partners-with-e-and-enterprise-to-advance-connected-vehicle-technologies-aeb3p2ry)
- Dubai RTA's 13 AI initiatives at GITEX 2026, including Intelligent Monitoring.
  [Gulf News, 6 Dec 2026](https://gulfnews.com/uae/dubai/gitex-global-2026-dubai-rta-unveils-13-ai-initiatives-to-transform-dubai-transport-1.500772933)

None of these sources mention eSIM profile switching, CAMARA / Open Gateway network APIs or
RedCap, so the page doesn't say etisalat offers them.

## Files

- `js/sim/`: `city.js` (roads, radio, routing), `obd.js` (driving, engine, PIDs, faults, DTCs),
  `ai.js` (the predictive-maintenance model), `esim.js` (profiles, coverage learning, switching,
  telemetry), `telco.js` (cell load, priority slice, latency, depot private 5G), `fleet.js`
  (orchestration, the fleet agent and statistics), `rng.js`
- `js/scene/fleetscene.js`: the 3D city table; `js/ui.js`: the panels; `js/main.js`: the app shell and DisplayXR plumbing
- `js/scene/models.js`: loads `assets/manifest.json` and wraps each GLB into the table's frame
- `tools/jobs.json`, `tools/run_jobs.py`, `tools/tripo.py`: Tripo generation (the key comes from
  the `BLENDERMCP_TRIPO_API_KEY` env var); `tools/prep_assets.py` with `tools/blender/prep_prop.py`:
  Blender prep; `tools/blender/contact_sheet.py`: facing check. The first set (11 models, 2026-12-10)
  cost 250 credits.
- `tools/simtest.html`: runs the simulation alone for N sim-hours and prints the statistics
- `tools/smoke.ps1`, `tools/serve.ps1`: the headless smoke test and a static server

Concept demo by Leia / DisplayXR. It isn't a product, and it doesn't describe any carrier's or
telematics vendor's actual service. The etisalat edition is independent and isn't made or endorsed
by etisalat or e&; etisalat is a trademark of its owner.
