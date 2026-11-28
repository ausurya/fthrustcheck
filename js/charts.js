/**
 * 2D HTML5 Canvas Telemetry Charts for FThrustCheck
 * Compares Baseline (dashed red) vs SpaceX Thrusters (solid cyan)
 * with playback time cursor and structural G-limit reference line.
 */

export class TelemetryCharts {
  /**
   * @param {{ speedCanvas: HTMLCanvasElement, gLoadCanvas: HTMLCanvasElement, altitudeCanvas: HTMLCanvasElement }} canvases
   */
  constructor({ speedCanvas, gLoadCanvas, altitudeCanvas }) {
    this.speedCanvas = speedCanvas;
    this.gLoadCanvas = gLoadCanvas;
    this.altitudeCanvas = altitudeCanvas;
    this.simResult = null;
    this.structuralLimitG = 4.5;
    this.currentTime = 0;

    this._resizeObserver = new ResizeObserver(() => this.render());
    [this.speedCanvas, this.gLoadCanvas, this.altitudeCanvas].forEach((canvas) => {
      if (canvas && canvas.parentElement) {
        this._resizeObserver.observe(canvas.parentElement);
      }
    });
  }

  /**
   * Update simulation data and redraw all charts.
   * @param {object} simResult
   * @param {number} structuralLimitG
   */
  setData(simResult, structuralLimitG = 4.5) {
    this.simResult = simResult;
    this.structuralLimitG = Number.isFinite(structuralLimitG) ? structuralLimitG : 4.5;
    this.render();
  }

  /**
   * Update current playback cursor time and redraw.
   * @param {number} t
   */
  setTime(t) {
    this.currentTime = Number.isFinite(t) ? t : 0;
    this.render();
  }

