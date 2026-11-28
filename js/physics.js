import { THRUSTER_SPECS } from './crashes-data.js';

const G0 = 9.80665;
const DEG2RAD = Math.PI / 180;
const MS_TO_KT = 1.94384449;
const KT_TO_MS = 1 / MS_TO_KT;
const CANT_ANGLE_RAD = 15 * DEG2RAD;
const CANT_EFFICIENCY = Math.cos(CANT_ANGLE_RAD);
const DT_SIM = 0.01;
const DT_SAMPLE = 0.05;
const SAMPLE_EVERY = Math.round(DT_SAMPLE / DT_SIM);
const MAX_SIM_DURATION_S = 60.0;
const POST_TERMINAL_BUFFER_S = 1.5;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function getBodyAxes(pitchRad, yawRad, rollRad) {
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);

  // Forward unit vector: (cos(yaw)*cos(pitch), sin(pitch), -sin(yaw)*cos(pitch))
  const fx = cy * cp;
  const fy = sp;
  const fz = -sy * cp;

  // Unrolled right vector = normalize(forward x worldUp) = (sin(yaw), 0, cos(yaw))
  const r0x = sy;
  const r0y = 0;
  const r0z = cy;

  // Unrolled up vector = r0 x f
  const u0x = -cy * sp;
  const u0y = cp;
  const u0z = sy * sp;

  // Apply roll (positive roll = right wing down toward -up)
  const rx = cr * r0x - sr * u0x;
  const ry = cr * r0y - sr * u0y;
  const rz = cr * r0z - sr * u0z;

  const ux = sr * r0x + cr * u0x;
  const uy = sr * r0y + cr * u0y;
  const uz = sr * r0z + cr * u0z;

  return {
    forward: { x: fx, y: fy, z: fz },
    up: { x: ux, y: uy, z: uz },
    right: { x: rx, y: ry, z: rz }
  };
}

function computeWindVector(weather, route) {
  const windSpeedMs = (weather?.windSpeedKt || 0) * KT_TO_MS;
  const headingDeg = route?.headingDeg ?? 0;
  const windDirDeg = weather?.windDirectionDeg ?? headingDeg;
  const relAngle = (windDirDeg - headingDeg) * DEG2RAD;

  // Aviation windDirectionDeg is where wind blows FROM.
  const windVx = -windSpeedMs * Math.cos(relAngle);
  const rawCross = -windSpeedMs * Math.sin(relAngle);
  const crossMag = weather?.crosswindKt != null
    ? Math.abs(weather.crosswindKt) * KT_TO_MS
    : Math.abs(rawCross);
  const windVz = (rawCross !== 0 ? Math.sign(rawCross) : 1) * crossMag;

  return { windVx, windVz };
}

function computeGeometry(crash) {
  const ac = crash.aircraft || {};
  const k = crash.kinematics || {};
  const fuselageDiameterM = ac.fuselageDiameterM || 3.8;
  const fuselageRadius = fuselageDiameterM * 0.5;
  const gearOffset = k.gearDown
    ? clamp(fuselageDiameterM * 0.42, 0.8, 2.3)
    : 0;
  const minGroundY = fuselageRadius + gearOffset;
  return {
    fuselageRadius,
    gearOffset,
    minGroundY,
    halfLen: (ac.lengthM || 38) * 0.5,
    halfSpan: (ac.wingspanM || 35) * 0.5,
    wingAreaM2: ac.wingAreaM2 || 125,
    wingspanM: ac.wingspanM || 35
  };
}

function computeAeroParams(crash, geom) {
  const ac = crash.aircraft || {};
  const mass = ac.massAtImpactKg || 65000;
  const vStall = Math.max(25, (ac.stallSpeedKt || 115) * KT_TO_MS);
  const rawClMax = (mass * G0) / (0.5 * 1.225 * vStall * vStall * geom.wingAreaM2);
  const clMax = clamp(rawClMax, 1.35, 2.45);
  const ar = Math.max(5, (geom.wingspanM * geom.wingspanM) / geom.wingAreaM2);
  const clAlpha = (2 * Math.PI * ar) / (ar + 2.1);
  const alphaStall = (crash.kinematics?.gearDown ? 16.5 : 14.5) * DEG2RAD;
  const cl0 = clamp(clMax - clAlpha * alphaStall * 0.85, 0.12, 0.45);
  return { clMax, clAlpha, alphaStall, cl0, ar, vStall };
}

function getLiftDragCoeffs(alpha, aero, yAboveGround, geom, gearDown) {
  const absAlpha = Math.abs(alpha);
  const signAlpha = alpha >= 0 ? 1 : -1;

  let cl;
  if (absAlpha <= aero.alphaStall) {
    cl = aero.cl0 + aero.clAlpha * alpha;
  } else {
    const excess = absAlpha - aero.alphaStall;
    const blend = clamp(excess / (12 * DEG2RAD), 0, 1);
    const stallPeak = aero.cl0 + aero.clAlpha * aero.alphaStall * signAlpha;
    const postStall = 1.05 * Math.sin(2 * alpha);
    cl = stallPeak * (1 - blend) + postStall * blend;
  }
  cl = clamp(cl, -aero.clMax * 0.8, aero.clMax);

  // Ground effect (Hoerner approximation)
  const hWing = Math.max(0.5, yAboveGround + geom.fuselageRadius * 0.4);
  let kGround = 1.0;
  if (hWing < geom.wingspanM) {
    const r = (16 * hWing) / geom.wingspanM;
    kGround = (r * r) / (1 + r * r);
    cl *= 1 + 0.14 * (1 - kGround);
  }

  const cd0 = 0.022 + (gearDown ? 0.022 : 0) + (yAboveGround < 18 ? 0.014 : 0);
  const e = 0.80;
  const cdi = ((cl * cl) / (Math.PI * aero.ar * e)) * kGround;
  const cdStall = 1.15 * Math.sin(alpha) * Math.sin(alpha);
  const cd = cd0 + cdi + cdStall;

  return { cl, cd };
}

function getFrictionCoeff(surfaceCondition, gearDown) {
  const s = surfaceCondition || 'dry';
  if (s === 'water') return 0.55;
  if (s === 'terrain') return 0.48;
  if (gearDown) {
    if (s === 'icy') return 0.08;
    if (s === 'wet') return 0.20;
    return 0.36;
  }
  // Belly slide
  if (s === 'icy') return 0.10;
  if (s === 'wet') return 0.22;
  return 0.32;
}

function buildObstacleMotion(crash, baselineImpactTimeS, targetImpactY) {
  const k = crash.kinematics || {};
  const obs = k.obstacle || { type: 'concrete-berm', heightM: 3, widthM: 20, depthM: 8, closingSpeedMs: 0, approachAngleDeg: 0 };
  const type = obs.type || 'concrete-berm';
  const T = baselineImpactTimeS;
  const obsBaseY = type === 'aircraft-midair' ? targetImpactY : 0;

  let obsVx = 0;
  let obsVy = 0;
  let obsVz = 0;
  let obsYawRad = 0;

  const isMoving = type === 'aircraft-runway' || type === 'aircraft-midair' || type === 'firetruck';
  if (isMoving) {
    const angleRad = (obs.approachAngleDeg || 0) * DEG2RAD;
    const speed = Math.abs(obs.closingSpeedMs || 0);

    // approachAngleDeg: 0 = moving +X (same direction), 180 = head-on (-X), 90 = crossing from +Z toward -Z
    obsVx = speed * Math.cos(angleRad);
    obsVz = -speed * Math.sin(angleRad);
    obsYawRad = speed > 0.1 ? Math.atan2(-obsVz, obsVx) : 0;
  }

  return function getObstaclePos(t) {
    const dt = t - T;
    return {
      x: obsVx * dt,
      y: obsBaseY + obsVy * dt,
      z: obsVz * dt,
      yawRad: obsYawRad
    };
  };
}

function computeTerrainY(x, obs) {
  const type = obs?.type || 'ground-impact';
  const h = obs?.heightM || 0;
  if (type === 'mountain') {
    const halfDepth = Math.max(25, (obs.depthM || 70) * 0.5);
    const peakShift = halfDepth * 0.15;
    const sigma = halfDepth * 0.65;
    return h * Math.exp(-((x - peakShift) * (x - peakShift)) / (sigma * sigma));
  }
  if (type === 'gorge-slope') {
    const halfDepth = Math.max(12, (obs.depthM || 30) * 0.5);
    if (x < -4) return 0;
    const u = clamp((x + 4) / (halfDepth * 1.15), 0, 1);
    return h * u * u;
  }
  return 0;
}

function getLocalSurfaceY(x, z, obs, geom) {
  const type = obs?.type || 'concrete-berm';
  if (type === 'mountain' || type === 'gorge-slope') {
    const obsHalfW = Math.max(2, (obs.widthM || 60) * 0.5);
    if (Math.abs(z) <= obsHalfW + geom.halfSpan * 0.55) {
      return geom.minGroundY + computeTerrainY(x, obs);
    }
  }
  return geom.minGroundY;
}

