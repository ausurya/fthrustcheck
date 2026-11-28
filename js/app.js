import { THRUSTER_SPECS, DEFAULT_THRUSTER_CONFIG, CRASHES } from './crashes-data.js';
import { simulateCrash } from './physics.js';
import { analyzeAllCrashes } from './batch-analyzer.js';
import { SceneManager } from './scene-manager.js';
import { TelemetryCharts } from './charts.js';
import { initAnalytics, trackEvent } from './analytics.js';

const CATEGORY_LABELS = {
  'head-on-obstacle': 'Head-On Obstacle',
  'runway-collision': 'Runway Collision',
  'mid-air-collision': 'Mid-Air Collision',
  'cfit-terrain': 'CFIT Terrain',
  'steep-dive': 'Steep Dive',
  'approach-stall': 'Approach Stall',
  'runway-overrun': 'Runway Overrun',
};

const OUTCOME_LABELS = {
  SAVED: 'SAVED',
  SURVIVABLE: 'SURVIVABLE',
  STRUCTURAL_FAIL: 'STRUCTURAL FAIL',
  UNSAVEABLE: 'UNSAVEABLE',
};

const state = {
  crashes: Array.isArray(CRASHES) ? CRASHES : [],
  selectedCrashId: null,
  activeTab: 'overview',
  filters: {
    search: '',
    category: 'all',
    year: 'all',
  },
  config: { ...DEFAULT_THRUSTER_CONFIG },
  simResult: null,
  batchSummary: null,
  playback: {
    playing: true,
    speed: 1,
    t: 0,
    lastRafMs: null,
  },
  cameraMode: 'chase',
  showGhost: true,
  showTrajectories: true,
  thrustersVisualEnabled: true,
  batchSort: {
    key: 'date',
    dir: 'desc',
  },
};

const dom = {};
let sceneManager = null;
let charts = null;
let configTrackTimer = null;

function cacheDom() {
  dom.globalSimText = document.getElementById('global-sim-text');
  dom.btnAnalyzeAll = document.getElementById('btn-analyze-all');
  dom.crashCountBadge = document.getElementById('crash-count-badge');
  dom.searchInput = document.getElementById('search-input');
  dom.categoryFilter = document.getElementById('category-filter');
  dom.yearFilter = document.getElementById('year-filter');
  dom.crashList = document.getElementById('crash-list');
  dom.dossierTabs = document.querySelectorAll('.tab-btn');
  dom.dossierContent = document.getElementById('dossier-content');

  dom.viewportCanvas = document.getElementById('viewport-canvas');
  dom.viewportError = document.getElementById('viewport-error');
  dom.hudCategoryBadge = document.getElementById('hud-category-badge');
  dom.hudFlightTitle = document.getElementById('hud-flight-title');
  dom.hudFlightSub = document.getElementById('hud-flight-sub');
  dom.cameraButtons = document.querySelectorAll('#camera-switcher .seg-btn');
  dom.toggleGhost = document.getElementById('toggle-ghost');
  dom.toggleTrajectories = document.getElementById('toggle-trajectories');
  dom.toggleThrustersVisual = document.getElementById('toggle-thrusters-visual');

  dom.verdictBanner = document.getElementById('verdict-banner');
  dom.verdictBadge = document.getElementById('verdict-badge');
  dom.verdictText = document.getElementById('verdict-text');

  dom.btnPlayPause = document.getElementById('btn-play-pause');
  dom.btnReset = document.getElementById('btn-reset');
  dom.speedButtons = document.querySelectorAll('.speed-btn');
  dom.timeScrubber = document.getElementById('time-scrubber');
  dom.markerIgnition = document.getElementById('marker-ignition');
  dom.markerTouchdown = document.getElementById('marker-touchdown');
  dom.markerImpact = document.getElementById('marker-impact');
  dom.legendIgnitionT = document.getElementById('legend-ignition-t');
  dom.legendTouchdownItem = document.getElementById('legend-touchdown-item');
  dom.legendTouchdownT = document.getElementById('legend-touchdown-t');
  dom.legendImpactT = document.getElementById('legend-impact-t');
  dom.timeCurrent = document.getElementById('time-current');
  dom.timeDuration = document.getElementById('time-duration');

  // Configurator controls
  dom.cfgEnabled = document.getElementById('cfg-enabled');
  dom.cfgEnabledLabel = document.getElementById('cfg-enabled-label');
  dom.btnResetConfig = document.getElementById('btn-reset-config');
  dom.cfgThrusterId = document.getElementById('cfg-thruster-id');
  dom.thrusterSpecReadout = document.getElementById('thruster-spec-readout');
  dom.cfgRetroCount = document.getElementById('cfg-retro-count');
  dom.valRetroCount = document.getElementById('val-retro-count');
  dom.cfgVentralCount = document.getElementById('cfg-ventral-count');
  dom.valVentralCount = document.getElementById('val-ventral-count');
  dom.cfgLateralCount = document.getElementById('cfg-lateral-count');
  dom.valLateralCount = document.getElementById('val-lateral-count');
  dom.cfgPropellant = document.getElementById('cfg-propellant');
  dom.valPropellant = document.getElementById('val-propellant');
  dom.cfgTriggerTime = document.getElementById('cfg-trigger-time');
  dom.valTriggerTime = document.getElementById('val-trigger-time');
  dom.cfgGuidance = document.getElementById('cfg-guidance');
  dom.cfgGLimiter = document.getElementById('cfg-g-limiter');
  dom.cfgMaxG = document.getElementById('cfg-max-g');
  dom.valMaxG = document.getElementById('val-max-g');

  // Telemetry tiles
  dom.telemTimeTag = document.getElementById('telem-time-tag');
  dom.telemSpeedKt = document.getElementById('telem-speed-kt');
  dom.telemSpeedMs = document.getElementById('telem-speed-ms');
  dom.telemAltitude = document.getElementById('telem-altitude');
  dom.telemVSpeed = document.getElementById('telem-vspeed');
  dom.telemDistance = document.getElementById('telem-distance');
  dom.telemCollided = document.getElementById('telem-collided');
  dom.telemGLoad = document.getElementById('telem-gload');
  dom.telemGSub = document.getElementById('telem-g-sub');
  dom.telemPropellant = document.getElementById('telem-propellant');
  dom.telemPropellantPct = document.getElementById('telem-propellant-pct');
  dom.telemThrust = document.getElementById('telem-thrust');
  dom.telemThrustSub = document.getElementById('telem-thrust-sub');

  // Outcome comparison
  dom.outcomeCardBadge = document.getElementById('outcome-card-badge');
  dom.cmpBaseSpeed = document.getElementById('cmp-base-speed');
  dom.cmpThrSpeed = document.getElementById('cmp-thr-speed');
  dom.cmpBaseG = document.getElementById('cmp-base-g');
  dom.cmpThrG = document.getElementById('cmp-thr-g');
  dom.cmpBaseClear = document.getElementById('cmp-base-clear');
  dom.cmpThrClear = document.getElementById('cmp-thr-clear');
  dom.cmpBaseDv = document.getElementById('cmp-base-dv');
  dom.cmpThrDv = document.getElementById('cmp-thr-dv');
  dom.cmpBaseTerminal = document.getElementById('cmp-base-terminal');
  dom.cmpThrTerminal = document.getElementById('cmp-thr-terminal');
  dom.outcomeExplanation = document.getElementById('outcome-explanation');

  // Charts
  dom.chartSpeed = document.getElementById('chart-speed');
  dom.chartGLoad = document.getElementById('chart-gload');
  dom.chartAltitude = document.getElementById('chart-altitude');

  // Modal
  dom.batchModal = document.getElementById('batch-modal');
  dom.btnCloseModal = document.getElementById('btn-close-modal');
  dom.batchConfigSubtitle = document.getElementById('batch-config-subtitle');
  dom.batchKpis = document.getElementById('batch-kpis');
  dom.batchTableHeaders = document.querySelectorAll('#batch-table th[data-sort]');
  dom.batchTableBody = document.getElementById('batch-table-body');
}

