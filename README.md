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

## Files

- `js/sim/`: `city.js` (roads, radio, routing), `obd.js` (driving, engine, PIDs, faults, DTCs),
  `ai.js` (the predictive-maintenance model), `esim.js` (profiles, coverage learning, switching,
  telemetry), `fleet.js` (orchestration and statistics), `rng.js`
- `js/scene/fleetscene.js`: the 3D city table; `js/ui.js`: the panels; `js/main.js`: the app shell and DisplayXR plumbing
- `tools/simtest.html`: runs the simulation alone for N sim-hours and prints the statistics
- `tools/smoke.ps1`, `tools/serve.ps1`: the headless smoke test and a static server

Concept demo by Leia / DisplayXR. It isn't a product, and it doesn't describe any carrier's or
telematics vendor's actual service.