function evaluateCollisionAndClearance(state, obsPos, crash, geom) {
  const obs = crash.kinematics?.obstacle || {};
  const type = obs.type || 'concrete-berm';
  const obsHeight = obs.heightM || 3;
  const obsHalfW = Math.max(2, (obs.widthM || 20) * 0.5);
  const obsHalfD = Math.max(2, (obs.depthM || 8) * 0.5);

  const surfaceY = getLocalSurfaceY(state.x, state.z, obs, geom);
  const acLowestY = state.y - surfaceY;
  const horizSpeed = Math.hypot(state.vx, state.vz);
  const speed = Math.hypot(state.vx, state.vy, state.vz);
  const impactVertSpeed = Math.abs(state.preClampVy ?? state.vy);

  const surfCond = crash.weather?.surfaceCondition || 'dry';
  const isWaterOrTerrain =
    type === 'water' ||
    type === 'mountain' ||
    type === 'gorge-slope' ||
    surfCond === 'water' ||
    surfCond === 'terrain';

  const maxSafeSink = isWaterOrTerrain ? 4.5 : 5.5;
  const extremeNoseDownImpact = state.pitchRad < -22 * DEG2RAD && speed > 20;

  // Universal destructive ground/surface contact check across all obstacle types
  const destructiveGroundHit =
    acLowestY <= 0.15 &&
    (impactVertSpeed > maxSafeSink ||
      extremeNoseDownImpact ||
      (type === 'water' && horizSpeed > 32));

  if (type === 'water') {
    const surfaceGap = Math.max(0, acLowestY);
    return {
      collided: destructiveGroundHit,
      impactReason: destructiveGroundHit ? 'ground' : null,
      clearanceM: destructiveGroundHit ? 0 : surfaceGap,
      onSurface: acLowestY <= 0.15,
      surfaceY,
      sinkSpeedMs: impactVertSpeed
    };
  }

  if (type === 'ground-impact') {
    const surfaceGap = Math.max(0, acLowestY);
    if (crash.category === 'runway-overrun') {
      if (obsHeight > 2.0) {
        const dx = Math.abs(state.x - obsPos.x) - (obsHalfD + geom.halfLen * 0.5);
        const dz = Math.abs(state.z - obsPos.z) - (obsHalfW + geom.halfSpan * 0.5);
        const dy = (state.y - geom.minGroundY) - obsHeight;
        const hitBerm = dx <= 0 && dz <= 0 && dy <= 0;
        if (hitBerm) {
          return {
            collided: true,
            impactReason: 'obstacle',
            clearanceM: 0,
            onSurface: acLowestY <= 0.15,
            surfaceY,
            sinkSpeedMs: impactVertSpeed
          };
        }
        return {
          collided: destructiveGroundHit,
          impactReason: destructiveGroundHit ? 'ground' : null,
          clearanceM: destructiveGroundHit ? 0 : Math.hypot(Math.max(0, dx), Math.max(0, dy), Math.max(0, dz)),
          onSurface: acLowestY <= 0.15,
          surfaceY,
          sinkSpeedMs: impactVertSpeed
        };
      }
      const hardOverrun =
        destructiveGroundHit ||
        (acLowestY <= 0.15 && (impactVertSpeed > 2.8 || (state.x >= -obsHalfD * 0.5 && state.x <= obsHalfD && horizSpeed > 42)));
      return {
        collided: hardOverrun,
        impactReason: hardOverrun ? 'ground' : null,
        clearanceM: hardOverrun ? 0 : surfaceGap,
        onSurface: acLowestY <= 0.15,
        surfaceY,
        sinkSpeedMs: impactVertSpeed
      };
    }

    const hardImpact =
      destructiveGroundHit ||
      (acLowestY <= 0.15 &&
        (impactVertSpeed > 4.2 ||
          (crash.category === 'steep-dive' && horizSpeed > 35) ||
          (crash.category === 'approach-stall' && impactVertSpeed > 3.5) ||
          (crash.category === 'cfit-terrain' && horizSpeed > 35)));
    return {
      collided: hardImpact,
      impactReason: hardImpact ? 'ground' : null,
      clearanceM: hardImpact ? 0 : surfaceGap,
      onSurface: acLowestY <= 0.15,
      surfaceY,
      sinkSpeedMs: impactVertSpeed
    };
  }

  if (type === 'mountain' || type === 'gorge-slope') {
    const terrainY = computeTerrainY(state.x, obs);
    const inCorridor = Math.abs(state.z - obsPos.z) <= obsHalfW + geom.halfSpan * 0.45;
    const vertGap = (state.y - geom.minGroundY) - terrainY;
    const hitRidge = inCorridor && vertGap <= 0.25 && state.x >= -obsHalfD * 1.8 && state.x <= obsHalfD * 1.8;
    const collided = hitRidge || destructiveGroundHit;
    const groundGap = Math.max(0, acLowestY);
    return {
      collided,
      impactReason: hitRidge ? 'obstacle' : destructiveGroundHit ? 'ground' : null,
      clearanceM: collided ? 0 : inCorridor ? Math.max(0, Math.min(vertGap, groundGap)) : groundGap,
      onSurface: acLowestY <= 0.15,
      surfaceY,
      sinkSpeedMs: impactVertSpeed
    };
  }

  // Box-like obstacles: concrete-berm, urban-buildings, aircraft-runway, firetruck, aircraft-midair
  const dx = Math.abs(state.x - obsPos.x) - (obsHalfD + geom.halfLen * 0.55);
  const dz = Math.abs(state.z - obsPos.z) - (obsHalfW + geom.halfSpan * 0.5);

  let dy;
  if (type === 'aircraft-midair') {
    const obsHalfH = Math.max(2.5, obsHeight * 0.5);
    dy = Math.abs(state.y - obsPos.y) - (obsHalfH + geom.fuselageRadius);
  } else {
    // Ground-based obstacle extending [0, obsHeight]
    dy = (state.y - geom.minGroundY) - obsHeight;
  }

  const hitObstacle = dx <= 0 && dz <= 0 && dy <= 0;
  const collided = hitObstacle || destructiveGroundHit;
  const clearanceM = collided ? 0 : Math.hypot(Math.max(0, dx), Math.max(0, dy), Math.max(0, dz));

  return {
    collided,
    impactReason: hitObstacle ? 'obstacle' : destructiveGroundHit ? 'ground' : null,
    clearanceM,
    onSurface: acLowestY <= 0.15,
    surfaceY,
    sinkSpeedMs: impactVertSpeed
  };
}

function isPrimaryThreatCleared(state, obsPos, crash, geom) {
  const obs = crash.kinematics?.obstacle || {};
  const type = obs.type || 'concrete-berm';
  const obsHalfD = Math.max(2, (obs.depthM || 8) * 0.5);
  const obsHalfW = Math.max(2, (obs.widthM || 20) * 0.5);

  if (type === 'water' || (type === 'ground-impact' && crash.category !== 'runway-overrun')) {
    // Open-air dive / stall / CFIT ground impact: once dive is arrested & pitch recovered, enter landing descent
    return state.vy > -18 && state.pitchRad > -14 * DEG2RAD;
  }

  if (type === 'ground-impact' && crash.category === 'runway-overrun') {
    if ((obs.heightM || 0) <= 2.0) {
      return state.vy > -6 && state.pitchRad > -10 * DEG2RAD;
    }
    return state.x > obsPos.x + obsHalfD + geom.halfLen * 0.6;
  }

  if (type === 'aircraft-midair') {
    const passedX = state.x > obsPos.x + obsHalfD + geom.halfLen * 0.6 + 15;
    const clearZ = Math.abs(state.z - obsPos.z) > obsHalfW + geom.halfSpan + 12;
    const clearY = Math.abs(state.y - obsPos.y) > Math.max(15, (obs.heightM || 5) + 12);
    return passedX || ((clearZ || clearY) && state.x > obsPos.x - 15);
  }

  if (type === 'mountain' || type === 'gorge-slope' || type === 'urban-buildings') {
    const distToObsFront = obsPos.x - obsHalfD - (state.x + geom.halfLen * 0.5);
    if (distToObsFront > 4 && state.vx < 22) {
      return true;
    }
    return state.x > obsPos.x + obsHalfD + geom.halfLen * 0.65;
  }

  // concrete-berm, aircraft-runway, firetruck
  return state.x > obsPos.x + obsHalfD + geom.halfLen * 0.65;
}

