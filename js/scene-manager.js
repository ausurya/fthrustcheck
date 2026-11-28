import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createAircraftMesh, createGhostAircraftMesh } from './aircraft3d.js';
import { buildEnvironment } from './environment3d.js';
import { createEffectsManager } from './effects3d.js';

/**
 * Coordinates Three.js WebGLRenderer, OrbitControls, smooth 60fps playback interpolation,
 * dual trajectory paths, Ghost baseline comparison, and camera modes.
 */

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function sampleInterpolatedFrame(frames, t, dtFallback = 0.05) {
  if (!frames || frames.length === 0) return null;
  if (frames.length === 1 || t <= frames[0].t) return frames[0];
  const last = frames[frames.length - 1];
  if (t >= last.t) return last;

  const dt = frames.length > 1 ? Math.max(0.001, frames[1].t - frames[0].t) : dtFallback;
  let idx = Math.floor((t - frames[0].t) / dt);
  idx = Math.max(0, Math.min(frames.length - 2, idx));

  // Fine-tune index in case dt varies slightly
  while (idx < frames.length - 2 && frames[idx + 1].t < t) idx++;
  while (idx > 0 && frames[idx].t > t) idx--;

  const f0 = frames[idx];
  const f1 = frames[idx + 1];
  const span = Math.max(1e-5, f1.t - f0.t);
  const alpha = Math.max(0, Math.min(1, (t - f0.t) / span));

  const op0 = f0.obstaclePos || { x: 0, y: 0, z: 0, yawRad: 0 };
  const op1 = f1.obstaclePos || op0;

  return {
    t,
    x: lerp(f0.x, f1.x, alpha),
    y: lerp(f0.y, f1.y, alpha),
    z: lerp(f0.z, f1.z, alpha),
    vx: lerp(f0.vx || 0, f1.vx || 0, alpha),
    vy: lerp(f0.vy || 0, f1.vy || 0, alpha),
    vz: lerp(f0.vz || 0, f1.vz || 0, alpha),
    speedMs: lerp(f0.speedMs || 0, f1.speedMs || 0, alpha),
    pitchRad: lerpAngle(f0.pitchRad || 0, f1.pitchRad || 0, alpha),
    yawRad: lerpAngle(f0.yawRad || 0, f1.yawRad || 0, alpha),
    rollRad: lerpAngle(f0.rollRad || 0, f1.rollRad || 0, alpha),
    retroThrottle: lerp(f0.retroThrottle || 0, f1.retroThrottle || 0, alpha),
    ventralThrottle: lerp(f0.ventralThrottle || 0, f1.ventralThrottle || 0, alpha),
    lateralThrottle: lerp(f0.lateralThrottle || 0, f1.lateralThrottle || 0, alpha),
    obstaclePos: {
      x: lerp(op0.x || 0, op1.x || 0, alpha),
      y: lerp(op0.y || 0, op1.y || 0, alpha),
      z: lerp(op0.z || 0, op1.z || 0, alpha),
      yawRad: lerpAngle(op0.yawRad || 0, op1.yawRad || 0, alpha),
    },
    collided: alpha > 0.5 ? Boolean(f1.collided) : Boolean(f0.collided),
  };
}

function buildTrajectoryLine(frames, colorHex, dashed = false) {
  if (!frames || frames.length < 2) return null;
  const pts = frames.map((f) => new THREE.Vector3(f.x, f.y, f.z));
  const geo = new THREE.BufferGeometry().setFromPoints(pts);

  let mat;
  if (dashed) {
    mat = new THREE.LineDashedMaterial({
      color: colorHex,
      dashSize: 8,
      gapSize: 5,
      transparent: true,
      opacity: 0.78,
    });
  } else {
    mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.92,
    });
  }

  const line = new THREE.Line(geo, mat);
  if (dashed) line.computeLineDistances();
  return { line, geo, mat };
}

export class SceneManager {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.scene = new THREE.Scene();

