import * as THREE from 'three';
import { THRUSTER_SPECS } from './crashes-data.js';

/**
 * Volumetric SpaceX Thruster Plumes, Mach-Diamond Shaders, Smoke/Dust/Precipitation Particles,
 * and Impact Fireball/Debris System.
 */

function createSoftParticleTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.65)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds a volumetric Mach-diamond rocket plume mesh anchored at nozzle exit (+X is exhaust flow).
 */
function createPlumeMeshPair(coreColor, outerColor) {
  const group = new THREE.Group();

  // Inner bright core cone
  const coreGeo = new THREE.CylinderGeometry(0.16, 0.24, 1.0, 12, 1, true);
  coreGeo.translate(0, 0.5, 0);
  coreGeo.rotateZ(-Math.PI / 2);

  const coreMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(coreColor) },
      uTime: { value: 0 },
      uThrottle: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uThrottle;
      varying vec2 vUv;
      void main() {
        float axial = 1.0 - vUv.y;
        float mach = 0.72 + 0.28 * sin(vUv.y * 26.0 - uTime * 55.0);
        float alpha = pow(axial, 1.15) * mach * clamp(uThrottle * 1.35, 0.0, 1.0);
        gl_FragColor = vec4(uColor * 1.4, alpha);
      }
    `,
  });

  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  group.add(coreMesh);

  // Outer shock / Mach-diamond sheath
  const outerGeo = new THREE.CylinderGeometry(0.68, 0.26, 1.0, 14, 1, true);
  outerGeo.translate(0, 0.5, 0);
  outerGeo.rotateZ(-Math.PI / 2);

  const outerMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(outerColor) },
      uTime: { value: 0 },
      uThrottle: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uThrottle;
      varying vec2 vUv;
      void main() {
        float axial = smoothstep(1.0, 0.0, vUv.y);
        float diamonds = 0.65 + 0.35 * sin(vUv.y * 34.0 - uTime * 68.0);
        float alpha = pow(axial, 1.65) * diamonds * 0.72 * clamp(uThrottle, 0.0, 1.0);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });

  const outerMesh = new THREE.Mesh(outerGeo, outerMat);
  group.add(outerMesh);

  group.visible = false;
  return { group, coreMat, outerMat, coreGeo, outerGeo };
}

/**
 * Simple pooled particle emitter backed by THREE.Points for zero-GC updates.
 */
function createParticlePool(scene, maxCount, texture, baseSize, additive = false) {
  const positions = new Float32Array(maxCount * 3);
  const colors = new Float32Array(maxCount * 3);
  const velocities = new Float32Array(maxCount * 3);
  const ages = new Float32Array(maxCount);
  const lifetimes = new Float32Array(maxCount);

  for (let i = 0; i < maxCount; i++) {
    positions[i * 3 + 1] = -9999;
    ages[i] = 999;
    lifetimes[i] = 1;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: baseSize,
    map: texture,
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);

  let cursor = 0;

  return {
    spawn(x, y, z, vx, vy, vz, r, g, b, life) {
      const idx = cursor;
      cursor = (cursor + 1) % maxCount;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
      velocities[idx * 3] = vx;
      velocities[idx * 3 + 1] = vy;
      velocities[idx * 3 + 2] = vz;
      colors[idx * 3] = r;
      colors[idx * 3 + 1] = g;
      colors[idx * 3 + 2] = b;
      ages[idx] = 0;
      lifetimes[idx] = life;
    },
    update(dt, drag = 0.96, buoyancy = 0) {
      for (let i = 0; i < maxCount; i++) {
        if (ages[i] >= lifetimes[i]) {
          positions[i * 3 + 1] = -9999;
          continue;
        }
        ages[i] += dt;
        const lifeT = ages[i] / lifetimes[i];
        if (lifeT >= 1) {
          positions[i * 3 + 1] = -9999;
          continue;
        }
        velocities[i * 3] *= Math.pow(drag, dt * 60);
        velocities[i * 3 + 1] = velocities[i * 3 + 1] * Math.pow(drag, dt * 60) + buoyancy * dt;
        velocities[i * 3 + 2] *= Math.pow(drag, dt * 60);

        positions[i * 3] += velocities[i * 3] * dt;
        positions[i * 3 + 1] += velocities[i * 3 + 1] * dt;
        positions[i * 3 + 2] += velocities[i * 3 + 2] * dt;

        // Fade color brightness smoothly with age
        const fade = Math.max(0.05, 1 - lifeT * 0.55 * dt * 2);
        colors[i * 3] *= fade;
        colors[i * 3 + 1] *= fade;
        colors[i * 3 + 2] *= fade;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
    },
    clear() {
      for (let i = 0; i < maxCount; i++) {
        ages[i] = 999;
        positions[i * 3 + 1] = -9999;
      }
      geo.attributes.position.needsUpdate = true;
    },
    dispose() {
      scene.remove(points);
      geo.dispose();
      mat.dispose();
    },
  };
}

export function createEffectsManager(scene, aircraftRig, crash, thrusterConfig = {}) {
  const thrusterId = thrusterConfig.thrusterId || 'superdraco';
  const spec = (THRUSTER_SPECS && THRUSTER_SPECS[thrusterId]) || {
    thrustPerEngineKN: 72,
    exhaustColorCore: '#fff3d6',
    exhaustColorOuter: '#ff6b2b',
  };

  const coreColor = spec.exhaustColorCore || '#fff3d6';
  const outerColor = spec.exhaustColorOuter || '#ff6b2b';

  // Scale plume visual length cleanly by engine thrust class
  const thrustScale = Math.max(
    0.45,
    Math.min(2.6, Math.sqrt((spec.thrustPerEngineKN || 72) / 72) * 0.85)
  );
  const basePlumeLen = 9.5 * thrustScale;
  const basePlumeRad = 0.85 * Math.min(1.8, thrustScale);

  const plumes = { retro: [], ventral: [], lateralPort: [], lateralStarboard: [] };
  const disposables = [];

  const attachPlumesToMounts = (mounts, targetList) => {
    for (const anchor of mounts) {
      const p = createPlumeMeshPair(coreColor, outerColor);
      anchor.add(p.group);
      targetList.push(p);
      disposables.push(p.coreGeo, p.outerGeo, p.coreMat, p.outerMat);
    }
  };

  attachPlumesToMounts(aircraftRig.nozzleMounts.retro, plumes.retro);
  attachPlumesToMounts(aircraftRig.nozzleMounts.ventral, plumes.ventral);
  attachPlumesToMounts(aircraftRig.nozzleMounts.lateralPort, plumes.lateralPort);
  attachPlumesToMounts(aircraftRig.nozzleMounts.lateralStarboard, plumes.lateralStarboard);

  // Dynamic plume PointLight illuminating fuselage & ground
  const plumeLight = new THREE.PointLight(outerColor, 0, 140, 1.6);
  aircraftRig.group.add(plumeLight);

  // Soft particle texture + pools
  const particleTex = createSoftParticleTexture();
  disposables.push(particleTex);

  const smokePool = createParticlePool(scene, 360, particleTex, 4.6, false);
  const groundPool = createParticlePool(scene, 240, particleTex, 5.5, false);
  const firePool = createParticlePool(scene, 280, particleTex, 9.0, true);
  const debrisPool = createParticlePool(scene, 140, particleTex, 2.2, false);

  // Impact expanding fireball core mesh
  const fireballGeo = new THREE.SphereGeometry(1, 18, 14);
  const fireballMat = new THREE.MeshBasicMaterial({
    color: '#ff7b00',
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const fireballMesh = new THREE.Mesh(fireballGeo, fireballMat);
  fireballMesh.visible = false;
  scene.add(fireballMesh);
  disposables.push(fireballGeo, fireballMat);

  // Weather precipitation system (Rain streaks / Snow flakes / Fog mist)
  const precipType = (crash.weather && crash.weather.precipitation) || 'clear';
  let precipObj = null;
  let precipCount = 0;
  let precipPositions = null;

  if (precipType === 'rain' || precipType === 'windshear') {
    precipCount = 850;
    precipPositions = new Float32Array(precipCount * 6); // line segments
    for (let i = 0; i < precipCount; i++) {
      const rx = (Math.random() - 0.5) * 260;
      const ry = Math.random() * 140;
      const rz = (Math.random() - 0.5) * 260;
      precipPositions[i * 6] = rx;
      precipPositions[i * 6 + 1] = ry;
      precipPositions[i * 6 + 2] = rz;
      precipPositions[i * 6 + 3] = rx - 0.7;
      precipPositions[i * 6 + 4] = ry - 3.6;
      precipPositions[i * 6 + 5] = rz;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(precipPositions, 3));
    const mat = new THREE.LineBasicMaterial({ color: '#cbd5e1', transparent: true, opacity: 0.42 });
    precipObj = new THREE.LineSegments(geo, mat);
    precipObj.frustumCulled = false;
    scene.add(precipObj);
    disposables.push(geo, mat);
  } else if (precipType === 'snow' || precipType === 'icing') {
    precipCount = 650;
    precipPositions = new Float32Array(precipCount * 3);
    for (let i = 0; i < precipCount; i++) {
      precipPositions[i * 3] = (Math.random() - 0.5) * 260;
      precipPositions[i * 3 + 1] = Math.random() * 140;
      precipPositions[i * 3 + 2] = (Math.random() - 0.5) * 260;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(precipPositions, 3));
    const mat = new THREE.PointsMaterial({
      color: '#f8fafc',
      size: 1.4,
      map: particleTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    precipObj = new THREE.Points(geo, mat);
    precipObj.frustumCulled = false;
    scene.add(precipObj);
    disposables.push(geo, mat);
  }

  let simClock = 0;
  let wasCollided = false;
  let wasOnGround = false;
  let impactStartSimTime = null;
  const tmpWorldPos = new THREE.Vector3();
  const tmpWorldQuat = new THREE.Quaternion();
  const tmpExhaustDir = new THREE.Vector3();
  const surfCond = (crash.weather && crash.weather.surfaceCondition) || 'dry';
  const acDiam = (crash.aircraft && crash.aircraft.fuselageDiameterM) || 3.8;
  const gearDrop = (crash.kinematics && crash.kinematics.gearDown)
    ? Math.min(2.3, Math.max(0.8, acDiam * 0.42))
    : 0;
  const groundContactY = acDiam * 0.5 + gearDrop;

  const updatePlumeList = (list, throttle, dt, scaleMult = 1.0) => {
    const active = throttle > 0.015;
    for (const p of list) {
      p.group.visible = active;
      if (!active) continue;
      const flicker = 0.92 + Math.sin(simClock * 65 + list.indexOf(p) * 1.9) * 0.08;
      const len = basePlumeLen * scaleMult * (0.35 + throttle * 0.85) * flicker;
      const rad = basePlumeRad * scaleMult * (0.55 + throttle * 0.55);
      p.group.scale.set(len, rad, rad);
      p.coreMat.uniforms.uTime.value = simClock;
      p.coreMat.uniforms.uThrottle.value = throttle;
      p.outerMat.uniforms.uTime.value = simClock;
      p.outerMat.uniforms.uThrottle.value = throttle;
    }
  };

  return {
    update(dt, frame, thrustersEnabled, cameraPos) {
      simClock += dt;

      // Keep precipitation box centered near aircraft/camera
      if (precipObj && precipPositions && frame) {
        const cx = frame.x;
        const cy = Math.max(40, frame.y + 30);
        const cz = frame.z;
        if (precipType === 'rain' || precipType === 'windshear') {
          for (let i = 0; i < precipCount; i++) {
            let x = precipPositions[i * 6] - 18 * dt;
            let y = precipPositions[i * 6 + 1] - 48 * dt;
            let z = precipPositions[i * 6 + 2];
            if (y < 0 || Math.abs(x - cx) > 140 || Math.abs(z - cz) > 140) {
              x = cx + (Math.random() - 0.5) * 260;
              y = cy + Math.random() * 90;
              z = cz + (Math.random() - 0.5) * 260;
            }
            precipPositions[i * 6] = x;
            precipPositions[i * 6 + 1] = y;
            precipPositions[i * 6 + 2] = z;
            precipPositions[i * 6 + 3] = x - 0.8;
            precipPositions[i * 6 + 4] = y - 3.8;
            precipPositions[i * 6 + 5] = z;
          }
        } else {
          for (let i = 0; i < precipCount; i++) {
            let x = precipPositions[i * 3] + Math.sin(simClock * 2 + i) * 4 * dt;
            let y = precipPositions[i * 3 + 1] - 9.5 * dt;
            let z = precipPositions[i * 3 + 2] + Math.cos(simClock * 1.7 + i) * 4 * dt;
            if (y < 0 || Math.abs(x - cx) > 140 || Math.abs(z - cz) > 140) {
              x = cx + (Math.random() - 0.5) * 260;
              y = cy + Math.random() * 90;
              z = cz + (Math.random() - 0.5) * 260;
            }
            precipPositions[i * 3] = x;
            precipPositions[i * 3 + 1] = y;
            precipPositions[i * 3 + 2] = z;
          }
        }
        precipObj.geometry.attributes.position.needsUpdate = true;
      }

      if (!frame) return;

      const retroT = thrustersEnabled ? Math.max(0, frame.retroThrottle || 0) : 0;
      const ventralT = thrustersEnabled ? Math.max(0, frame.ventralThrottle || 0) : 0;
      const rawLat = thrustersEnabled ? (frame.lateralThrottle || 0) : 0;
      const latT = Math.abs(rawLat);

      // Determine lateral firing side: if yawRad > 0 (yawing left -Z) or rawLat < 0 -> fire starboard (+Z) exhaust
      let lateralDir = 1;
      if (rawLat < -0.001) lateralDir = -1;
      else if ((frame.yawRad || 0) < -0.01 || (frame.vz || 0) > 0.5) lateralDir = -1;

      aircraftRig.setThrusterState({
        retroThrottle: retroT,
        ventralThrottle: ventralT,
        lateralThrottle: latT,
        lateralDir,
        coreColor,
      });

      updatePlumeList(plumes.retro, retroT, dt, 1.0);
      updatePlumeList(plumes.ventral, ventralT, dt, 0.9);
      updatePlumeList(plumes.lateralStarboard, lateralDir >= 0 ? latT : 0, dt, 0.72);
      updatePlumeList(plumes.lateralPort, lateralDir < 0 ? latT : 0, dt, 0.72);

      // Dynamic point light intensity
      const totalThrottle = Math.min(1.5, retroT + ventralT * 0.8 + latT * 0.5);
      plumeLight.intensity = totalThrottle > 0.02 ? 22 * totalThrottle * thrustScale : 0;

      // Spawn smoke trail from active plumes
      if (totalThrottle > 0.05 && dt > 0) {
        const spawnFromMounts = (mounts, throttle) => {
          if (throttle <= 0.04) return;
          for (const anchor of mounts) {
            if (Math.random() > 0.55) continue;
            anchor.getWorldPosition(tmpWorldPos);
            anchor.getWorldQuaternion(tmpWorldQuat);
            tmpExhaustDir.set(1, 0, 0).applyQuaternion(tmpWorldQuat);
            const speed = 28 * throttle + 12;
            smokePool.spawn(
              tmpWorldPos.x + tmpExhaustDir.x * 4,
              tmpWorldPos.y + tmpExhaustDir.y * 4,
              tmpWorldPos.z + tmpExhaustDir.z * 4,
              tmpExhaustDir.x * speed + (Math.random() - 0.5) * 6,
              tmpExhaustDir.y * speed + (Math.random() - 0.5) * 6,
              tmpExhaustDir.z * speed + (Math.random() - 0.5) * 6,
              0.82,
              0.86,
              0.92,
              1.35
            );
          }
        };
        spawnFromMounts(aircraftRig.nozzleMounts.retro, retroT);
        spawnFromMounts(aircraftRig.nozzleMounts.ventral, ventralT);
      }

      // Ground impingement dust / water spray when firing thrusters low over surface
      if (totalThrottle > 0.06 && frame.y < 38) {
        const intensity = (1 - frame.y / 38) * totalThrottle;
        const count = Math.ceil(intensity * 5);
        const isWater = surfCond === 'water';
        const isSnow = surfCond === 'icy' || precipType === 'snow';
        const r = isWater ? 0.78 : isSnow ? 0.92 : 0.68;
        const g = isWater ? 0.90 : isSnow ? 0.95 : 0.58;
        const b = isWater ? 0.98 : isSnow ? 1.0 : 0.44;

        for (let i = 0; i < count; i++) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 14 + Math.random() * 22 * intensity;
          groundPool.spawn(
            frame.x + (Math.random() - 0.5) * 8,
            0.6,
            frame.z + (Math.random() - 0.5) * 8,
            Math.cos(ang) * spd,
            3.5 + Math.random() * 7 * intensity,
            Math.sin(ang) * spd,
            r,
            g,
            b,
            1.1
          );
        }
      }

      // Touchdown & ground-rollout dust / tire smoke / water spray (even after thruster cutoff)
      const isWaterSurf = surfCond === 'water';
      const isSnowSurf = surfCond === 'icy' || precipType === 'snow';
      if (!frame.collided && frame.y <= groundContactY + 0.75 && (frame.speedMs || 0) > 2.2) {
        const rollSpeed = frame.speedMs || 0;
        const r = isWaterSurf ? 0.80 : isSnowSurf ? 0.94 : 0.76;
        const g = isWaterSurf ? 0.92 : isSnowSurf ? 0.96 : 0.75;
        const b = isWaterSurf ? 1.0 : isSnowSurf ? 1.0 : 0.72;

        if (!wasOnGround) {
          wasOnGround = true;
          // Initial touchdown tire smoke / spray puff
          for (let i = 0; i < 16; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 6 + Math.random() * 14;
            groundPool.spawn(
              frame.x - 2 + (Math.random() - 0.5) * 5,
              0.5,
              frame.z + (Math.random() - 0.5) * 6,
              Math.cos(ang) * spd - (frame.vx || 0) * 0.15,
              2.0 + Math.random() * 4.5,
              Math.sin(ang) * spd,
              r,
              g,
              b,
              1.15
            );
          }
        } else if (rollSpeed > 4.5 && Math.random() < Math.min(0.85, rollSpeed / 45)) {
          // Continuous rollout wake dust / spray
          for (let i = 0; i < 2; i++) {
            groundPool.spawn(
              frame.x - 4 + (Math.random() - 0.5) * 4,
              0.45,
              frame.z + (i === 0 ? -2.8 : 2.8) + (Math.random() - 0.5) * 1.5,
              -(frame.vx || 0) * 0.12 + (Math.random() - 0.5) * 4,
              1.2 + Math.random() * 2.5,
              (Math.random() - 0.5) * 5,
              r,
              g,
              b,
              0.85
            );
          }
        }
      } else if (frame.y > groundContactY + 1.3) {
        wasOnGround = false;
      }

      // Impact Fireball & Debris Burst triggered cleanly when frame.collided turns true
      if (frame.collided) {
        if (!wasCollided) {
          wasCollided = true;
          impactStartSimTime = simClock;
          // Initial violent fireball + debris burst
          for (let i = 0; i < 65; i++) {
            const theta = Math.random() * Math.PI * 2;
            const phi = Math.random() * Math.PI * 0.65;
            const spd = 10 + Math.random() * 38;
            firePool.spawn(
              frame.x + (Math.random() - 0.5) * 6,
              Math.max(1.5, frame.y + (Math.random() - 0.5) * 4),
              frame.z + (Math.random() - 0.5) * 6,
              Math.sin(phi) * Math.cos(theta) * spd,
              Math.cos(phi) * spd * 0.85 + 6,
              Math.sin(phi) * Math.sin(theta) * spd,
              1.0,
              0.42 + Math.random() * 0.4,
              0.08,
              1.9
            );
          }
          for (let i = 0; i < 45; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 16 + Math.random() * 44;
            debrisPool.spawn(
              frame.x,
              Math.max(1.2, frame.y),
              frame.z,
              Math.cos(ang) * spd,
              8 + Math.random() * 26,
              Math.sin(ang) * spd,
              0.25,
              0.22,
              0.20,
              2.6
            );
          }
        }

        // Ongoing post-impact fire plume & dark smoke
        const elapsed = simClock - (impactStartSimTime || simClock);
        fireballMesh.visible = elapsed < 2.2;
        if (fireballMesh.visible) {
          const grow = 1 + elapsed * 18;
          fireballMesh.position.set(frame.x, Math.max(3, frame.y), frame.z);
          fireballMesh.scale.setScalar(Math.min(28, grow));
          fireballMat.opacity = Math.max(0, 0.85 * (1 - elapsed / 2.2));
        }

        if (Math.random() < 0.75) {
          smokePool.spawn(
            frame.x + (Math.random() - 0.5) * 10,
            Math.max(1.5, frame.y),
            frame.z + (Math.random() - 0.5) * 10,
            (Math.random() - 0.5) * 6,
            10 + Math.random() * 14,
            (Math.random() - 0.5) * 6,
            0.15,
            0.14,
            0.14,
            2.4
          );
        }
      } else {
        if (wasCollided) {
          wasCollided = false;
          impactStartSimTime = null;
          fireballMesh.visible = false;
          firePool.clear();
          debrisPool.clear();
        }
      }

      smokePool.update(dt, 0.94, 3.5);
      groundPool.update(dt, 0.93, 1.2);
      firePool.update(dt, 0.95, 7.5);
      debrisPool.update(dt, 0.99, -9.8);
    },
    reset() {
      wasCollided = false;
      wasOnGround = false;
      impactStartSimTime = null;
      fireballMesh.visible = false;
      smokePool.clear();
      groundPool.clear();
      firePool.clear();
      debrisPool.clear();
    },
    dispose() {
      aircraftRig.group.remove(plumeLight);
      scene.remove(fireballMesh);
      if (precipObj) scene.remove(precipObj);
      smokePool.dispose();
      groundPool.dispose();
      firePool.dispose();
      debrisPool.dispose();
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
    },
  };
}