function computeGuidance(state, obsPos, crash, geom, aero, thrusterConfig, spec, maxRetroN, maxVentralN, maxLateralN) {
  const mode = thrusterConfig.guidanceMode || 'auto';
  const obs = crash.kinematics?.obstacle || {};
  const type = obs.type || 'concrete-berm';
  const obsHalfD = Math.max(2, (obs.depthM || 8) * 0.5);
  const obsHeight = obs.heightM || 3;

  const surfaceY = getLocalSurfaceY(state.x, state.z, obs, geom);
  const groundClearance = Math.max(0, state.y - surfaceY);
  const fwdSpeed = state.vx;
  const horizSpeed = Math.hypot(state.vx, state.vz);
  const distToObsFront = obsPos.x - obsHalfD - (state.x + geom.halfLen * 0.5);
  const maxRetroAccel = maxRetroN / Math.max(1, state.massKg);

  let retroCmd = 0;
  let ventralCmd = 0;
  let lateralCmd = 0;
  let targetPitchRad = state.pitchRad;
  let targetRollRad = 0;
  let targetYawRad = state.yawRad;

  const minT = clamp(spec.minThrottle ?? 0.2, 0.05, 1.0);
  const shapeThrottle = (t) => {
    const mag = Math.abs(t);
    if (mag < minT * 0.25) return 0;
    return Math.sign(t) * clamp(mag, minT, 1.0);
  };

  // Phase B1: On-ground rollout / braking (once safely touching surface, or rolling on runway)
  if (groundClearance <= 0.25 && state.vy <= 0.5) {
    ventralCmd = 0;
    lateralCmd = 0;
    targetPitchRad = 0;
    targetRollRad = 0;
    if (horizSpeed > 0.4 && maxRetroN > 0) {
      retroCmd = horizSpeed > 8 ? 1.0 : clamp(horizSpeed / 8, minT, 1.0);
    } else {
      retroCmd = 0;
    }
    return {
      retroThrottle: clamp(retroCmd, 0, 1),
      ventralThrottle: 0,
      lateralThrottle: 0,
      targetPitchRad,
      targetRollRad,
      targetYawRad
    };
  }

  // Phase B2: Post-obstacle controlled propulsive descent & landing flare
  const threatCleared = isPrimaryThreatCleared(state, obsPos, crash, geom);

  if (mode === 'auto' && threatCleared && groundClearance > 0.25) {
    // Controlled propulsive descent (capped at -5.5 m/s) & early landing flare (< 25 m)
    const desiredVy =
      groundClearance < 25
        ? -clamp(Math.sqrt(2 * 0.30 * groundClearance), 0.65, 4.5)
        : -clamp(Math.sqrt(2 * 0.35 * groundClearance), 0.7, 5.5);

    const canHover = maxVentralN > state.massKg * G0 * 1.05;
    const vStall = aero.vStall || 55;

    if (!canHover) {
      // Above 25 m, glide cleanly on wings without hovering; flare gently under 25 m
      if (groundClearance > 25) {
        const approachTargetVx = vStall * 1.12;
        retroCmd = fwdSpeed > approachTargetVx + 4 ? clamp((fwdSpeed - approachTargetVx) * 0.045, 0, 0.75) : 0;
        targetPitchRad = 0.045;
      } else {
        const flareTargetVx = vStall * 0.98;
        retroCmd = fwdSpeed > flareTargetVx + 4 ? clamp((fwdSpeed - flareTargetVx) * 0.06, 0, 0.85) : 0;
        targetPitchRad = 0.11;
      }
    } else if (groundClearance > 25) {
      const approachTargetVx = clamp(vStall * 0.85, 28, 45);
      retroCmd = fwdSpeed > approachTargetVx + 4 ? clamp((fwdSpeed - approachTargetVx) * 0.045, 0, 0.75) : 0;
      targetPitchRad = 0.05;
    } else {
      retroCmd = fwdSpeed > 10 ? clamp((fwdSpeed - 6) * 0.08, 0.2, 1.0) : 0;
      targetPitchRad = 0.05;
    }

    if (maxVentralN > 0) {
      if (groundClearance > 25) {
        // Conserve propellant at altitude: fire ventral only if sink exceeds safe glide margin
        if (state.vy < desiredVy - 1.5) {
          ventralCmd = clamp((desiredVy - 1.0 - state.vy) * 0.26, 0, 1.0);
        } else {
          ventralCmd = 0;
        }
      } else {
        const vyErr = desiredVy - state.vy;
        if (vyErr > -0.25) {
          const hoverFraction = clamp((state.massKg * G0 * 0.62) / maxVentralN, 0.12, 0.92);
          ventralCmd = clamp(vyErr * 0.28 + hoverFraction * 0.55, 0, 1.0);
        } else {
          ventralCmd = 0;
        }
      }
    }

    targetRollRad = 0;
    targetYawRad = 0;

    retroCmd = maxRetroN > 0 ? shapeThrottle(retroCmd) : 0;
    ventralCmd = maxVentralN > 0 ? shapeThrottle(ventralCmd) : 0;
    return {
      retroThrottle: clamp(retroCmd, 0, 1),
      ventralThrottle: clamp(ventralCmd, 0, 1),
      lateralThrottle: 0,
      targetPitchRad,
      targetRollRad,
      targetYawRad
    };
  }

  // Phase A: Primary threat avoidance / user-selected explicit guidance mode
  if (mode === 'retro') {
    retroCmd = fwdSpeed > 0.6 ? 1.0 : 0.0;
    targetPitchRad = groundClearance <= 0.25 ? 0 : clamp(state.pitchRad, -0.1, 0.16);
  } else if (mode === 'retro-ventral') {
    if (threatCleared && groundClearance > 0.25) {
      const canHover = maxVentralN > state.massKg * G0 * 1.05;
      const vStall = aero.vStall || 55;
      const desiredVy =
        groundClearance < 25
          ? -clamp(Math.sqrt(2 * 0.30 * groundClearance), 0.65, 4.5)
          : -clamp(Math.sqrt(2 * 0.35 * groundClearance), 0.7, 5.5);
      const minVx = canHover ? 14 : vStall * 1.06;
      retroCmd = fwdSpeed > minVx + 4 ? clamp((fwdSpeed - minVx) * 0.05, 0.2, 0.9) : 0;
      if (groundClearance > 25) {
        ventralCmd = state.vy < desiredVy - 1.5 ? clamp((desiredVy - 1.0 - state.vy) * 0.26, 0, 1.0) : 0;
        targetPitchRad = 0.045;
      } else {
        ventralCmd = state.vy < desiredVy + 0.3 ? clamp((desiredVy - state.vy) * 0.28 + 0.35, 0.2, 1.0) : 0;
        targetPitchRad = 0.10;
      }
    } else {
      retroCmd = fwdSpeed > 0.6 ? 1.0 : 0.0;
      if (state.vy < -1.0 || state.y < obsHeight + geom.fuselageRadius + 10) {
        ventralCmd = clamp((-state.vy + 4.5) * 0.14, 0.25, 1.0);
      } else if (state.vy > 10) {
        ventralCmd = 0;
      } else {
        ventralCmd = 0.25;
      }
      targetPitchRad = 0.10;
    }
  } else if (mode === 'lateral-evade') {
    const evadeDir = obsPos.z > 0.5 ? -1 : 1; // yaw positive = -Z (left)
    if (!threatCleared) {
      lateralCmd = evadeDir * 1.0;
      retroCmd = fwdSpeed > 25 ? 0.55 : fwdSpeed > 1 ? 0.35 : 0;
      if (state.vy < -1.5) {
        ventralCmd = clamp((-state.vy + 1.0) * 0.12, 0.2, 0.9);
      }
      targetYawRad = evadeDir * 0.24;
      targetRollRad = -evadeDir * 0.20;
      targetPitchRad = 0.05;
    } else {
      // After lateral evade clears threat, level wings and flare gently toward touchdown
      const canHover = maxVentralN > state.massKg * G0 * 1.05;
      const vStall = aero.vStall || 55;
      const desiredVy =
        groundClearance < 25
          ? -clamp(Math.sqrt(2 * 0.30 * groundClearance), 0.65, 4.5)
          : -clamp(Math.sqrt(2 * 0.35 * groundClearance), 0.7, 5.5);
      const minVx = canHover ? 14 : vStall * 1.06;
      retroCmd = fwdSpeed > minVx + 4 ? clamp((fwdSpeed - minVx) * 0.05, 0, 0.75) : 0;
      if (groundClearance > 25) {
        ventralCmd = state.vy < desiredVy - 1.5 ? clamp((desiredVy - 1.0 - state.vy) * 0.26, 0, 1.0) : 0;
        targetPitchRad = 0.045;
      } else {
        ventralCmd = state.vy < desiredVy ? clamp((desiredVy - state.vy) * 0.26 + 0.25, 0, 1.0) : 0;
        targetPitchRad = 0.10;
      }
      targetYawRad = 0;
      targetRollRad = 0;
    }
  } else {
    // 'auto' primary threat avoidance
    if (type === 'concrete-berm' || type === 'aircraft-runway' || type === 'firetruck') {
      const muGround = groundClearance <= 0.5 ? getFrictionCoeff(crash.weather?.surfaceCondition, crash.kinematics?.gearDown) * G0 : 0;
      const totalDecelEstimate = maxRetroAccel + muGround;
      const stopDistEstimate = totalDecelEstimate > 0.1 ? (fwdSpeed * fwdSpeed) / (2 * totalDecelEstimate) : 1e6;
      const canStopShort = maxRetroN > 0 && stopDistEstimate < Math.max(10, distToObsFront + 15);
      const canClimbOver = maxVentralN > state.massKg * G0 * 0.85 && fwdSpeed > 20;

      if (canStopShort || !canClimbOver) {
        retroCmd = fwdSpeed > 0.6 ? 1.0 : 0.0;
        if (state.vy < -2.2 && groundClearance > 0.2) {
          ventralCmd = clamp((-state.vy - 0.5) * 0.15, 0.2, 0.85);
        }
        targetPitchRad = groundClearance <= 0.25 ? 0.0 : 0.04;
      } else {
        retroCmd = fwdSpeed > 1.0 ? 0.85 : 0.0;
        const targetClimbY = obsHeight + geom.fuselageRadius + 8;
        if (state.x < obsPos.x + obsHalfD + 20 && state.y < targetClimbY) {
          ventralCmd = 1.0;
          targetPitchRad = 0.16;
        } else if (state.vy < -1.0) {
          ventralCmd = clamp((-state.vy) * 0.15, 0.2, 0.8);
          targetPitchRad = 0.05;
        }
      }
    } else if (type === 'mountain' || type === 'gorge-slope' || type === 'urban-buildings') {
      const canHover = maxVentralN > state.massKg * G0 * 1.05;
      const vStall = aero.vStall || 55;
      const minRetainVx = canHover ? 14 : vStall * 1.06;
      const targetAlt = obsHeight + geom.fuselageRadius + 14;
      retroCmd = fwdSpeed > minRetainVx + 4 ? 0.8 : fwdSpeed > minRetainVx ? 0.3 : 0;
      if (state.x < obsPos.x + obsHalfD + 25) {
        const altErr = targetAlt - state.y;
        const desiredVy = clamp(altErr * 0.35, 2, 16);
        ventralCmd = clamp((desiredVy - state.vy) * 0.18 + 0.35, 0.25, 1.0);
        targetPitchRad = 0.18;
      } else if (state.vy < -1.5) {
        ventralCmd = clamp((-state.vy) * 0.15, 0.2, 0.8);
        targetPitchRad = 0.06;
      }
    } else if (type === 'aircraft-midair') {
      const canHover = maxVentralN > state.massKg * G0 * 1.05;
      const vStall = aero.vStall || 55;
      const minRetainVx = canHover ? 25 : vStall * 1.05;
      const evadeDir = obsPos.z > 0.5 ? -1 : 1;
      if (maxLateralN > 0) {
        lateralCmd = evadeDir * 1.0;
        targetYawRad = evadeDir * 0.22;
        targetRollRad = -evadeDir * 0.18;
      }
      retroCmd = fwdSpeed > minRetainVx + 4 ? 0.65 : 0;
      const vertSep = state.y - obsPos.y;
      const climbBias = vertSep >= -2 ? 1 : -0.3;
      ventralCmd = maxVentralN > 0 ? clamp(0.65 * climbBias, 0, 1.0) : 0;
      targetPitchRad = 0.10;
    } else {
      // Steep dive / approach stall prior to pitch recovery
      retroCmd = fwdSpeed > 38 ? 1.0 : fwdSpeed > 20 ? 0.45 : 0.0;
      const desiredVy = groundClearance > 35 ? -6.0 : groundClearance > 10 ? -2.2 : -0.8;
      if (state.vy < desiredVy) {
        ventralCmd = clamp((desiredVy - state.vy) * 0.18 + 0.25, 0.2, 1.0);
      } else {
        ventralCmd = 0;
      }
      targetPitchRad = 0.09;
    }
  }

  retroCmd = maxRetroN > 0 ? shapeThrottle(retroCmd) : 0;
  ventralCmd = maxVentralN > 0 ? shapeThrottle(ventralCmd) : 0;
  lateralCmd = maxLateralN > 0 ? shapeThrottle(lateralCmd) : 0;

  return {
    retroThrottle: clamp(retroCmd, 0, 1),
    ventralThrottle: clamp(ventralCmd, 0, 1),
    lateralThrottle: clamp(lateralCmd, -1, 1),
    targetPitchRad,
    targetRollRad,
    targetYawRad
  };
}