function populateYearFilter() {
  const years = [...new Set(state.crashes.map((c) => c.year))].sort((a, b) => b - a);
  years.forEach((yr) => {
    const opt = document.createElement('option');
    opt.value = String(yr);
    opt.textContent = String(yr);
    dom.yearFilter.appendChild(opt);
  });
}

function getSelectedCrash() {
  return state.crashes.find((c) => c.id === state.selectedCrashId) || state.crashes[0] || null;
}

function getFilteredCrashes() {
  const q = state.filters.search.trim().toLowerCase();
  const cat = state.filters.category;
  const yr = state.filters.year;

  return state.crashes.filter((c) => {
    if (cat !== 'all' && c.category !== cat) return false;
    if (yr !== 'all' && String(c.year) !== yr) return false;
    if (q) {
      const hay = `${c.flight} ${c.airline} ${c.location} ${c.aircraft.model} ${c.date}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function syncConfiguratorInputs() {
  const cfg = state.config;
  dom.cfgEnabled.checked = Boolean(cfg.enabled);
  dom.cfgEnabledLabel.textContent = cfg.enabled ? 'ARMED' : 'OFFLINE';
  dom.cfgEnabledLabel.style.color = cfg.enabled ? 'var(--status-saved)' : 'var(--text-muted)';

  dom.cfgThrusterId.value = cfg.thrusterId;
  dom.cfgRetroCount.value = cfg.retroCount;
  dom.valRetroCount.textContent = String(cfg.retroCount);
  dom.cfgVentralCount.value = cfg.ventralCount;
  dom.valVentralCount.textContent = String(cfg.ventralCount);
  dom.cfgLateralCount.value = cfg.lateralCount;
  dom.valLateralCount.textContent = String(cfg.lateralCount);
  dom.cfgPropellant.value = cfg.propellantMassKg;
  dom.valPropellant.textContent = `${cfg.propellantMassKg} kg`;
  dom.cfgTriggerTime.value = cfg.triggerTimeBeforeImpactS;
  dom.valTriggerTime.textContent = `${Number(cfg.triggerTimeBeforeImpactS).toFixed(1)} s`;
  dom.cfgGuidance.value = cfg.guidanceMode;
  dom.cfgGLimiter.checked = Boolean(cfg.gLimiterEnabled);
  dom.cfgMaxG.value = cfg.maxAllowedG;
  dom.cfgMaxG.disabled = !cfg.gLimiterEnabled;
  dom.valMaxG.textContent = `${Number(cfg.maxAllowedG).toFixed(1)} G`;

  renderThrusterSpecReadout();
}

function renderThrusterSpecReadout() {
  const spec = THRUSTER_SPECS[state.config.thrusterId];
  if (!spec) {
    dom.thrusterSpecReadout.innerHTML = '';
    return;
  }
  dom.thrusterSpecReadout.innerHTML = `
    <div class="spec-cell"><span>Thrust/Pod</span><span>${spec.thrustPerEngineKN} kN</span></div>
    <div class="spec-cell"><span>Isp</span><span>${spec.ispS} s</span></div>
    <div class="spec-cell"><span>Pod Mass</span><span>${spec.dryMassPerEngineKg} kg</span></div>
    <div class="spec-cell"><span>Ign Delay</span><span>${spec.ignitionDelayS} s</span></div>
  `;
}

function runBatchSummary() {
  if (!state.crashes.length) return;
  state.batchSummary = analyzeAllCrashes(state.crashes, state.config);
  const s = state.batchSummary;
  const favorable = (s.savedCount || 0) + (s.survivableCount || 0);
  const pct = s.total > 0 ? Math.round((favorable / s.total) * 100) : 0;
  dom.globalSimText.textContent = `${favorable}/${s.total} Saved or Survivable (${pct}%) · ${s.savedCount} Full Saves`;
}

function getBatchOutcomeMap() {
  const map = new Map();
  if (!state.batchSummary || !Array.isArray(state.batchSummary.results)) return map;
  for (const item of state.batchSummary.results) {
    const crashObj = item.crash || item;
    const id = crashObj.id || item.crashId;
    if (id && item.metrics) {
      map.set(id, item.metrics);
    }
  }
  return map;
}

function renderCrashList() {
  const filtered = getFilteredCrashes();
  dom.crashCountBadge.textContent = `${filtered.length} / ${state.crashes.length}`;
  const outcomeMap = getBatchOutcomeMap();

  if (filtered.length === 0) {
    dom.crashList.innerHTML = '<div class="kv-item"><div class="kv-val">No matching incidents found.</div></div>';
    return;
  }

  dom.crashList.innerHTML = '';
  for (const crash of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `crash-item${crash.id === state.selectedCrashId ? ' active' : ''}`;
    btn.dataset.id = crash.id;

    const metrics = outcomeMap.get(crash.id);
    const code = metrics?.thruster?.outcomeCode || 'UNSAVEABLE';
    const label = OUTCOME_LABELS[code] || code;
    const catLabel = CATEGORY_LABELS[crash.category] || crash.category;

    btn.innerHTML = `
      <div class="crash-item-top">
        <span class="crash-flight">${escapeHtml(crash.flight)}</span>
        <span class="crash-date">${escapeHtml(crash.date)}</span>
      </div>
      <div class="crash-item-mid">${escapeHtml(crash.aircraft.model)} · ${escapeHtml(crash.location)}</div>
      <div class="crash-item-bottom">
        <span class="cat-chip">${escapeHtml(catLabel)}</span>
        <span class="outcome-mini outcome-${escapeHtml(code)}">${escapeHtml(label)}</span>
      </div>
    `;

    btn.addEventListener('click', () => selectCrash(crash.id, { resetTime: true, autoPlay: true }));
    dom.crashList.appendChild(btn);
  }
}

function renderDossier(crash) {
  if (!crash) return;
  const tab = state.activeTab;

  if (tab === 'overview') {
    const r = crash.route || {};
    dom.dossierContent.innerHTML = `
      <p class="dossier-summary">${escapeHtml(crash.summary)}</p>
      <p class="dossier-cause"><strong>Probable Cause:</strong> ${escapeHtml(crash.probableCause)}</p>
      <div class="kv-grid">
        <div class="kv-item full-span">
          <div class="kv-key">Route &amp; Phase</div>
          <div class="kv-val">${escapeHtml(r.origin || '—')} → ${escapeHtml(r.destination || '—')} (${escapeHtml(r.flightPhase || '—')})</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">Souls / Fatalities</div>
          <div class="kv-val">${crash.soulsOnBoard} onboard · ${crash.fatalities} fatal · ${crash.survivors} surv</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">Heading / Airport Dist</div>
          <div class="kv-val">${r.headingDeg ?? '—'}° · ${r.distanceFromAirportKm ?? '—'} km</div>
        </div>
        <div class="kv-item full-span">
          <div class="kv-key">Incident Notes</div>
          <div class="kv-val">${escapeHtml(r.notes || '—')}</div>
        </div>
      </div>
    `;
  } else if (tab === 'aircraft') {
    const a = crash.aircraft || {};
    const mfg = (a.manufacturer || '').trim();
    const model = (a.model || '').trim();
    const fullAircraftName =
      mfg && model && !model.toLowerCase().startsWith(mfg.toLowerCase())
        ? `${mfg} ${model}`
        : (model || mfg);
    dom.dossierContent.innerHTML = `
      <div class="kv-grid">
        <div class="kv-item full-span">
          <div class="kv-key">Aircraft &amp; Manufacturer</div>
          <div class="kv-val">${escapeHtml(fullAircraftName)} (${escapeHtml(a.type || '')})</div>
        </div>
        <div class="kv-item"><div class="kv-key">Wingspan / Length</div><div class="kv-val">${a.wingspanM} m / ${a.lengthM} m</div></div>
        <div class="kv-item"><div class="kv-key">Height / Fuselage Ø</div><div class="kv-val">${a.heightM} m / ${a.fuselageDiameterM} m</div></div>
        <div class="kv-item"><div class="kv-key">Wing Area</div><div class="kv-val">${a.wingAreaM2} m²</div></div>
        <div class="kv-item"><div class="kv-key">Empty / MTOW</div><div class="kv-val">${fmtNum(a.emptyWeightKg)} / ${fmtNum(a.mtowKg)} kg</div></div>
        <div class="kv-item"><div class="kv-key">Impact Mass</div><div class="kv-val">${fmtNum(a.massAtImpactKg)} kg</div></div>
        <div class="kv-item"><div class="kv-key">Fuel Remaining</div><div class="kv-val">${fmtNum(a.fuelRemainingKg)} kg</div></div>
        <div class="kv-item"><div class="kv-key">Max Engine Thrust</div><div class="kv-val">${a.maxEngineThrustKN} kN</div></div>
        <div class="kv-item"><div class="kv-key">Cruise / Stall Speed</div><div class="kv-val">${a.cruiseSpeedKt} / ${a.stallSpeedKt} kt</div></div>
        <div class="kv-item full-span"><div class="kv-key">Airframe Structural Limit</div><div class="kv-val">${a.structuralLimitG} G</div></div>
      </div>
    `;
  } else if (tab === 'weather') {
    const w = crash.weather || {};
    dom.dossierContent.innerHTML = `
      <p class="dossier-summary">${escapeHtml(w.summary || '')}</p>
      <div class="kv-grid">
        <div class="kv-item"><div class="kv-key">Temperature</div><div class="kv-val">${w.temperatureC} °C</div></div>
        <div class="kv-item"><div class="kv-key">Wind / Crosswind</div><div class="kv-val">${w.windSpeedKt} kt @ ${w.windDirectionDeg}° (XW ${w.crosswindKt} kt)</div></div>
        <div class="kv-item"><div class="kv-key">Visibility / Ceiling</div><div class="kv-val">${fmtNum(w.visibilityM)} m / ${fmtNum(w.ceilingFt)} ft</div></div>
        <div class="kv-item"><div class="kv-key">Precipitation</div><div class="kv-val">${escapeHtml(w.precipitation || 'clear')}</div></div>
        <div class="kv-item"><div class="kv-key">Pressure / Density</div><div class="kv-val">${w.pressureHpa} hPa · ${w.airDensityKgM3} kg/m³</div></div>
        <div class="kv-item"><div class="kv-key">Surface / Time</div><div class="kv-val">${escapeHtml(w.surfaceCondition || '—')} · ${escapeHtml(w.timeOfDay || '—')}</div></div>
      </div>
    `;
  }
}

function runCurrentSimulation({ resetTime = false } = {}) {
  const crash = getSelectedCrash();
  if (!crash) return;

  state.simResult = simulateCrash(crash, state.config);
  const sim = state.simResult;

  // Update HUD flight title
  dom.hudCategoryBadge.textContent = CATEGORY_LABELS[crash.category] || crash.category;
  dom.hudFlightTitle.textContent = `${crash.flight} — ${crash.airline}`;
  dom.hudFlightSub.textContent = `${crash.date} · ${crash.location} · ${crash.aircraft.model}`;

  // Update verdict banner & outcome comparison
  renderOutcome(sim);

  // Timeline & scrubber markers
  const durationS = Math.max(0.1, sim.durationS || 1);
  dom.timeScrubber.min = '0';
  dom.timeScrubber.max = String(durationS);
  dom.timeDuration.textContent = `${durationS.toFixed(2)}s`;

  const ignT = sim.thrusterIgnitionTimeS;
  const impT = sim.baselineImpactTimeS;
  if (Number.isFinite(ignT) && state.config.enabled) {
    const pct = Math.max(0, Math.min(100, (ignT / durationS) * 100));
    dom.markerIgnition.style.left = `${pct}%`;
    dom.markerIgnition.classList.remove('hidden');
    dom.legendIgnitionT.textContent = `${ignT.toFixed(2)}s`;
  } else {
    dom.markerIgnition.classList.add('hidden');
    dom.legendIgnitionT.textContent = 'OFF';
  }

  if (Number.isFinite(impT)) {
    const pct = Math.max(0, Math.min(100, (impT / durationS) * 100));
    dom.markerImpact.style.left = `${pct}%`;
    dom.markerImpact.classList.remove('hidden');
    dom.legendImpactT.textContent = `${impT.toFixed(2)}s`;
  } else {
    dom.markerImpact.classList.add('hidden');
    dom.legendImpactT.textContent = '—';
  }

  const thrMetrics = sim.metrics?.thruster;
  const tdT = thrMetrics?.touchdownTimeS;
  if (thrMetrics?.touchdownOccurred && Number.isFinite(tdT)) {
    const pct = Math.max(0, Math.min(100, (tdT / durationS) * 100));
    dom.markerTouchdown.style.left = `${pct}%`;
    dom.markerTouchdown.classList.remove('hidden');
    dom.legendTouchdownItem.classList.remove('hidden');
    dom.legendTouchdownT.textContent = `${tdT.toFixed(2)}s`;
  } else {
    dom.markerTouchdown.classList.add('hidden');
    dom.legendTouchdownItem.classList.add('hidden');
    dom.legendTouchdownT.textContent = '—';
  }

  if (resetTime) {
    state.playback.t = 0;
  } else {
    state.playback.t = Math.min(state.playback.t, durationS);
  }

  // Update 3D Scene
  if (sceneManager) {
    try {
      sceneManager.loadScenario(crash, sim, state.config);
      sceneManager.setShowGhost(state.showGhost);
      sceneManager.setShowTrajectories(state.showTrajectories);
      sceneManager.setThrustersVisualEnabled(state.thrustersVisualEnabled && state.config.enabled);
      sceneManager.setPlaybackTime(state.playback.t);
    } catch (err) {
      showViewportError(`3D Scene update warning: ${err.message}`);
    }
  }

  // Update 2D Charts
  if (charts) {
    charts.setData(sim, crash.aircraft.structuralLimitG);
    charts.setTime(state.playback.t);
  }

  updateLiveTelemetryAt(state.playback.t);
}

function formatTerminalState(thr) {
  const reason = thr?.terminationReason;
  if (reason === 'LANDED_STOPPED' || (!thr?.impactOccurred && thr?.stoppedOnGround)) {
    if (thr?.touchdownOccurred && Number.isFinite(thr.touchdownTimeS)) {
      return `Landed & Stopped (TD ${thr.touchdownTimeS.toFixed(1)}s)`;
    }
    return 'Landed & Stopped';
  }
  if (reason === 'CRASHED_OBSTACLE') {
    return 'Crashed at Obstacle';
  }
  if (reason === 'CRASHED_GROUND') {
    const depleted = Number(thr?.propellantRemainingPct) <= 0.5 && state.config.enabled;
    return depleted ? 'Crashed After Burnout' : 'Crashed on Ground';
  }
  if (reason === 'TIMEOUT') {
    return thr?.touchdownOccurred ? 'Rollout @ 60s Cap' : 'Airborne @ 60s Cap';
  }
  if (thr?.impactOccurred) {
    return 'Crashed on Impact';
  }
  if (thr?.touchdownOccurred && Number.isFinite(thr.touchdownTimeS)) {
    return `Touchdown @ ${thr.touchdownTimeS.toFixed(1)}s`;
  }
  return 'Evaded Obstacle';
}

function renderOutcome(sim) {
  const base = sim.metrics.baseline;
  const thr = sim.metrics.thruster;
  const code = thr.outcomeCode || 'UNSAVEABLE';
  const label = thr.outcomeLabel || OUTCOME_LABELS[code] || code;

  dom.verdictBadge.className = `verdict-badge outcome-${code}`;
  dom.verdictBadge.textContent = OUTCOME_LABELS[code] || code;
  dom.verdictText.textContent = `${label} — ${thr.explanation || ''}`;

  dom.outcomeCardBadge.className = `outcome-badge outcome-${code}`;
  dom.outcomeCardBadge.textContent = OUTCOME_LABELS[code] || code;

  dom.cmpBaseSpeed.textContent = `${base.impactSpeedMs.toFixed(1)} m/s (${base.impactSpeedKt.toFixed(0)} kt)`;
  dom.cmpThrSpeed.textContent = `${thr.finalSpeedMs.toFixed(1)} m/s (${thr.finalSpeedKt.toFixed(0)} kt)`;

  dom.cmpBaseG.textContent = `${base.peakG.toFixed(2)} G`;
  dom.cmpThrG.textContent = `${thr.peakG.toFixed(2)} G`;

  dom.cmpBaseClear.textContent = base.impactOccurred ? `Impact @ ${base.impactTimeS.toFixed(2)}s` : 'Cleared';
  if (!thr.impactOccurred) {
    if (thr.touchdownOccurred && Number.isFinite(thr.touchdownSinkSpeedMs)) {
      const clearText = thr.stoppedShortM > 0
        ? `Stopped ${thr.stoppedShortM.toFixed(1)}m short`
        : `Cleared ${thr.minClearanceM.toFixed(1)}m · TD ${thr.touchdownSinkSpeedMs.toFixed(1)} m/s`;
      dom.cmpThrClear.textContent = clearText;
    } else {
      const clearText = thr.stoppedShortM > 0
        ? `Stopped ${thr.stoppedShortM.toFixed(1)}m short`
        : `Cleared by ${thr.minClearanceM.toFixed(1)}m`;
      dom.cmpThrClear.textContent = clearText;
    }
  } else {
    dom.cmpThrClear.textContent = `Impact @ ${thr.impactTimeS.toFixed(2)}s`;
  }

  dom.cmpBaseDv.textContent = '0.0 m/s · 0 kg';
  dom.cmpThrDv.textContent = `${thr.totalDeltaVMs.toFixed(1)} m/s · ${thr.propellantUsedKg.toFixed(0)} kg`;
  dom.cmpBaseTerminal.textContent = base.impactOccurred ? 'Crashed on Impact' : 'Cleared';
  dom.cmpThrTerminal.textContent = formatTerminalState(thr);
  dom.outcomeExplanation.textContent = thr.explanation || '';
}

function sampleFrameAt(frames, t) {
  if (!frames || frames.length === 0) return null;
  if (t <= frames[0].t) return frames[0];
  if (t >= frames[frames.length - 1].t) return frames[frames.length - 1];

  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const f0 = frames[lo];
  const f1 = frames[hi];
  const alpha = (t - f0.t) / Math.max(1e-6, f1.t - f0.t);
  const lerp = (a, b) => a + (b - a) * alpha;

  return {
    t,
    speedMs: lerp(f0.speedMs, f1.speedMs),
    vy: lerp(f0.vy, f1.vy),
    y: lerp(f0.y, f1.y),
    distanceToObstacleM: lerp(f0.distanceToObstacleM, f1.distanceToObstacleM),
    gTotal: lerp(f0.gTotal, f1.gTotal),
    gLong: lerp(f0.gLong, f1.gLong),
    gVert: lerp(f0.gVert, f1.gVert),
    propellantKg: lerp(f0.propellantKg, f1.propellantKg),
    retroThrustKN: lerp(f0.retroThrustKN, f1.retroThrustKN),
    ventralThrustKN: lerp(f0.ventralThrustKN, f1.ventralThrustKN),
    lateralThrustKN: lerp(f0.lateralThrustKN, f1.lateralThrustKN),
    collided: alpha < 0.5 ? f0.collided : f1.collided,
  };
}

function updateLiveTelemetryAt(t) {
  if (!state.simResult) return;
  const frames = state.simResult.thrusterFrames;
  const f = sampleFrameAt(frames, t);
  if (!f) return;

  const speedKt = f.speedMs * 1.94384;
  const totalProp = Math.max(1, state.config.propellantMassKg);
  const propPct = state.config.enabled ? (f.propellantKg / totalProp) * 100 : 0;
  const totalThrustKN = (f.retroThrustKN || 0) + (f.ventralThrustKN || 0) + (f.lateralThrustKN || 0);

  dom.timeCurrent.textContent = `${t.toFixed(2)}s`;
  dom.timeScrubber.value = String(t);
  dom.telemTimeTag.textContent = `T = ${t.toFixed(2)}s`;

  dom.telemSpeedKt.textContent = `${speedKt.toFixed(0)} kt`;
  dom.telemSpeedMs.textContent = `${f.speedMs.toFixed(1)} m/s`;
  dom.telemAltitude.textContent = `${Math.max(0, f.y).toFixed(1)} m`;
  dom.telemVSpeed.textContent = `VS ${f.vy >= 0 ? '+' : ''}${f.vy.toFixed(1)} m/s`;
  dom.telemDistance.textContent = `${f.distanceToObstacleM.toFixed(1)} m`;
  dom.telemCollided.textContent = f.collided ? 'IMPACT' : 'Clear';
  dom.telemCollided.style.color = f.collided ? 'var(--status-unsaveable)' : 'var(--status-saved)';

  dom.telemGLoad.textContent = `${f.gTotal.toFixed(2)} G`;
  dom.telemGSub.textContent = `Long ${f.gLong.toFixed(2)} / Vert ${f.gVert.toFixed(2)}`;

  const propDisplay = state.config.enabled ? f.propellantKg : 0;
  dom.telemPropellant.textContent = `${propDisplay.toFixed(0)} kg`;
  dom.telemPropellantPct.textContent = `${propPct.toFixed(0)}% remaining`;

  dom.telemThrust.textContent = `${totalThrustKN.toFixed(0)} kN`;
  if (totalThrustKN > 1) {
    dom.telemThrustSub.textContent = `R ${f.retroThrustKN.toFixed(0)} · V ${f.ventralThrustKN.toFixed(0)} · L ${f.lateralThrustKN.toFixed(0)}`;
  } else {
    dom.telemThrustSub.textContent = state.config.enabled ? 'Standby' : 'Thrusters Off';
  }
}

function setPlaybackTime(t) {
  if (!state.simResult) return;
  const dur = state.simResult.durationS || 1;
  state.playback.t = Math.max(0, Math.min(dur, t));
  if (sceneManager) {
    sceneManager.setPlaybackTime(state.playback.t);
  }
  if (charts) {
    charts.setTime(state.playback.t);
  }
  updateLiveTelemetryAt(state.playback.t);
}

function setPlaying(playing) {
  state.playback.playing = playing;
  state.playback.lastRafMs = null;
  dom.btnPlayPause.textContent = playing ? '⏸' : '▶';
}

function animationLoop(nowMs) {
  if (state.playback.playing && state.simResult) {
    if (state.playback.lastRafMs !== null) {
      const dtReal = Math.min(0.1, (nowMs - state.playback.lastRafMs) / 1000);
      const nextT = state.playback.t + dtReal * state.playback.speed;
      const dur = state.simResult.durationS || 1;
      if (nextT >= dur) {
        setPlaybackTime(dur);
        setPlaying(false);
      } else {
        setPlaybackTime(nextT);
      }
    }
    state.playback.lastRafMs = nowMs;
  } else {
    state.playback.lastRafMs = null;
  }
  requestAnimationFrame(animationLoop);
}

function selectCrash(crashId, { resetTime = true, autoPlay = true, track = true } = {}) {
  const found = state.crashes.find((c) => c.id === crashId);
  if (!found) return;
  state.selectedCrashId = found.id;
  renderCrashList();
  renderDossier(found);
  runCurrentSimulation({ resetTime });
  if (autoPlay) {
    setPlaying(true);
  }
  if (track) {
    trackEvent('crash_selected', {
      crashId: found.id,
      flight: found.flight,
      category: found.category,
      year: found.year,
    });
  }
}

function scheduleConfigTrack() {
  if (configTrackTimer) {
    clearTimeout(configTrackTimer);
  }
  configTrackTimer = setTimeout(() => {
    trackEvent('thruster_config_changed', {
      enabled: state.config.enabled,
      thrusterId: state.config.thrusterId,
      retroCount: state.config.retroCount,
      ventralCount: state.config.ventralCount,
      lateralCount: state.config.lateralCount,
      guidanceMode: state.config.guidanceMode,
      propellantMassKg: state.config.propellantMassKg,
      triggerTimeBeforeImpactS: state.config.triggerTimeBeforeImpactS,
    });
  }, 800);
}

function onConfigChanged() {
  syncConfiguratorInputs();
  runBatchSummary();
  renderCrashList();
  runCurrentSimulation({ resetTime: false });
  scheduleConfigTrack();
}

function openBatchModal() {
  if (!state.batchSummary) {
    runBatchSummary();
  }
  renderBatchModal();
  dom.batchModal.classList.remove('hidden');
  trackEvent('batch_analysis_opened', {
    total: state.batchSummary?.total || 0,
    savedCount: state.batchSummary?.savedCount || 0,
    survivableCount: state.batchSummary?.survivableCount || 0,
    thrusterId: state.config.thrusterId,
  });
}

function closeBatchModal() {
  dom.batchModal.classList.add('hidden');
}

function renderBatchModal() {
  const s = state.batchSummary;
  if (!s) return;

  const spec = THRUSTER_SPECS[state.config.thrusterId];
  const cfg = state.config;
  dom.batchConfigSubtitle.textContent = cfg.enabled
    ? `${spec?.name || cfg.thrusterId} · ${cfg.retroCount}R/${cfg.ventralCount}V/${cfg.lateralCount}L pods · ${cfg.propellantMassKg} kg prop · T-${cfg.triggerTimeBeforeImpactS}s (${cfg.guidanceMode})`
    : 'Thrusters DISABLED (Baseline comparison)';

  const favorable = (s.savedCount || 0) + (s.survivableCount || 0);
  const rate = s.total > 0 ? Math.round((favorable / s.total) * 100) : 0;

  dom.batchKpis.innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Total Incidents</div><div class="kpi-value">${s.total}</div></div>
    <div class="kpi-card"><div class="kpi-label">Saved</div><div class="kpi-value" style="color:var(--status-saved)">${s.savedCount}</div></div>
    <div class="kpi-card"><div class="kpi-label">Survivable</div><div class="kpi-value" style="color:var(--status-survivable)">${s.survivableCount}</div></div>
    <div class="kpi-card"><div class="kpi-label">Structural Fail</div><div class="kpi-value" style="color:var(--status-structural)">${s.structuralFailCount}</div></div>
    <div class="kpi-card"><div class="kpi-label">Unsaveable</div><div class="kpi-value" style="color:var(--status-unsaveable)">${s.unsaveableCount}</div></div>
    <div class="kpi-card"><div class="kpi-label">Survival Rate</div><div class="kpi-value" style="color:var(--accent-cyan)">${rate}%</div></div>
  `;

  const rows = (s.results || []).map((item) => {
    const crash = item.crash || state.crashes.find((c) => c.id === item.crashId) || item;
    const m = item.metrics || item;
    return {
      crash,
      base: m.baseline,
      thr: m.thruster,
    };
  });

  const { key, dir } = state.batchSort;
  const mul = dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    let va;
    let vb;
    switch (key) {
      case 'flight':
        va = a.crash.flight;
        vb = b.crash.flight;
        return va.localeCompare(vb) * mul;
      case 'date':
        va = a.crash.date;
        vb = b.crash.date;
        return va.localeCompare(vb) * mul;
      case 'category':
        va = a.crash.category;
        vb = b.crash.category;
        return va.localeCompare(vb) * mul;
      case 'aircraft':
        va = a.crash.aircraft.model;
        vb = b.crash.aircraft.model;
        return va.localeCompare(vb) * mul;
      case 'baseSpeed':
        return ((a.base.impactSpeedMs || 0) - (b.base.impactSpeedMs || 0)) * mul;
      case 'outcome':
        return (a.thr.outcomeCode || '').localeCompare(b.thr.outcomeCode || '') * mul;
      case 'finalSpeed':
        return ((a.thr.finalSpeedMs || 0) - (b.thr.finalSpeedMs || 0)) * mul;
      case 'peakG':
        return ((a.thr.peakG || 0) - (b.thr.peakG || 0)) * mul;
      case 'clearance':
        return ((a.thr.minClearanceM || 0) - (b.thr.minClearanceM || 0)) * mul;
      case 'propellant':
        return ((a.thr.propellantUsedKg || 0) - (b.thr.propellantUsedKg || 0)) * mul;
      default:
        return 0;
    }
  });

  dom.batchTableBody.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    const code = r.thr.outcomeCode || 'UNSAVEABLE';
    const clearanceStr = !r.thr.impactOccurred
      ? (r.thr.stoppedShortM > 0
          ? `${r.thr.stoppedShortM.toFixed(1)}m short`
          : (r.thr.touchdownOccurred && Number.isFinite(r.thr.touchdownTimeS)
              ? `${r.thr.minClearanceM.toFixed(1)}m · TD ${r.thr.touchdownTimeS.toFixed(1)}s`
              : `${r.thr.minClearanceM.toFixed(1)}m clr`))
      : (r.thr.terminationReason === 'CRASHED_GROUND' ? '0.0m (Ground)' : '0.0m (Hit)');

    tr.innerHTML = `
      <td><strong>${escapeHtml(r.crash.flight)}</strong></td>
      <td>${escapeHtml(r.crash.date)}</td>
      <td><span class="cat-chip">${escapeHtml(CATEGORY_LABELS[r.crash.category] || r.crash.category)}</span></td>
      <td>${escapeHtml(r.crash.aircraft.model)}</td>
      <td>${r.base.impactSpeedMs.toFixed(1)} m/s</td>
      <td><span class="outcome-badge outcome-${escapeHtml(code)}">${escapeHtml(OUTCOME_LABELS[code] || code)}</span></td>
      <td>${r.thr.finalSpeedMs.toFixed(1)} m/s</td>
      <td>${r.thr.peakG.toFixed(2)} G</td>
      <td>${clearanceStr}</td>
      <td>${r.thr.propellantUsedKg.toFixed(0)} kg</td>
    `;

    tr.addEventListener('click', () => {
      closeBatchModal();
      selectCrash(r.crash.id, { resetTime: true, autoPlay: true });
    });
    dom.batchTableBody.appendChild(tr);
  }
}