    const w = Math.max(300, containerEl.clientWidth || 800);
    const h = Math.max(200, containerEl.clientHeight || 500);

    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.5, 22000);
    this.camera.position.set(-120, 45, 75);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    containerEl.innerHTML = '';
    containerEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 2400;

    this.cameraMode = 'chase';
    this.showGhost = true;
    this.showTrajectories = true;
    this.thrustersVisualEnabled = true;

    this.currentCrash = null;
    this.currentSimResult = null;
    this.currentThrusterConfig = null;
    this.currentTime = 0;

    this.aircraftRig = null;
    this.ghostRig = null;
    this.envRig = null;
    this.effectsRig = null;
    this.trajectoryGroup = null;
    this.trajectoryDisposables = [];

    this._lastAircraftPos = null;
    this._lastFrame = null;
    this._lastBaselineFrame = null;
    this._needsCameraSnap = true;
    this._disposed = false;
    this._rafId = null;
    this._lastRafMs = performance.now();

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(containerEl);

    this._animate = this._animate.bind(this);
    this._rafId = requestAnimationFrame(this._animate);
  }

  _clearScenario() {
    if (this.effectsRig) {
      this.effectsRig.dispose();
      this.effectsRig = null;
    }
    if (this.aircraftRig) {
      this.scene.remove(this.aircraftRig.group);
      this.aircraftRig.dispose();
      this.aircraftRig = null;
    }
    if (this.ghostRig) {
      this.scene.remove(this.ghostRig.group);
      this.ghostRig.dispose();
      this.ghostRig = null;
    }
    if (this.envRig) {
      this.envRig.dispose();
      this.envRig = null;
    }
    if (this.trajectoryGroup) {
      this.scene.remove(this.trajectoryGroup);
      for (const d of this.trajectoryDisposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
      this.trajectoryDisposables = [];
      this.trajectoryGroup = null;
    }
    this._lastAircraftPos = null;
  }

  loadScenario(crash, simResult, thrusterConfig) {
    this._clearScenario();

    this.currentCrash = crash;
    this.currentSimResult = simResult;
    this.currentThrusterConfig = thrusterConfig || {};
    this.currentTime = 0;

    // 1. Environment & Obstacles
    this.envRig = buildEnvironment(this.scene, crash);

    // 2. Main Aircraft with SpaceX Thruster Pods
    this.aircraftRig = createAircraftMesh(crash.aircraft, {
      retroCount: this.currentThrusterConfig.retroCount ?? 6,
      ventralCount: this.currentThrusterConfig.ventralCount ?? 4,
      lateralCount: this.currentThrusterConfig.lateralCount ?? 2,
    });
    const visualThrusters =
      this.thrustersVisualEnabled && this.currentThrusterConfig.enabled !== false;
    this.aircraftRig.setThrustersVisible(visualThrusters);
    this.scene.add(this.aircraftRig.group);

    // 3. Ghost Comparison Aircraft (Baseline Unassisted Crash Path)
    this.ghostRig = createGhostAircraftMesh(crash.aircraft);
    this.ghostRig.group.visible = this.showGhost;
    this.scene.add(this.ghostRig.group);

    // 4. Volumetric Exhaust Plumes & Particle Effects
    this.effectsRig = createEffectsManager(
      this.scene,
      this.aircraftRig,
      crash,
      this.currentThrusterConfig
    );

    // 5. Dual Trajectory Paths (Red Baseline vs Cyan/Emerald Thruster Path)
    this.trajectoryGroup = new THREE.Group();
    const baseLine = buildTrajectoryLine(simResult.baselineFrames, '#ef4444', true);
    if (baseLine) {
      this.trajectoryGroup.add(baseLine.line);
      this.trajectoryDisposables.push(baseLine.geo, baseLine.mat);
    }

    const thrusterLine = buildTrajectoryLine(simResult.thrusterFrames, '#06b6d4', false);
    if (thrusterLine) {
      this.trajectoryGroup.add(thrusterLine.line);
      this.trajectoryDisposables.push(thrusterLine.geo, thrusterLine.mat);
    }

    // Ignition point ring marker along thruster trajectory
    if (
      simResult.thrusterIgnitionTimeS !== null &&
      simResult.thrusterIgnitionTimeS !== undefined &&
      this.currentThrusterConfig.enabled !== false
    ) {
      const ignFrame = sampleInterpolatedFrame(
        simResult.thrusterFrames,
        simResult.thrusterIgnitionTimeS,
        simResult.dt
      );
      if (ignFrame) {
        const ringGeo = new THREE.TorusGeometry(6.5, 0.45, 8, 24);
        ringGeo.rotateY(Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({ color: '#10b981' });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.set(ignFrame.x, ignFrame.y, ignFrame.z);
        this.trajectoryGroup.add(ring);
        this.trajectoryDisposables.push(ringGeo, ringMat);
      }
    }

    this.trajectoryGroup.visible = this.showTrajectories;
    this.scene.add(this.trajectoryGroup);

    // Initialize poses at t = 0 and mark snap for the caller's initial setPlaybackTime
    this.setPlaybackTime(0, true);
    this._needsCameraSnap = true;
  }

  setPlaybackTime(t, snapCamera = false) {
    const timeJump = Math.abs(t - this.currentTime) > 0.6;
    const shouldSnap = snapCamera || this._needsCameraSnap || timeJump;
    this._needsCameraSnap = false;
    this.currentTime = t;
    if (!this.currentSimResult || !this.aircraftRig) return;

    const dt = this.currentSimResult.dt || 0.05;
    const thrFrames = this.currentSimResult.thrusterFrames || [];
    const baseFrames = this.currentSimResult.baselineFrames || [];

    const frame = sampleInterpolatedFrame(thrFrames, t, dt);
    const baseFrame = sampleInterpolatedFrame(baseFrames, t, dt);
    this._lastFrame = frame;
    this._lastBaselineFrame = baseFrame;

    if (frame) {
      this.aircraftRig.group.position.set(frame.x, frame.y, frame.z);
      // Euler order 'YZX' applies intrinsic Yaw(Y) -> Pitch(Z) -> Roll(X)
      this.aircraftRig.group.rotation.set(
        frame.rollRad || 0,
        frame.yawRad || 0,
        frame.pitchRad || 0,
        'YZX'
      );

      // Update camera tracking
      this._updateCameraForFrame(frame, shouldSnap);
    }

    if (baseFrame && this.ghostRig) {
      this.ghostRig.group.position.set(baseFrame.x, baseFrame.y, baseFrame.z);
      this.ghostRig.group.rotation.set(
        baseFrame.rollRad || 0,
        baseFrame.yawRad || 0,
        baseFrame.pitchRad || 0,
        'YZX'
      );
    }

    if (t <= 0.01 && this.effectsRig) {
      this.effectsRig.reset();
    }
  }

  _updateCameraForFrame(frame, snap = false) {
    const planeLen = (this.currentCrash && this.currentCrash.aircraft && this.currentCrash.aircraft.lengthM) || 38;
    const span = (this.currentCrash && this.currentCrash.aircraft && this.currentCrash.aircraft.wingspanM) || 36;
    const scale = Math.max(planeLen, span);

    const pos = new THREE.Vector3(frame.x, frame.y, frame.z);

    if (this.cameraMode === 'orbit') {
      if (snap || !this._lastAircraftPos) {
        this.controls.target.copy(pos);
        this.camera.position.set(pos.x - scale * 1.4, Math.max(8, pos.y + scale * 0.55), pos.z + scale * 1.15);
      } else {
        const delta = pos.clone().sub(this._lastAircraftPos);
        this.controls.target.add(delta);
        this.camera.position.add(delta);
      }
      this._lastAircraftPos = pos.clone();
      return;
    }

    let desiredCam = new THREE.Vector3();
    let desiredTarget = new THREE.Vector3();

    if (this.cameraMode === 'chase') {
      const yaw = frame.yawRad || 0;
      const backX = -Math.cos(yaw);
      const backZ = Math.sin(yaw);
      desiredCam.set(
        pos.x + backX * (scale * 1.45),
        Math.max(4, pos.y + scale * 0.42),
        pos.z + backZ * (scale * 1.45) + scale * 0.35
      );
      desiredTarget.set(pos.x - backX * (scale * 0.5), Math.max(2, pos.y), pos.z - backZ * (scale * 0.5));
    } else if (this.cameraMode === 'headon') {
      // Positioned beyond obstacle while approaching, then smoothly stays ahead of the aircraft nose downrange
      const obsH =
        (this.currentCrash &&
          this.currentCrash.kinematics &&
          this.currentCrash.kinematics.obstacle &&
          this.currentCrash.kinematics.obstacle.heightM) ||
        6;
      const yaw = frame.yawRad || 0;
      const fwdX = Math.cos(yaw);
      const fwdZ = -Math.sin(yaw);
      const leadDist = Math.max(65, scale * 1.9);
      const camX = pos.x < -10
        ? Math.max(leadDist, pos.x + leadDist * 1.15)
        : pos.x + fwdX * leadDist;
      const camZ = pos.x < -10
        ? scale * 0.42
        : pos.z + fwdZ * leadDist + scale * 0.42;
      const camY = pos.x < 120
        ? Math.max(14, obsH + 12, pos.y * 0.35 + 8)
        : Math.max(10, pos.y + scale * 0.24);
      desiredCam.set(camX, camY, camZ);
      desiredTarget.set(pos.x, Math.max(2, pos.y), pos.z);
    } else if (this.cameraMode === 'side') {
      desiredCam.set(pos.x + scale * 0.15, Math.max(8, pos.y + scale * 0.28), pos.z + scale * 2.25);
      desiredTarget.set(pos.x, Math.max(2, pos.y), pos.z);
    }

    const alpha = snap ? 1.0 : 0.14;
    this.camera.position.lerp(desiredCam, alpha);
    this.controls.target.lerp(desiredTarget, alpha);
    this._lastAircraftPos = pos.clone();
  }

  setCameraMode(mode) {
    this.cameraMode = mode;
    if (this._lastFrame) {
      this._updateCameraForFrame(this._lastFrame, true);
    }
  }

  setShowGhost(bool) {
    this.showGhost = Boolean(bool);
    if (this.ghostRig) {
      this.ghostRig.group.visible = this.showGhost;
    }
  }

  setShowTrajectories(bool) {
    this.showTrajectories = Boolean(bool);
    if (this.trajectoryGroup) {
      this.trajectoryGroup.visible = this.showTrajectories;
    }
  }

  setThrustersVisualEnabled(bool) {
    this.thrustersVisualEnabled = Boolean(bool);
    if (this.aircraftRig) {
      const enabled = this.thrustersVisualEnabled && (!this.currentThrusterConfig || this.currentThrusterConfig.enabled !== false);
      this.aircraftRig.setThrustersVisible(enabled);
    }
  }

  resize() {
    if (this._disposed || !this.containerEl) return;
    const w = Math.max(200, this.containerEl.clientWidth || 800);
    const h = Math.max(150, this.containerEl.clientHeight || 500);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _animate(nowMs) {
    if (this._disposed) return;
    this._rafId = requestAnimationFrame(this._animate);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastRafMs) / 1000));
    this._lastRafMs = nowMs;

    if (this.aircraftRig && this._lastFrame) {
      const enginesActive =
        this.currentCrash && this.currentCrash.kinematics
          ? this.currentCrash.kinematics.enginesActive !== false
          : true;
      this.aircraftRig.updateAnimation(dt, this._lastFrame.speedMs || 65, enginesActive);
    }

    if (this.envRig) {
      this.envRig.update(this.currentTime, this._lastFrame, dt);
    }

    if (this.effectsRig) {
      const thrVisual =
        this.thrustersVisualEnabled &&
        (!this.currentThrusterConfig || this.currentThrusterConfig.enabled !== false);
      this.effectsRig.update(dt, this._lastFrame, thrVisual, this.camera.position);
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this._disposed = true;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this._clearScenario();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement && this.renderer.domElement.parentNode === this.containerEl) {
      this.containerEl.removeChild(this.renderer.domElement);
    }
  }
}