function stepSimulation(state, dt, crash, geom, aero, wind, getObstaclePos, thrusterRuntime, isCalibration = false) {
  const ac = crash.aircraft || {};
  const k = crash.kinematics || {};
  const w = crash.weather || {};
  const obs = k.obstacle || {};
  const rho = w.airDensityKgM3 || 1.225;

  const obsPos = getObstaclePos(state.t);
  const axes = getBodyAxes(state.pitchRad, state.yawRad, state.rollRad);
  const surfaceY = isCalibration ? geom.minGroundY : getLocalSurfaceY(state.x, state.z, obs, geom);

  // Air-relative velocity
  const vax = state.vx - wind.windVx;
  const vay = state.vy;
  const vaz = state.vz - wind.windVz;
  const vAir = Math.hypot(vax, vay, vaz);

  let fxAero = 0;
  let fyAero = 0;
  let fzAero = 0;

  if (vAir > 0.25) {
    const uvx = vax / vAir;
    const uvy = vay / vAir;
    const uvz = vaz / vAir;

    const vAirHoriz = Math.hypot(vax, vaz);
    const gammaAir = Math.atan2(vay, Math.max(0.2, vAirHoriz));
    const alpha = clamp(state.pitchRad - gammaAir, -Math.PI * 0.45, Math.PI * 0.45);
    const yAboveGround = Math.max(0, state.y - surfaceY);
    const { cl, cd } = getLiftDragCoeffs(alpha, aero, yAboveGround, geom, k.gearDown);

    const q = 0.5 * rho * vAir * vAir;
    const dragMag = q * geom.wingAreaM2 * cd;
    fxAero -= dragMag * uvx;
    fyAero -= dragMag * uvy;
    fzAero -= dragMag * uvz;

    // Lift direction perpendicular to air velocity in bodyUp plane
    const dotUpV = axes.up.x * uvx + axes.up.y * uvy + axes.up.z * uvz;
    let lx = axes.up.x - dotUpV * uvx;
    let ly = axes.up.y - dotUpV * uvy;
    let lz = axes.up.z - dotUpV * uvz;
    const lNorm = Math.hypot(lx, ly, lz);
    if (lNorm > 1e-4 && vax > -2) {
      lx /= lNorm;
      ly /= lNorm;
      lz /= lNorm;
      const forwardLiftFade = vax >= 5 ? 1 : clamp((vax + 2) / 7, 0, 1);
      const liftMag = q * geom.wingAreaM2 * cl * forwardLiftFade;
      fxAero += liftMag * lx;
      fyAero += liftMag * ly;
      fzAero += liftMag * lz;
    }

    // Lateral weathervane / side-force damping
    const vSlip = vax * axes.right.x + vay * axes.right.y + vaz * axes.right.z;
    const sideForce = -0.35 * q * (geom.wingAreaM2 * 0.2) * clamp(vSlip / Math.max(10, vAir), -1, 1);
    fxAero += sideForce * axes.right.x;
    fyAero += sideForce * axes.right.y;
    fzAero += sideForce * axes.right.z;
  }

  // Track if emergency thrusters ever ignited (aircraft jet engines remain cut after ignition/burnout)
  if (thrusterRuntime.enabled && state.t >= thrusterRuntime.ignitionTimeS) {
    state.thrustersTriggered = true;
  }

  const thrustersActiveNow =
    thrusterRuntime.enabled &&
    state.t >= thrusterRuntime.ignitionTimeS &&
    state.propellantKg > 0.01;

  // Jet engines (cut once emergency thrusters ignite)
  let fxJet = 0;
  let fyJet = 0;
  let fzJet = 0;
  if (k.enginesActive && !state.thrustersTriggered) {
    const jetThrustN = (ac.maxEngineThrustKN || 200) * 1000 * 0.28;
    fxJet = jetThrustN * axes.forward.x;
    fyJet = jetThrustN * axes.forward.y;
    fzJet = jetThrustN * axes.forward.z;
  }

  // SpaceX Thrusters
  let retroThrottle = 0;
  let ventralThrottle = 0;
  let lateralThrottle = 0;
  let fxThr = 0;
  let fyThr = 0;
  let fzThr = 0;
  let actualRetroN = 0;
  let actualVentralN = 0;
  let actualLateralN = 0;

  let targetPitchRad = state.pitchRad;
  let targetRollRad = state.rollRad;
  let targetYawRad = state.yawRad;

  if (thrustersActiveNow) {
    const spool = clamp((state.t - thrusterRuntime.ignitionTimeS) / 0.04, 0.25, 1.0);
    const cmd = computeGuidance(
      state,
      obsPos,
      crash,
      geom,
      aero,
      thrusterRuntime.config,
      thrusterRuntime.spec,
      thrusterRuntime.maxRetroN,
      thrusterRuntime.maxVentralN,
      thrusterRuntime.maxLateralN
    );

    retroThrottle = cmd.retroThrottle * spool;
    ventralThrottle = cmd.ventralThrottle * spool;
    lateralThrottle = cmd.lateralThrottle * spool;
    targetPitchRad = cmd.targetPitchRad;
    targetRollRad = cmd.targetRollRad;
    targetYawRad = cmd.targetYawRad;

    const computeThrusterForce = (rT, vT, lT) => {
      const rN = rT * thrusterRuntime.maxRetroN;
      const vN = vT * thrusterRuntime.maxVentralN;
      const lN = lT * thrusterRuntime.maxLateralN;
      return {
        rN,
        vN,
        lN,
        fx: -rN * axes.forward.x + vN * axes.up.x - lN * axes.right.x,
        fy: -rN * axes.forward.y + vN * axes.up.y - lN * axes.right.y,
        fz: -rN * axes.forward.z + vN * axes.up.z - lN * axes.right.z
      };
    };

    let tf = computeThrusterForce(retroThrottle, ventralThrottle, lateralThrottle);

    // G-Limiter throttling
    if (thrusterRuntime.config.gLimiterEnabled) {
      const maxG = Math.max(1.5, thrusterRuntime.config.maxAllowedG || 4.5);
      const nonGravX = fxAero + fxJet + tf.fx;
      const nonGravY = fyAero + fyJet + tf.fy;
      const nonGravZ = fzAero + fzJet + tf.fz;
      const predG = Math.hypot(nonGravX, nonGravY, nonGravZ) / (state.massKg * G0);
      if (predG > maxG) {
        const baseX = fxAero + fxJet;
        const baseY = fyAero + fyJet;
        const baseZ = fzAero + fzJet;
        const maxNonGrav = maxG * state.massKg * G0;
        const baseMag = Math.hypot(baseX, baseY, baseZ);
        const thrusterMag = Math.hypot(tf.fx, tf.fy, tf.fz);
        if (thrusterMag > 1) {
          const allowedThrusterMag = Math.max(0, maxNonGrav - baseMag * 0.65);
          const scale = clamp(allowedThrusterMag / thrusterMag, 0, 1);
          retroThrottle *= scale;
          ventralThrottle *= scale;
          lateralThrottle *= scale;
          tf = computeThrusterForce(retroThrottle, ventralThrottle, lateralThrottle);
        }
      }
    }

    // Tsiolkovsky propellant consumption
    const rawEngineThrustN =
      (CANT_EFFICIENCY > 0 ? tf.rN / CANT_EFFICIENCY : tf.rN) +
      tf.vN +
      Math.abs(tf.lN);
    const isp = thrusterRuntime.spec.ispS || 235;
    const mdot = rawEngineThrustN / (isp * G0);
    const dProp = mdot * dt;

    if (dProp > 0) {
      if (dProp >= state.propellantKg) {
        const frac = state.propellantKg / dProp;
        retroThrottle *= frac;
        ventralThrottle *= frac;
        lateralThrottle *= frac;
        tf = computeThrusterForce(retroThrottle, ventralThrottle, lateralThrottle);
        state.propellantKg = 0;
      } else {
        state.propellantKg -= dProp;
      }
    }

    actualRetroN = tf.rN;
    actualVentralN = tf.vN;
    actualLateralN = Math.abs(tf.lN);
    fxThr = tf.fx;
    fyThr = tf.fy;
    fzThr = tf.fz;
  }

  // Gravity
  const fyGrav = -state.massKg * G0;

  // Ground reaction & runway friction
  let fxFric = 0;
  let fyGround = 0;
  let fzFric = 0;

  const fyNetNoGround = fyGrav + fyAero + fyJet + fyThr;
  const onGround = !isCalibration && state.y <= surfaceY + 0.02 && state.vy <= 0.15;

  if (onGround && fyNetNoGround < 0) {
    const normalForce = -fyNetNoGround;
    fyGround = normalForce;
    const mu = getFrictionCoeff(w.surfaceCondition, k.gearDown);
    const horizSpeed = Math.hypot(state.vx, state.vz);
    const driveX = fxAero + fxJet + fxThr;
    const driveZ = fzAero + fzJet + fzThr;
    const driveMag = Math.hypot(driveX, driveZ);
    if (horizSpeed <= 0.25 && driveMag <= mu * normalForce) {
      fxFric = -driveX;
      fzFric = -driveZ;
      state.vx = 0;
      state.vz = 0;
    } else if (horizSpeed > 0.05) {
      const fricMag = Math.min(mu * normalForce, (state.massKg * horizSpeed) / dt);
      fxFric = -fricMag * (state.vx / horizSpeed);
      fzFric = -fricMag * (state.vz / horizSpeed);
    } else {
      state.vx = 0;
      state.vz = 0;
    }
  }

  const fxNonGrav = fxAero + fxJet + fxThr + fxFric;
  const fyNonGrav = fyAero + fyJet + fyThr + fyGround;
  const fzNonGrav = fzAero + fzJet + fzThr + fzFric;

  const ax = fxNonGrav / state.massKg;
  const ay = (fyNonGrav + fyGrav) / state.massKg;
  const az = fzNonGrav / state.massKg;

  // Update mass after propellant burn
  state.massKg = thrusterRuntime.basePlusDryMassKg + state.propellantKg;

  // Semi-implicit Euler integration
  state.vx += ax * dt;
  state.vy += ay * dt;
  state.vz += az * dt;

  // Prevent retro overshooting into backward flight
  if (thrustersActiveNow && retroThrottle > 0 && state.vx < 0) {
    state.vx = 0;
  }

  state.x += state.vx * dt;
  state.y += state.vy * dt;
  state.z += state.vz * dt;
  state.preClampVy = state.vy;

  const newSurfaceY = isCalibration ? geom.minGroundY : getLocalSurfaceY(state.x, state.z, obs, geom);
  if (!isCalibration && state.y < newSurfaceY) {
    state.y = newSurfaceY;
    if (state.vy < 0) state.vy = 0;
  }

  // Attitude evolution
  if (thrustersActiveNow) {
    const rate = 0.28 * dt * 10; // ~16 deg/s smooth tracking
    state.pitchRad += clamp(targetPitchRad - state.pitchRad, -rate, rate);
    state.rollRad += clamp(targetRollRad - state.rollRad, -rate, rate);
    state.yawRad += clamp(targetYawRad - state.yawRad, -rate, rate);
  } else {
    if (!isCalibration && state.y <= newSurfaceY + 0.05) {
      state.pitchRad += (0 - state.pitchRad) * clamp(4 * dt, 0, 1);
      state.rollRad += (0 - state.rollRad) * clamp(4 * dt, 0, 1);
    } else {
      const spdHoriz = Math.hypot(state.vx, state.vz);
      const gamma = Math.atan2(state.vy, Math.max(1, spdHoriz));
      const naturalPitch = clamp(gamma + 0.04, -Math.PI * 0.44, Math.PI * 0.25);
      state.pitchRad += (naturalPitch - state.pitchRad) * clamp(0.8 * dt, 0, 1);
    }
    if (!isCalibration && !state.thrustersTriggered && Math.abs(state.vz) > 0.01 && Math.abs(wind.windVz) > 0.1) {
      state.vz *= Math.max(0, 1 - 1.5 * dt);
    }
  }

  state.t += dt;

  // Proper acceleration (G-load felt by airframe & occupants)
  const apx = fxNonGrav / state.massKg;
  const apy = fyNonGrav / state.massKg;
  const apz = fzNonGrav / state.massKg;

  const gLong = (apx * axes.forward.x + apy * axes.forward.y + apz * axes.forward.z) / G0;
  const gVert = (apx * axes.up.x + apy * axes.up.y + apz * axes.up.z) / G0;
  const gLat = (apx * axes.right.x + apy * axes.right.y + apz * axes.right.z) / G0;
  const gTotal = Math.hypot(gLong, gVert, gLat);

  // Track delta-V delivered by thrusters
  if (thrustersActiveNow) {
    const thrAccel = Math.hypot(fxThr, fyThr, fzThr) / state.massKg;
    state.deltaVMs += thrAccel * dt;
    if (actualRetroN + actualVentralN + actualLateralN > 10) {
      state.burnDurationS += dt;
    }
  }

  return {
    gLong,
    gVert,
    gLat,
    gTotal,
    retroThrottle,
    ventralThrottle,
    lateralThrottle: Math.abs(lateralThrottle),
    retroThrustKN: actualRetroN / 1000,
    ventralThrustKN: actualVentralN / 1000,
    lateralThrustKN: actualLateralN / 1000,
    obsPos
  };
}