  render() {
    if (!this.simResult) return;

    this._drawMetricChart(this.speedCanvas, {
      accessor: (f) => f.speedMs,
      unit: 'm/s',
      minFloor: 0,
      limitLine: null,
    });

    this._drawMetricChart(this.gLoadCanvas, {
      accessor: (f) => f.gTotal,
      unit: 'G',
      minFloor: 0,
      limitLine: {
        value: this.structuralLimitG,
        label: `Limit ${this.structuralLimitG.toFixed(1)}G`,
        color: '#f59e0b',
      },
    });

    this._drawMetricChart(this.altitudeCanvas, {
      accessor: (f) => f.y,
      unit: 'm',
      minFloor: 0,
      limitLine: null,
    });
  }

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ accessor: (f: object) => number, unit: string, minFloor: number, limitLine: { value: number, label: string, color: string } | null }} opts
   */
  _drawMetricChart(canvas, opts) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(200, Math.floor(rect.width || canvas.clientWidth || 300));
    const cssHeight = Math.max(70, Math.floor(rect.height || canvas.clientHeight || 82));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== Math.floor(cssWidth * dpr) || canvas.height !== Math.floor(cssHeight * dpr)) {
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const pad = { top: 8, right: 8, bottom: 14, left: 38 };
    const plotW = Math.max(10, cssWidth - pad.left - pad.right);
    const plotH = Math.max(10, cssHeight - pad.top - pad.bottom);

    const baseFrames = this.simResult.baselineFrames || [];
    const thrFrames = this.simResult.thrusterFrames || [];
    const durationS = Math.max(
      0.1,
      this.simResult.durationS ||
        (thrFrames.length ? thrFrames[thrFrames.length - 1].t : 1)
    );

    // Determine Y bounds across both series and optional limit line
    let minVal = opts.minFloor;
    let maxVal = opts.limitLine ? opts.limitLine.value * 1.15 : 1;

    for (const f of baseFrames) {
      const v = opts.accessor(f);
      if (Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    for (const f of thrFrames) {
      const v = opts.accessor(f);
      if (Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }

    if (maxVal - minVal < 1e-3) {
      maxVal = minVal + 1;
    } else {
      maxVal += (maxVal - minVal) * 0.08;
    }

    const mapX = (t) => pad.left + (Math.max(0, Math.min(durationS, t)) / durationS) * plotW;
    const mapY = (v) => pad.top + plotH - ((v - minVal) / (maxVal - minVal)) * plotH;

    // Subtle horizontal grid lines (3 lines)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.font = '9.5px Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= 2; i++) {
      const frac = i / 2;
      const val = minVal + (maxVal - minVal) * (1 - frac);
      const y = pad.top + frac * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();

      const formatted = Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1);
      ctx.fillText(formatted, pad.left - 4, y);
    }

    // Ignition vertical reference
    const ignT = this.simResult.thrusterIgnitionTimeS;
    if (Number.isFinite(ignT) && ignT >= 0 && ignT <= durationS) {
      const ix = mapX(ignT);
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(ix, pad.top);
      ctx.lineTo(ix, pad.top + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Touchdown vertical reference (if landed safely)
    const thrMetrics = this.simResult.metrics?.thruster;
    const tdT = thrMetrics?.touchdownTimeS;
    if (thrMetrics?.touchdownOccurred && Number.isFinite(tdT) && tdT >= 0 && tdT <= durationS) {
      const tx = mapX(tdT);
      ctx.save();
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(tx, pad.top);
      ctx.lineTo(tx, pad.top + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Structural limit line (if provided)
    if (opts.limitLine) {
      const ly = mapY(opts.limitLine.value);
      ctx.save();
      ctx.strokeStyle = opts.limitLine.color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.left, ly);
      ctx.lineTo(pad.left + plotW, ly);
      ctx.stroke();

      ctx.fillStyle = opts.limitLine.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.font = '9px Consolas, monospace';
      ctx.fillText(opts.limitLine.label, pad.left + 4, Math.max(pad.top + 9, ly - 2));
      ctx.restore();
    }

    // Baseline series (dashed red)
    if (baseFrames.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      baseFrames.forEach((f, idx) => {
        const x = mapX(f.t);
        const y = mapY(opts.accessor(f));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Thruster series (solid cyan + subtle area fill)
    if (thrFrames.length > 1) {
      ctx.save();
      ctx.beginPath();
      thrFrames.forEach((f, idx) => {
        const x = mapX(f.t);
        const y = mapY(opts.accessor(f));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Area gradient fill
      ctx.lineTo(mapX(thrFrames[thrFrames.length - 1].t), pad.top + plotH);
      ctx.lineTo(mapX(thrFrames[0].t), pad.top + plotH);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    }

    // Playback vertical cursor + live dot
    const curX = mapX(this.currentTime);
    ctx.save();
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.75)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(curX, pad.top);
    ctx.lineTo(curX, pad.top + plotH);
    ctx.stroke();

    const sampledVal = this._sampleSeriesAt(thrFrames, this.currentTime, opts.accessor);
    if (Number.isFinite(sampledVal)) {
      const cy = mapY(sampledVal);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(curX, cy, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Current value tag in top-right
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 9.5px Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(`${sampledVal.toFixed(1)} ${opts.unit}`, pad.left + plotW - 2, pad.top);
    }
    ctx.restore();

    // Time axis labels
    ctx.fillStyle = '#64748b';
    ctx.font = '9px Consolas, monospace';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText('0s', pad.left, cssHeight - 1);
    ctx.textAlign = 'right';
    ctx.fillText(`${durationS.toFixed(1)}s`, pad.left + plotW, cssHeight - 1);

    ctx.restore();
  }

  _sampleSeriesAt(frames, t, accessor) {
    if (!frames || frames.length === 0) return NaN;
    if (t <= frames[0].t) return accessor(frames[0]);
    if (t >= frames[frames.length - 1].t) return accessor(frames[frames.length - 1]);

    // Binary search for bracketing frames
    let lo = 0;
    let hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const f0 = frames[lo];
    const f1 = frames[hi];
    const span = Math.max(1e-6, f1.t - f0.t);
    const alpha = (t - f0.t) / span;
    return accessor(f0) * (1 - alpha) + accessor(f1) * alpha;
  }

  dispose() {
    this._resizeObserver.disconnect();
  }
}
