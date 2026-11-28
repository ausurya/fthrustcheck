# FThrustCheck — SpaceX Emergency Retro-Thruster Aviation Crash Simulator

Interactive zero-build 3D physics & propulsion simulator evaluating whether SpaceX-class retro, ventral, and lateral thrusters (`SuperDraco`, `Merlin 1D`, `Raptor 3`, `Draco`) could mitigate 20 real-world aviation incidents from **2016–2026** all the way through obstacle evasion, controlled descent flare, touchdown, and full stop (or post-burnout crash).

## Architecture

- **Zero-build ES Modules** using Three.js (`three@0.170.0` via CDN importmap in `index.html`)
- **6-DOF Fixed-Step Physics (`js/physics.js`)**: `dt = 0.01s` integration up to 60s terminal landing/stop or crash, modeling density-scaled aerodynamics, stall curve, ground effect, runway friction, Tsiolkovsky propellant depletion, ignition delay, G-limiter throttling, and propulsive landing flare
- **3D Scene & Effects (`js/scene-manager.js`, `js/aircraft3d.js`, `js/environment3d.js`, `js/effects3d.js`)**: procedural airliners with airline liveries, SpaceX thruster pods, Mach-diamond rocket plumes, weather particles, ghost baseline comparison, and dual trajectory paths
- **Mission-Control UI & Charts (`index.html`, `css/styles.css`, `js/app.js`, `js/charts.js`)**: crash dossier, live telemetry, 2D speed/G-load/altitude charts, and 10-year batch analyzer modal

---

## Run Locally (Windows)

Double-click **`start.bat`**, or run in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\serve.ps1 -Port 8765
```

Then open [http://localhost:8765/](http://localhost:8765/).

---

## Deploy for Free on Vercel

This is a pure static site (no build step required) configured via `vercel.json` and `.vercelignore`.

### Option A: GitHub Import (Recommended)
1. Push this repository to GitHub (`.gitignore` keeps temporary files clean).
2. Go to [vercel.com/new](https://vercel.com/new) and import the repository.
3. Leave **Framework Preset** as **Other** and **Build Command** empty (Output Directory `.`).
4. Click **Deploy**.

### Option B: Vercel CLI
```bash
npx vercel --prod
```

---

## Free Web Analytics Setup

`js/analytics.js` provides zero-cost, privacy-friendly event tracking for crash selection, thruster tuning, camera switches, batch analysis, and playback resets:

1. **Vercel Web Analytics (Enabled by default in production)**:
   - Open your Vercel project → **Analytics** tab → click **Enable**.
   - `js/analytics.js` automatically injects `/_vercel/insights/script.js` on deployed origins and skips injection on `localhost` / `127.0.0.1` / `file:` so local runs never emit 404 errors.
   - `vercel.json` avoids rewriting `/_vercel/*`, keeping the script endpoint intact.
2. **Optional Google Analytics 4 (GA4) or Microsoft Clarity**:
   - Set `ga4MeasurementId` (e.g. `'G-XXXXXXXXXX'`) or `clarityProjectId` inside `ANALYTICS_CONFIG` in `js/analytics.js`.