function calibrateInitialConditions(crash, geom, aero, wind) {
  const k = crash.kinematics || {};
  const obs = k.obstacle || {};
  const T = Math.max(1.5, k.preImpactDurationS || 8);
  const v0 = Math.max(5, k.initialSpeedMs || 70);
  const vy0 = k.initialVerticalSpeedMs ?? 0;
  const vx0 = Math.sqrt(Math.max(1, v0 * v0 - vy0 * vy0));
  const vz0 = 0;

  const pitch0 = (k.pitchDeg ?? 0) * DEG2RAD;
  const roll0 = (k.rollDeg ?? 0) * DEG2RAD;
  const yaw0 = 0;

  const type = obs.type || 'concrete-berm';
  const obsH = obs.heightM || 3;
  const isGroundRoll = (k.initialAltitudeM ?? 0) <= geom.minGroundY + 1.5 && Math.abs(vy0) <= 3.0;

  let targetImpactY = geom.minGroundY;
  if (type === 'concrete-berm' || type === 'aircraft-runway' || type === 'firetruck') {
    targetImpactY = isGroundRoll
      ? geom.minGroundY
      : clamp(geom.minGroundY + obsH * 0.2, geom.minGroundY, geom.minGroundY + 2.0);
  } else if (type === 'water' || type === 'ground-impact') {
    targetImpactY = geom.minGroundY;
  } else if (type === 'gorge-slope') {
    targetImpactY = isGroundRoll
      ? geom.minGroundY
      : geom.minGroundY + obsH * 0.4;
  } else if (type === 'mountain') {
    targetImpactY = geom.minGroundY + obsH * 0.65;
  } else if (type === 'urban-buildings') {
    targetImpactY = geom.minGroundY + obsH * 0.55;
  } else if (type === 'aircraft-midair') {
    targetImpactY = Math.max(35, (k.initialAltitudeM || 130) + vy0 * T);
  }

  const getZeroObsPos = () => ({ x: 0, y: targetImpactY, z: 0, yawRad: 0 });
  const baseMass = crash.aircraft?.massAtImpactKg || 65000;
  const noThruster = {
    enabled: false,
    ignitionTimeS: 1e9,
    basePlusDryMassKg: baseMass,
    maxRetroN: 0,
    maxVentralN: 0,
    maxLateralN: 0,
    config: {},
    spec: {}
  };

  let yGuess = isGroundRoll ? geom.minGroundY : Math.max(geom.minGroundY + 1, k.initialAltitudeM || 80);
  let x0 = -(vx0 * T);

  const steps = Math.round(T / DT_SIM);
  for (let pass = 0; pass < 4; pass++) {
    const st = {
      t: 0,
      x: 0,
      y: yGuess,
      z: 0,
      vx: vx0,
      vy: vy0,
      vz: vz0,
      pitchRad: pitch0,
      yawRad: yaw0,
      rollRad: roll0,
      propellantKg: 0,
      massKg: baseMass,
      deltaVMs: 0,
      burnDurationS: 0,
      thrustersTriggered: false
    };
    for (let i = 0; i < steps; i++) {
      stepSimulation(st, DT_SIM, crash, geom, aero, wind, getZeroObsPos, noThruster, !isGroundRoll);
    }
    x0 = -st.x;
    if (!isGroundRoll) {
      const dy = st.y - yGuess;
      yGuess = Math.max(geom.minGroundY + 0.5, targetImpactY - dy);
    }
  }

  return {
    x0,
    y0: isGroundRoll ? geom.minGroundY : yGuess,
    z0: 0,
    vx0,
    vy0,
    vz0,
    pitch0,
    yaw0,
    roll0,
    targetImpactY,
    baselineTargetTimeS: T,
    startedOnGround: isGroundRoll
  };
}