function showViewportError(msg) {
  dom.viewportError.textContent = msg;
  dom.viewportError.classList.remove('hidden');
}

function bindEvents() {
  // Search & filters
  dom.searchInput.addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    renderCrashList();
  });
  dom.categoryFilter.addEventListener('change', (e) => {
    state.filters.category = e.target.value;
    renderCrashList();
  });
  dom.yearFilter.addEventListener('change', (e) => {
    state.filters.year = e.target.value;
    renderCrashList();
  });

  // Dossier tabs
  dom.dossierTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      dom.dossierTabs.forEach((b) => {
        const active = b.dataset.tab === state.activeTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderDossier(getSelectedCrash());
    });
  });

  // Camera switcher
  dom.cameraButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cameraMode = btn.dataset.camera;
      dom.cameraButtons.forEach((b) => b.classList.toggle('active', b.dataset.camera === state.cameraMode));
      if (sceneManager) {
        sceneManager.setCameraMode(state.cameraMode);
      }
      trackEvent('camera_mode_changed', { cameraMode: state.cameraMode });
    });
  });

  // HUD visual toggles
  dom.toggleGhost.addEventListener('change', (e) => {
    state.showGhost = e.target.checked;
    if (sceneManager) sceneManager.setShowGhost(state.showGhost);
  });
  dom.toggleTrajectories.addEventListener('change', (e) => {
    state.showTrajectories = e.target.checked;
    if (sceneManager) sceneManager.setShowTrajectories(state.showTrajectories);
  });
  dom.toggleThrustersVisual.addEventListener('change', (e) => {
    state.thrustersVisualEnabled = e.target.checked;
    if (sceneManager) sceneManager.setThrustersVisualEnabled(state.thrustersVisualEnabled && state.config.enabled);
  });

  // Playback controls
  dom.btnPlayPause.addEventListener('click', () => {
    if (state.simResult && state.playback.t >= (state.simResult.durationS || 0) - 0.01 && !state.playback.playing) {
      setPlaybackTime(0);
    }
    setPlaying(!state.playback.playing);
  });
  dom.btnReset.addEventListener('click', () => {
    setPlaybackTime(0);
    setPlaying(true);
    trackEvent('playback_reset', { crashId: state.selectedCrashId || '' });
  });
  dom.speedButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.playback.speed = parseFloat(btn.dataset.speed) || 1;
      dom.speedButtons.forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  dom.timeScrubber.addEventListener('input', (e) => {
    setPlaying(false);
    setPlaybackTime(parseFloat(e.target.value) || 0);
  });

  // Thruster configurator controls
  dom.cfgEnabled.addEventListener('change', (e) => {
    state.config.enabled = e.target.checked;
    onConfigChanged();
  });
  dom.btnResetConfig.addEventListener('click', () => {
    state.config = { ...DEFAULT_THRUSTER_CONFIG };
    onConfigChanged();
  });
  dom.cfgThrusterId.addEventListener('change', (e) => {
    state.config.thrusterId = e.target.value;
    onConfigChanged();
  });
  dom.cfgRetroCount.addEventListener('input', (e) => {
    state.config.retroCount = parseInt(e.target.value, 10);
    onConfigChanged();
  });
  dom.cfgVentralCount.addEventListener('input', (e) => {
    state.config.ventralCount = parseInt(e.target.value, 10);
    onConfigChanged();
  });
  dom.cfgLateralCount.addEventListener('input', (e) => {
    state.config.lateralCount = parseInt(e.target.value, 10);
    onConfigChanged();
  });
  dom.cfgPropellant.addEventListener('input', (e) => {
    state.config.propellantMassKg = parseInt(e.target.value, 10);
    onConfigChanged();
  });
  dom.cfgTriggerTime.addEventListener('input', (e) => {
    state.config.triggerTimeBeforeImpactS = parseFloat(e.target.value);
    onConfigChanged();
  });
  dom.cfgGuidance.addEventListener('change', (e) => {
    state.config.guidanceMode = e.target.value;
    onConfigChanged();
  });
  dom.cfgGLimiter.addEventListener('change', (e) => {
    state.config.gLimiterEnabled = e.target.checked;
    onConfigChanged();
  });
  dom.cfgMaxG.addEventListener('input', (e) => {
    state.config.maxAllowedG = parseFloat(e.target.value);
    onConfigChanged();
  });

  // Batch modal
  dom.btnAnalyzeAll.addEventListener('click', openBatchModal);
  dom.btnCloseModal.addEventListener('click', closeBatchModal);
  dom.batchModal.addEventListener('click', (e) => {
    if (e.target === dom.batchModal) closeBatchModal();
  });
  dom.batchTableHeaders.forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.batchSort.key === key) {
        state.batchSort.dir = state.batchSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.batchSort.key = key;
        state.batchSort.dir = key === 'flight' || key === 'category' || key === 'aircraft' ? 'asc' : 'desc';
      }
      renderBatchModal();
    });
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'Escape' && !dom.batchModal.classList.contains('hidden')) {
      closeBatchModal();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      dom.btnPlayPause.click();
    } else if (e.key === 'r' || e.key === 'R') {
      dom.btnReset.click();
    }
  });

  window.addEventListener('resize', () => {
    if (sceneManager) sceneManager.resize();
    if (charts) charts.render();
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return Number(val).toLocaleString('en-US');
}

function init() {
  initAnalytics();
  cacheDom();
  populateYearFilter();
  syncConfiguratorInputs();

  try {
    sceneManager = new SceneManager(dom.viewportCanvas);
    sceneManager.setCameraMode(state.cameraMode);
  } catch (err) {
    showViewportError(`WebGL 3D Viewport unavailable: ${err.message}. Telemetry charts and physics metrics remain active.`);
  }

  charts = new TelemetryCharts({
    speedCanvas: dom.chartSpeed,
    gLoadCanvas: dom.chartGLoad,
    altitudeCanvas: dom.chartAltitude,
  });

  bindEvents();
  runBatchSummary();

  if (state.crashes.length > 0) {
    selectCrash(state.crashes[0].id, { resetTime: true, autoPlay: true, track: false });
  } else {
    renderCrashList();
  }

  setPlaying(true);
  requestAnimationFrame(animationLoop);
}

init();