function runScenarioPass(crash, init, geom, aero, wind, getObstaclePos, thrusterRuntime, options = {}) {
  const {
    maxDurationS = MAX_SIM_DURATION_S,
    fixedDurationS = null
  } = options;

  const capSteps = Math.round((fixedDurationS ?? maxDurationS) / DT_SIM);
  const bufferSteps = Math.round(POST_TERMINAL_BUFFER_S / DT_SIM);

  const state = {
    t: 0,
    x: init.x0,
    y: init.y0,
    z: init.z0,
    vx: init.vx0,
    vy: init.vy0,
    vz: init.vz0,
    pitchRad: init.pitch0,
    yawRad: init.yaw0,
    rollRad: init.roll0,
    propellantKg: thrusterRuntime.initialPropellantKg,
    massKg: thrusterRuntime.basePlusDryMassKg + thrusterRuntime.initialPropellantKg,
    deltaVMs: 0,
    burnDurationS: 0,
    thrustersTriggered: false
  };

  const frames = [];
  let impactOccurred = false;
  let impactReason = null;
  let impactTimeS = null;
  let impactSpeedMs = 0;
  let verticalImpactSpeedMs = 0;
  let preImpactPeakG = 1.0;
  let peakG = 1.0;
  let peakLongitudinalG = 0;
  let peakVerticalG = 1.0;
  let minClearanceM = Infinity;

  let touchdownOccurred = false;
  let touchdownTimeS = null;
  let touchdownSpeedMs = null;
  let touchdownSinkSpeedMs = null;
  let stoppedOnGround = false;

  let terminalReached = false;
  let terminalBufferRemaining = 0;

  const recordFrame = (stepOut, collided) => {
    const obsPos = stepOut.obsPos;
    const speedMs = Math.hypot(state.vx, state.vy, state.vz);
    const distObs = Math.hypot(state.x - obsPos.x, state.y - obsPos.y, state.z - obsPos.z);

    frames.push({
      t: Number(state.t.toFixed(3)),
      x: state.x,
      y: state.y,
      z: state.z,
      vx: state.vx,
      vy: state.vy,
      vz: state.vz,
      speedMs,
      pitchRad: state.pitchRad,
      yawRad: state.yawRad,
      rollRad: state.rollRad,
      gLong: stepOut.gLong,
      gVert: stepOut.gVert,
      gLat: stepOut.gLat,
      gTotal: stepOut.gTotal,
      retroThrottle: stepOut.retroThrottle,
      ventralThrottle: stepOut.ventralThrottle,
      lateralThrottle: stepOut.lateralThrottle,
      retroThrustKN: stepOut.retroThrustKN,
      ventralThrustKN: stepOut.ventralThrustKN,
      lateralThrustKN: stepOut.lateralThrustKN,
      propellantKg: state.propellantKg,
      massKg: state.massKg,
      distanceToObstacleM: distObs,
      obstaclePos: obsPos,
      collided
    });
  };

  const initialObsPos = getObstaclePos(0);
  const initCheck = evaluateCollisionAndClearance(state, initialObsPos, crash, geom);
  minClearanceM = Math.min(minClearanceM, initCheck.clearanceM);

  recordFrame(
    {
      gLong: 0,
      gVert: 1,
      gLat: 0,
      gTotal: 1,
      retroThrottle: 0,
      ventralThrottle: 0,
      lateralThrottle: 0,
      retroThrustKN: 0,
      ventralThrustKN: 0,
      lateralThrustKN: 0,
      obsPos: initialObsPos
    },
    false
  );

  let lastStepOut = null;

  for (let step = 1; step <= capSteps; step++) {
    if (!impactOccurred && !stoppedOnGround) {
      const stepOut = stepSimulation(state, DT_SIM, crash, geom, aero, wind, getObstaclePos, thrusterRuntime, false);
      const check = evaluateCollisionAndClearance(state, stepOut.obsPos, crash, geom);
      minClearanceM = Math.min(minClearanceM, check.clearanceM);

      preImpactPeakG = Math.max(preImpactPeakG, stepOut.gTotal);
      peakG = Math.max(peakG, stepOut.gTotal);
      peakLongitudinalG = Math.max(peakLongitudinalG, Math.abs(stepOut.gLong));
      peakVerticalG = Math.max(peakVerticalG, Math.abs(stepOut.gVert));

      if (check.collided) {
        impactOccurred = true;
        impactReason = check.impactReason || 'obstacle';
        impactTimeS = Number(state.t.toFixed(2));
        const actualVy = state.preClampVy ?? state.vy;
        impactSpeedMs = Math.hypot(state.vx, actualVy, state.vz);
        verticalImpactSpeedMs = Math.abs(actualVy);
        const impactGSpike = clamp(impactSpeedMs / (G0 * 0.22), 8, 65);
        peakG = Math.max(peakG, impactGSpike);
        state.vx = 0;
        state.vy = 0;
        state.vz = 0;
        terminalReached = true;
        terminalBufferRemaining = bufferSteps;

        lastStepOut = {
          ...stepOut,
          gLong: -impactGSpike,
          gVert: 1,
          gLat: 0,
          gTotal: impactGSpike,
          retroThrottle: 0,
          ventralThrottle: 0,
          lateralThrottle: 0,
          retroThrustKN: 0,
          ventralThrustKN: 0,
          lateralThrustKN: 0
        };
      } else {
        // Gentle surface contact / touchdown tracking
        if (check.onSurface && !touchdownOccurred && !init.startedOnGround) {
          touchdownOccurred = true;
          touchdownTimeS = Number(state.t.toFixed(2));
          const actualVy = state.preClampVy ?? state.vy;
          touchdownSpeedMs = Math.hypot(state.vx, actualVy, state.vz);
          touchdownSinkSpeedMs = Math.abs(actualVy);
        }

        const speedNow = Math.hypot(state.vx, state.vy, state.vz);
        if (
          fixedDurationS === null &&
          state.y <= check.surfaceY + 0.15 &&
          speedNow <= 0.5 &&
          Math.abs(state.vy) <= 0.3
        ) {
          stoppedOnGround = true;
          state.vx = 0;
          state.vy = 0;
          state.vz = 0;
          terminalReached = true;
          terminalBufferRemaining = bufferSteps;
          lastStepOut = {
            ...stepOut,
            gLong: 0,
            gVert: 1,
            gLat: 0,
            gTotal: 1,
            retroThrottle: 0,
            ventralThrottle: 0,
            lateralThrottle: 0,
            retroThrustKN: 0,
            ventralThrustKN: 0,
            lateralThrustKN: 0
          };
        } else {
          lastStepOut = stepOut;
        }
      }
    } else {
      state.t += DT_SIM;
      const obsPos = getObstaclePos(state.t);
      lastStepOut = {
        gLong: 0,
        gVert: 1,
        gLat: 0,
        gTotal: stoppedOnGround ? 1 : 0,
        retroThrottle: 0,
        ventralThrottle: 0,
        lateralThrottle: 0,
        retroThrustKN: 0,
        ventralThrustKN: 0,
        lateralThrustKN: 0,
        obsPos
      };
    }

    if (step % SAMPLE_EVERY === 0) {
      recordFrame(lastStepOut, impactOccurred);
    }

    if (fixedDurationS === null && terminalReached) {
      if (terminalBufferRemaining <= 0 && step % SAMPLE_EVERY === 0) {
        break;
      }
      if (terminalBufferRemaining > 0) {
        terminalBufferRemaining--;
      }
    }
  }

  // Ensure exact frame alignment if stopped mid-sample or if fixedDurationS was requested
  const endTimeS = frames[frames.length - 1].t;
  const finalFrame = frames[frames.length - 1];
  const obsHalfD = Math.max(2, (crash.kinematics?.obstacle?.depthM || 8) * 0.5);
  const stoppedShortM =
    !impactOccurred && finalFrame.x + geom.halfLen * 0.5 < finalFrame.obstaclePos.x - obsHalfD
      ? Math.max(0, finalFrame.obstaclePos.x - obsHalfD - (finalFrame.x + geom.halfLen * 0.5))
      : 0;

  const finalSpeedMs = impactOccurred ? impactSpeedMs : finalFrame.speedMs;
  const verticalTouchdownSpeedMs = impactOccurred
    ? verticalImpactSpeedMs
    : touchdownSinkSpeedMs ?? Math.abs(finalFrame.vy);

  let terminationReason = 'TIMEOUT';
  if (impactOccurred) {
    terminationReason = impactReason === 'obstacle' ? 'CRASHED_OBSTACLE' : 'CRASHED_GROUND';
  } else if (stoppedOnGround) {
    terminationReason = 'LANDED_STOPPED';
  } else if (
    finalFrame.y <= getLocalSurfaceY(finalFrame.x, finalFrame.z, crash.kinematics?.obstacle, geom) + 0.25 &&
    finalFrame.speedMs <= 0.6
  ) {
    stoppedOnGround = true;
    terminationReason = 'LANDED_STOPPED';
  }

  return {
    frames,
    endTimeS,
    impactOccurred,
    impactReason,
    impactTimeS,
    impactSpeedMs,
    verticalImpactSpeedMs,
    finalSpeedMs,
    verticalTouchdownSpeedMs,
    touchdownOccurred,
    touchdownTimeS,
    touchdownSpeedMs,
    touchdownSinkSpeedMs,
    stoppedOnGround,
    terminationReason,
    preImpactPeakG,
    peakG,
    peakLongitudinalG,
    peakVerticalG,
    minClearanceM: Number.isFinite(minClearanceM) ? minClearanceM : 0,
    stoppedShortM,
    propellantUsedKg: Math.max(0, thrusterRuntime.initialPropellantKg - state.propellantKg),
    propellantRemainingKg: state.propellantKg,
    deltaVMs: state.deltaVMs,
    burnDurationS: state.burnDurationS,
    endMassKg: state.massKg
  };
}

function padFramesToDuration(res, targetDurationS, getObstaclePos, geom, crash) {
  const frames = res.frames;
  if (!frames.length) return;
  let last = frames[frames.length - 1];
  const obsHalfD = Math.max(2, (crash.kinematics?.obstacle?.depthM || 8) * 0.5);
  while (last.t + DT_SAMPLE * 0.5 < targetDurationS) {
    const nextT = Number((last.t + DT_SAMPLE).toFixed(3));
    const obsPos = getObstaclePos(nextT);
    const distObs = Math.hypot(last.x - obsPos.x, last.y - obsPos.y, last.z - obsPos.z);
    const next = {
      ...last,
      t: nextT,
      gLong: 0,
      gVert: res.stoppedOnGround ? 1 : 0,
      gLat: 0,
      gTotal: res.stoppedOnGround ? 1 : 0,
      retroThrottle: 0,
      ventralThrottle: 0,
      lateralThrottle: 0,
      retroThrustKN: 0,
      ventralThrustKN: 0,
      lateralThrustKN: 0,
      distanceToObstacleM: distObs,
      obstaclePos: obsPos
    };
    frames.push(next);
    last = next;
  }
  res.endTimeS = last.t;
  if (!res.impactOccurred && last.x + geom.halfLen * 0.5 < last.obstaclePos.x - obsHalfD) {
    res.stoppedShortM = Math.max(res.stoppedShortM, 0);
  }
}

function classifyOutcome(crash, baseRes, thrRes, thrusterConfig) {
  const ac = crash.aircraft || {};
  const structuralLimitG = ac.structuralLimitG || 3.8;
  const flightPeakG = thrRes.preImpactPeakG ?? thrRes.peakG;
  const structuralExceeded = flightPeakG > structuralLimitG;
  const severeStructuralFail = flightPeakG > Math.max(structuralLimitG * 1.4, 6.2);

  const baseEnergyMJ = 0.5 * (ac.massAtImpactKg || 65000) * baseRes.impactSpeedMs * baseRes.impactSpeedMs / 1e6;
  const thrImpactEnergyMJ = 0.5 * thrRes.endMassKg * thrRes.impactSpeedMs * thrRes.impactSpeedMs / 1e6;
  const fuelExhausted = thrusterConfig.enabled && thrRes.propellantRemainingKg <= 0.5;

  let outcomeCode;
  let outcomeLabel;
  let outcomeColor;
  let explanation;

  if (!thrRes.impactOccurred) {
    const safeLanded =
      thrRes.stoppedOnGround ||
      (thrRes.touchdownOccurred && (thrRes.touchdownSinkSpeedMs ?? 0) <= 5.0);

    if (severeStructuralFail) {
      outcomeCode = 'STRUCTURAL_FAIL';
      outcomeLabel = `STRUCTURAL FAIL — Peak ${flightPeakG.toFixed(1)}G exceeded ${structuralLimitG.toFixed(1)}G limit`;
      outcomeColor = '#f97316';
      explanation = `Thrusters avoided the obstacle (min clearance ${thrRes.minClearanceM.toFixed(1)} m), but peak acceleration reached ${flightPeakG.toFixed(1)}G vs ${structuralLimitG.toFixed(1)}G airframe limit. Enable or lower the G-Limiter or reduce pod count.`;
    } else if (thrRes.terminationReason === 'TIMEOUT' && !safeLanded) {
      const lastFrame = thrRes.frames[thrRes.frames.length - 1];
      if (Math.abs(lastFrame.vy) > 6.0 || fuelExhausted) {
        outcomeCode = 'UNSAVEABLE';
        outcomeLabel = `UNSAVEABLE — Unresolved descent at 60s (${(thrRes.finalSpeedMs * MS_TO_KT).toFixed(0)} kt)`;
        outcomeColor = '#ef4444';
        explanation = fuelExhausted
          ? `Propellant exhausted before completing landing (${thrRes.deltaVMs.toFixed(1)} m/s delta-V); aircraft still descending at ${Math.abs(lastFrame.vy).toFixed(1)} m/s at simulation cap.`
          : `Aircraft did not achieve safe landing within 60 s (remaining speed ${(thrRes.finalSpeedMs * MS_TO_KT).toFixed(0)} kt, sink ${Math.abs(lastFrame.vy).toFixed(1)} m/s).`;
      } else {
        outcomeCode = 'SURVIVABLE';
        outcomeLabel = `SURVIVABLE — Extended glide (${(thrRes.finalSpeedMs * MS_TO_KT).toFixed(0)} kt at 60s)`;
        outcomeColor = '#f59e0b';
        explanation = `Primary threat cleared (${thrRes.minClearanceM.toFixed(1)} m min clearance) and descent stabilized to ${Math.abs(lastFrame.vy).toFixed(1)} m/s, though full ground stop was not reached before 60 s.`;
      }
    } else if (structuralExceeded) {
      outcomeCode = 'SURVIVABLE';
      outcomeLabel = `SURVIVABLE — Minor G-limit exceedance (${flightPeakG.toFixed(1)}G)`;
      outcomeColor = '#f59e0b';
      explanation = `Landed safely after ${thrRes.minClearanceM.toFixed(1)} m obstacle clearance, though peak load (${flightPeakG.toFixed(1)}G) slightly exceeded the ${structuralLimitG.toFixed(1)}G limit.`;
    } else if (!thrRes.stoppedOnGround && thrRes.finalSpeedMs > 25) {
      outcomeCode = 'SURVIVABLE';
      outcomeLabel = `SURVIVABLE — Controlled rollout (${(thrRes.finalSpeedMs * MS_TO_KT).toFixed(0)} kt)`;
      outcomeColor = '#f59e0b';
      explanation = `Touched down at ${(thrRes.touchdownSinkSpeedMs ?? 0).toFixed(1)} m/s sink after clearing obstacle; still decelerating on surface (${(thrRes.finalSpeedMs * MS_TO_KT).toFixed(0)} kt).`;
    } else {
      // SAVED: !impactOccurred && safeLanded && !structuralExceeded
      outcomeCode = 'SAVED';
      if (thrRes.stoppedShortM > 1) {
        outcomeLabel = `SAVED — Landed & stopped ${thrRes.stoppedShortM.toFixed(0)} m short`;
      } else if (thrRes.touchdownOccurred && thrRes.touchdownTimeS > 0.05) {
        outcomeLabel = `SAVED — Cleared by ${thrRes.minClearanceM.toFixed(1)} m & landed safely`;
      } else {
        outcomeLabel = `SAVED — Cleared obstacle & stopped safely`;
      }
      outcomeColor = '#10b981';
      const tdDesc =
        thrRes.touchdownOccurred && thrRes.touchdownTimeS > 0.05
          ? ` Touched down at T+${thrRes.touchdownTimeS.toFixed(1)}s (${(thrRes.touchdownSinkSpeedMs ?? 0).toFixed(1)} m/s sink) and stopped safely.`
          : ' Braked to a complete stop on the surface.';
      explanation = `Delivered ${thrRes.deltaVMs.toFixed(1)} m/s delta-V using ${thrRes.propellantUsedKg.toFixed(0)} kg propellant at ${flightPeakG.toFixed(1)}G peak load (within ${structuralLimitG.toFixed(1)}G limit).${tdDesc}`;
    }
  } else {
    // Impact occurred in thruster run
    const energyRatio = baseEnergyMJ > 0 ? thrImpactEnergyMJ / baseEnergyMJ : 1;
    const hitType = thrRes.impactReason === 'ground' ? 'ground impact' : 'obstacle collision';
    const burnoutNote = fuelExhausted ? ' after propellant exhaustion' : '';

    if (severeStructuralFail) {
      outcomeCode = 'STRUCTURAL_FAIL';
      outcomeLabel = `STRUCTURAL FAIL — ${flightPeakG.toFixed(1)}G structural overload`;
      outcomeColor = '#f97316';
      explanation = `Excessive thruster G-load (${flightPeakG.toFixed(1)}G) exceeded airframe structural limit (${structuralLimitG.toFixed(1)}G) prior to ${hitType}.`;
    } else if (
      thrRes.impactSpeedMs < 28 &&
      thrRes.verticalImpactSpeedMs < 9.5 &&
      energyRatio < 0.35 &&
      flightPeakG <= Math.max(structuralLimitG * 1.4, 8.0)
    ) {
      outcomeCode = 'SURVIVABLE';
      outcomeLabel = `SURVIVABLE — Impact reduced to ${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt`;
      outcomeColor = '#f59e0b';
      explanation = `Thrusters cut ${hitType} kinetic energy by ${((1 - energyRatio) * 100).toFixed(0)}%${burnoutNote} (from ${(baseRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt down to ${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt).`;
    } else {
      outcomeCode = 'UNSAVEABLE';
      outcomeLabel = fuelExhausted && thrRes.impactReason === 'ground'
        ? `UNSAVEABLE — Crashed after burnout (${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt)`
        : `UNSAVEABLE — Impact at ${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt`;
      outcomeColor = '#ef4444';
      explanation = thrusterConfig.enabled
        ? `Fatal ${hitType}${burnoutNote} at T+${(thrRes.impactTimeS ?? 0).toFixed(1)}s (${thrRes.deltaVMs.toFixed(1)} m/s delta-V applied; impact ${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt, ${thrRes.verticalImpactSpeedMs.toFixed(1)} m/s sink). Increase trigger lead time, pods, or propellant.`
        : `SpaceX thrusters disabled; aircraft followed baseline ${hitType} at ${(thrRes.impactSpeedMs * MS_TO_KT).toFixed(0)} kt.`;
    }
  }

  return {
    outcomeCode,
    outcomeLabel,
    outcomeColor,
    structuralExceeded,
    explanation,
    baseEnergyMJ
  };
}

export function simulateCrash(crash, thrusterConfig = {}) {
  const spec = THRUSTER_SPECS[thrusterConfig.thrusterId] || THRUSTER_SPECS.superdraco || Object.values(THRUSTER_SPECS)[0];
  const enabled = thrusterConfig.enabled !== false;

  const geom = computeGeometry(crash);
  const aero = computeAeroParams(crash, geom);
  const wind = computeWindVector(crash.weather, crash.route);

  const init = calibrateInitialConditions(crash, geom, aero, wind);
  const getObstaclePos = buildObstacleMotion(crash, init.baselineTargetTimeS, init.targetImpactY);

  const baseMass = crash.aircraft?.massAtImpactKg || 65000;
  const minDurationS = Math.min(MAX_SIM_DURATION_S, Math.max(init.baselineTargetTimeS + 3.0, 6.0));
  const baselineImpactTimeS = init.baselineTargetTimeS;

  // 1. Run thruster simulation first dynamically until terminal state (up to 60s)
  const retroCount = enabled ? Math.max(0, thrusterConfig.retroCount || 0) : 0;
  const ventralCount = enabled ? Math.max(0, thrusterConfig.ventralCount || 0) : 0;
  const lateralCount = enabled ? Math.max(0, thrusterConfig.lateralCount || 0) : 0;
  const totalPods = retroCount + ventralCount + lateralCount;

  const podDryMassKg = enabled ? totalPods * (spec.dryMassPerEngineKg || 0) : 0;
  const initialPropellantKg = enabled ? Math.max(0, thrusterConfig.propellantMassKg || 0) : 0;
  const triggerBeforeS = Math.max(0.2, thrusterConfig.triggerTimeBeforeImpactS ?? 6.0);
  const ignitionDelayS = spec.ignitionDelayS ?? 0.1;
  const thrusterIgnitionTimeS = enabled
    ? Number((Math.max(0, baselineImpactTimeS - triggerBeforeS) + ignitionDelayS).toFixed(2))
    : MAX_SIM_DURATION_S + 10;

  const thrusterRuntime = {
    enabled: enabled && totalPods > 0,
    ignitionTimeS: thrusterIgnitionTimeS,
    initialPropellantKg,
    basePlusDryMassKg: baseMass + podDryMassKg,
    maxRetroN: retroCount * (spec.thrustPerEngineKN || 0) * 1000 * CANT_EFFICIENCY,
    maxVentralN: ventralCount * (spec.thrustPerEngineKN || 0) * 1000,
    maxLateralN: lateralCount * (spec.thrustPerEngineKN || 0) * 1000,
    config: thrusterConfig,
    spec
  };

  const thrRes = runScenarioPass(
    crash,
    init,
    geom,
    aero,
    wind,
    getObstaclePos,
    thrusterRuntime,
    { maxDurationS: MAX_SIM_DURATION_S }
  );

  const finalDurationS = Math.min(
    MAX_SIM_DURATION_S,
    Math.ceil(Math.max(minDurationS, thrRes.endTimeS) / DT_SAMPLE) * DT_SAMPLE
  );

  if (thrRes.endTimeS + DT_SAMPLE * 0.5 < finalDurationS) {
    padFramesToDuration(thrRes, finalDurationS, getObstaclePos, geom, crash);
  }

  // 2. Run baseline simulation over exact same finalDurationS (holding at crash point post-impact)
  const baselineRuntime = {
    enabled: false,
    ignitionTimeS: 1e9,
    initialPropellantKg: 0,
    basePlusDryMassKg: baseMass,
    maxRetroN: 0,
    maxVentralN: 0,
    maxLateralN: 0,
    config: {},
    spec
  };

  const baseRes = runScenarioPass(
    crash,
    init,
    geom,
    aero,
    wind,
    getObstaclePos,
    baselineRuntime,
    { fixedDurationS: finalDurationS }
  );

  const actualBaselineImpactTimeS = baseRes.impactTimeS ?? baselineImpactTimeS;

  const classification = classifyOutcome(crash, baseRes, thrRes, { ...thrusterConfig, enabled });
  const propellantRemainingPct = initialPropellantKg > 0
    ? clamp((thrRes.propellantRemainingKg / initialPropellantKg) * 100, 0, 100)
    : 0;

  return {
    crashId: crash.id,
    dt: DT_SAMPLE,
    durationS: finalDurationS,
    baselineImpactTimeS: actualBaselineImpactTimeS,
    thrusterIgnitionTimeS: enabled ? thrusterIgnitionTimeS : null,
    baselineFrames: baseRes.frames,
    thrusterFrames: thrRes.frames,
    metrics: {
      baseline: {
        impactOccurred: baseRes.impactOccurred,
        impactTimeS: baseRes.impactTimeS,
        impactSpeedMs: baseRes.impactSpeedMs,
        impactSpeedKt: baseRes.impactSpeedMs * MS_TO_KT,
        verticalImpactSpeedMs: baseRes.verticalImpactSpeedMs,
        peakG: baseRes.peakG,
        impactEnergyMJ: classification.baseEnergyMJ
      },
      thruster: {
        impactOccurred: thrRes.impactOccurred,
        outcomeCode: classification.outcomeCode,
        outcomeLabel: classification.outcomeLabel,
        outcomeColor: classification.outcomeColor,
        impactTimeS: thrRes.impactTimeS,
        finalSpeedMs: thrRes.finalSpeedMs,
        finalSpeedKt: thrRes.finalSpeedMs * MS_TO_KT,
        verticalTouchdownSpeedMs: thrRes.verticalTouchdownSpeedMs,
        touchdownOccurred: thrRes.touchdownOccurred,
        touchdownTimeS: thrRes.touchdownTimeS,
        touchdownSpeedMs: thrRes.touchdownSpeedMs,
        touchdownSinkSpeedMs: thrRes.touchdownSinkSpeedMs,
        stoppedOnGround: thrRes.stoppedOnGround,
        terminationReason: thrRes.terminationReason,
        minClearanceM: thrRes.minClearanceM,
        stoppedShortM: thrRes.stoppedShortM,
        peakG: thrRes.peakG,
        peakLongitudinalG: thrRes.peakLongitudinalG,
        peakVerticalG: thrRes.peakVerticalG,
        propellantUsedKg: thrRes.propellantUsedKg,
        propellantRemainingPct,
        totalDeltaVMs: thrRes.deltaVMs,
        burnDurationS: thrRes.burnDurationS,
        structuralExceeded: classification.structuralExceeded,
        explanation: classification.explanation
      }
    }
  };
}
