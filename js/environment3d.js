import * as THREE from 'three';
import { createAircraftMesh } from './aircraft3d.js';

/**
 * Procedural 3D Environment, Sky Dome, Weather Lighting & Scenario-Specific Obstacles.
 *
 * Shared world conventions:
 *   Ground / runway / water plane: y = 0
 *   Primary impact / obstacle target: (0, obstacleBaseOrImpactY, 0)
 *   Approaching aircraft flies from x < 0 toward +X
 */

function createRunwayTexture() {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Weathered dark asphalt
  ctx.fillStyle = '#1e2229';
  ctx.fillRect(0, 0, w, h);

  // Subtle tire rubber skid marks along touchdown zone
  ctx.fillStyle = 'rgba(10, 12, 16, 0.35)';
  ctx.fillRect(w * 0.08, h * 0.36, w * 0.55, h * 0.07);
  ctx.fillRect(w * 0.08, h * 0.57, w * 0.55, h * 0.07);

  // Runway white edge stripes
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 8, w, 5);
  ctx.fillRect(0, h - 13, w, 5);

  // Centerline dashed white markings
  for (let x = 24; x < w - 32; x += 68) {
    ctx.fillRect(x, h * 0.5 - 3, 38, 6);
  }

  // Runway threshold piano keys at right end (near stopway) & left end
  for (let y = 20; y < h - 24; y += 18) {
    ctx.fillRect(10, y, 36, 9);
    ctx.fillRect(w - 48, y, 36, 9);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(4, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createSkyDome(timeOfDay) {
  let topColor, midColor, horizonColor, sunColor;
  if (timeOfDay === 'night') {
    topColor = new THREE.Color('#020617');
    midColor = new THREE.Color('#0b132b');
    horizonColor = new THREE.Color('#1e293b');
    sunColor = new THREE.Color('#94a3b8');
  } else if (timeOfDay === 'dusk') {
    topColor = new THREE.Color('#0f172a');
    midColor = new THREE.Color('#4c1d95');
    horizonColor = new THREE.Color('#f97316');
    sunColor = new THREE.Color('#fb923c');
  } else {
    topColor = new THREE.Color('#1e40af');
    midColor = new THREE.Color('#3b82f6');
    horizonColor = new THREE.Color('#bae6fd');
    sunColor = new THREE.Color('#fffbeb');
  }

  const geo = new THREE.SphereGeometry(9500, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: topColor },
      uMid: { value: midColor },
      uHorizon: { value: horizonColor },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      varying vec3 vWorldPos;
      void main() {
        float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
        col = mix(col, uTop, smoothstep(0.25, 0.85, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  return { mesh: new THREE.Mesh(geo, mat), sunColor, horizonColor };
}

function addRunwayAndAirportBase(group, disposables, timeOfDay, runwayEndX = 120, includeDownrangeRecovery = false) {
  const isNightOrDusk = timeOfDay === 'night' || timeOfDay === 'dusk';

  // Surrounding airfield grass/earth ground plane covering [-7000..+7000, -5000..+5000]
  const groundGeo = new THREE.PlaneGeometry(14000, 10000);
  groundGeo.rotateX(-Math.PI / 2);
  const groundColor = timeOfDay === 'night' ? '#0b1510' : timeOfDay === 'dusk' ? '#1e261b' : '#2f4528';
  const groundMat = new THREE.MeshStandardMaterial({
    color: groundColor,
    roughness: 0.95,
    metalness: 0.0,
  });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = -0.06;
  ground.receiveShadow = true;
  group.add(ground);
  disposables.push(groundGeo, groundMat);

  // Asphalt Runway along X from -3500 to runwayEndX
  const runwayStartX = -3500;
  const runwayLen = runwayEndX - runwayStartX;
  const runwayWidth = 46;
  const runwayTex = createRunwayTexture();
  runwayTex.repeat.set(Math.max(4, Math.round(runwayLen / 650)), 1);
  const rwyGeo = new THREE.PlaneGeometry(runwayLen, runwayWidth);
  rwyGeo.rotateX(-Math.PI / 2);
  const rwyMat = new THREE.MeshStandardMaterial({
    map: runwayTex,
    roughness: 0.78,
    metalness: 0.05,
  });
  const rwy = new THREE.Mesh(rwyGeo, rwyMat);
  rwy.position.set(runwayStartX + runwayLen * 0.5, 0.0, 0);
  rwy.receiveShadow = true;
  group.add(rwy);
  disposables.push(runwayTex, rwyGeo, rwyMat);

  // Downrange clearway / emergency recovery strip for post-obstacle landings past x = 0
  if (includeDownrangeRecovery && runwayEndX < 3400) {
    const recStartX = Math.max(40, runwayEndX + 45);
    const recLen = 3500 - recStartX;
    if (recLen > 100) {
      const recGeo = new THREE.PlaneGeometry(recLen, 52);
      recGeo.rotateX(-Math.PI / 2);
      const recMat = new THREE.MeshStandardMaterial({ color: '#262b33', roughness: 0.88, metalness: 0.03 });
      const rec = new THREE.Mesh(recGeo, recMat);
      rec.position.set(recStartX + recLen * 0.5, -0.015, 0);
      rec.receiveShadow = true;
      group.add(rec);
      disposables.push(recGeo, recMat);
    }
  }

  // Parallel Taxiway
  const taxiGeo = new THREE.PlaneGeometry(Math.max(runwayLen, 3800), 20);
  taxiGeo.rotateX(-Math.PI / 2);
  const taxiMat = new THREE.MeshStandardMaterial({ color: '#272c35', roughness: 0.85 });
  const taxi = new THREE.Mesh(taxiGeo, taxiMat);
  taxi.position.set(runwayStartX + Math.max(runwayLen, 3800) * 0.5, -0.02, -78);
  taxi.receiveShadow = true;
  group.add(taxi);
  disposables.push(taxiGeo, taxiMat);

  // Runway Edge Lights (instanced for speed)
  const lightPositions = [];
  const lightMaxX = Math.min(3450, runwayEndX - 10);
  for (let x = -3200; x <= lightMaxX; x += 60) {
    lightPositions.push([x, 0.35, -runwayWidth * 0.52]);
    lightPositions.push([x, 0.35, runwayWidth * 0.52]);
  }
  const edgeGeo = new THREE.SphereGeometry(0.32, 6, 6);
  const edgeMat = new THREE.MeshBasicMaterial({
    color: isNightOrDusk ? '#fef08a' : '#cbd5e1',
  });
  const edgeInst = new THREE.InstancedMesh(edgeGeo, edgeMat, lightPositions.length);
  const dummy = new THREE.Object3D();
  lightPositions.forEach((p, idx) => {
    dummy.position.set(p[0], p[1], p[2]);
    dummy.updateMatrix();
    edgeInst.setMatrixAt(idx, dummy.matrix);
  });
  group.add(edgeInst);
  disposables.push(edgeGeo, edgeMat);

  // Approach Lights (ALSF-2 style) beyond runway threshold if night/dusk or berm
  const endLightsGeo = new THREE.SphereGeometry(0.4, 6, 6);
  const redLightMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });
  const endInst = new THREE.InstancedMesh(endLightsGeo, redLightMat, 12);
  for (let i = 0; i < 12; i++) {
    const z = -runwayWidth * 0.45 + (i / 11) * runwayWidth * 0.9;
    dummy.position.set(runwayEndX - 2, 0.45, z);
    dummy.updateMatrix();
    endInst.setMatrixAt(i, dummy.matrix);
  }
  group.add(endInst);
  disposables.push(endLightsGeo, redLightMat);

  // Airport Control Tower & Terminal Silhouette in background (-Z)
  const towerMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.6, metalness: 0.2 });
  const towerGeo = new THREE.CylinderGeometry(3.2, 4.5, 42, 10);
  const tower = new THREE.Mesh(towerGeo, towerMat);
  tower.position.set(-420, 21, -180);
  tower.castShadow = true;
  group.add(tower);

  const cabGeo = new THREE.CylinderGeometry(6.5, 4.5, 6, 12);
  const cabMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    emissive: isNightOrDusk ? '#38bdf8' : '#0284c7',
    emissiveIntensity: isNightOrDusk ? 1.1 : 0.25,
    roughness: 0.2,
    metalness: 0.8,
  });
  const cab = new THREE.Mesh(cabGeo, cabMat);
  cab.position.set(-420, 44, -180);
  group.add(cab);

  const termGeo = new THREE.BoxGeometry(190, 18, 46);
  const term = new THREE.Mesh(termGeo, towerMat);
  term.position.set(-550, 9, -200);
  term.castShadow = true;
  group.add(term);

  disposables.push(towerMat, towerGeo, cabGeo, cabMat, termGeo);
}

/**
 * Builds a detailed 3D Helicopter mesh for mid-air collision scenarios (e.g., UH-60 Black Hawk).
 */
function createHelicopterMesh() {
  const heli = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.45, metalness: 0.4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.1, metalness: 0.9 });
  const rotorMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.5 });

  const fusGeo = new THREE.BoxGeometry(8.5, 2.4, 2.4);
  const fus = new THREE.Mesh(fusGeo, bodyMat);
  fus.castShadow = true;
  heli.add(fus);

  const noseGeo = new THREE.ConeGeometry(1.5, 3.0, 8);
  noseGeo.rotateZ(-Math.PI / 2);
  const nose = new THREE.Mesh(noseGeo, glassMat);
  nose.position.set(5.4, -0.2, 0);
  heli.add(nose);

  const boomGeo = new THREE.CylinderGeometry(0.35, 0.65, 8.2, 8);
  boomGeo.rotateZ(Math.PI / 2);
  const boom = new THREE.Mesh(boomGeo, bodyMat);
  boom.position.set(-8.0, 0.3, 0);
  heli.add(boom);

  const finGeo = new THREE.BoxGeometry(1.6, 2.6, 0.25);
  const fin = new THREE.Mesh(finGeo, bodyMat);
  fin.position.set(-11.8, 1.3, 0);
  fin.rotation.z = 0.25;
  heli.add(fin);

  // Main rotor spinning assembly
  const mainRotor = new THREE.Group();
  mainRotor.position.set(0, 2.0, 0);
  for (let i = 0; i < 4; i++) {
    const bladeGeo = new THREE.BoxGeometry(15.5, 0.08, 0.52);
    const blade = new THREE.Mesh(bladeGeo, rotorMat);
    blade.rotation.y = (i * Math.PI) / 2;
    mainRotor.add(blade);
  }
  heli.add(mainRotor);

  // Red anti-collision strobe
  const strobeGeo = new THREE.SphereGeometry(0.25, 8, 8);
  const strobeMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });
  const strobe = new THREE.Mesh(strobeGeo, strobeMat);
  strobe.position.set(-11.8, 2.65, 0);
  heli.add(strobe);

  return { group: heli, mainRotor };
}

/**
 * Builds a detailed 3D Airport ARFF Fire Truck mesh.
 */
function createFireTruckMesh() {
  const truck = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#bef264', roughness: 0.35, metalness: 0.2 }); // High-vis airport lime-yellow
  const stripeMat = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.1, metalness: 0.85 });
  const tireMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.9 });

  // Chassis + body (11.5m long, 3.6m tall, 3.0m wide)
  const bodyGeo = new THREE.BoxGeometry(11.5, 2.6, 3.0);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 1.85;
  body.castShadow = true;
  truck.add(body);

  const stripeGeo = new THREE.BoxGeometry(11.56, 0.5, 3.04);
  const stripe = new THREE.Mesh(stripeGeo, stripeMat);
  stripe.position.y = 1.65;
  truck.add(stripe);

  const cabGeo = new THREE.BoxGeometry(3.2, 1.3, 2.9);
  const cab = new THREE.Mesh(cabGeo, glassMat);
  cab.position.set(3.8, 2.65, 0);
  truck.add(cab);

  // Roof water turret
  const turretGeo = new THREE.CylinderGeometry(0.22, 0.3, 1.2, 8);
  const turret = new THREE.Mesh(turretGeo, stripeMat);
  turret.position.set(4.2, 3.6, 0);
  truck.add(turret);

  // 6 large off-road ARFF tires
  for (const x of [-3.6, -0.5, 3.5]) {
    for (const z of [-1.42, 1.42]) {
      const wheelGeo = new THREE.CylinderGeometry(0.75, 0.75, 0.48, 14);
      wheelGeo.rotateX(Math.PI / 2);
      const wheel = new THREE.Mesh(wheelGeo, tireMat);
      wheel.position.set(x, 0.75, z);
      truck.add(wheel);
    }
  }

  // Emergency roof lightbar (red + blue)
  const redBar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.32, 1.2), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
  redBar.position.set(3.4, 3.45, -0.7);
  truck.add(redBar);

  const blueBar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.32, 1.2), new THREE.MeshBasicMaterial({ color: '#3b82f6' }));
  blueBar.position.set(3.4, 3.45, 0.7);
  truck.add(blueBar);

  return { group: truck, redBar, blueBar };
}

/**
 * Builds procedural multi-ridge terrain rising cleanly to obstacle.heightM at (0, heightM, 0).
 */
function buildTerrainMesh(group, disposables, obstacle, timeOfDay, isGorge = false) {
  const targetH = Math.max(20, obstacle.heightM || 180);
  const width = Math.max(8500, (obstacle.widthM || 600) * 6);
  const depth = Math.max(6000, (obstacle.depthM || 600) * 6);

  const segX = 160;
  const segZ = 100;
  const geo = new THREE.PlaneGeometry(2, 2, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cValley = new THREE.Color(timeOfDay === 'night' ? '#0f1f17' : '#2d4a2b');
  const cRock = new THREE.Color(timeOfDay === 'night' ? '#1e293b' : '#475569');
  const cSnow = new THREE.Color(timeOfDay === 'night' ? '#64748b' : '#e2e8f0');
  const tmpColor = new THREE.Color();

  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const gorgeHalfDepth = Math.max(12, (obstacle.depthM || 30) * 0.5);
  const mtnHalfDepth = Math.max(25, (obstacle.depthM || 70) * 0.5);
  const mtnPeakShift = mtnHalfDepth * 0.15;
  const mtnSigma = mtnHalfDepth * 0.65;

  for (let i = 0; i < pos.count; i++) {
    // Nonlinear warp concentrates vertex resolution near the (0, 0) impact & approach corridor
    const u = pos.getX(i); // [-1, 1]
    const v = pos.getZ(i); // [-1, 1]
    const x = u * (140 + (halfW - 140) * u * u);
    const z = v * (100 + (halfD - 100) * v * v);
    pos.setX(i, x);
    pos.setZ(i, z);

    // Physics-aligned centerline height so aircraft never clips terrain on approach/stop-short
    let corridorH = 0;
    if (isGorge) {
      if (x >= -4) {
        const rampU = Math.min(1, Math.max(0, (x + 4) / (gorgeHalfDepth * 1.15)));
        corridorH = targetH * rampU * rampU;
      }
    } else {
      if (x >= -15) {
        const gauss = targetH * Math.exp(-((x - mtnPeakShift) * (x - mtnPeakShift)) / (mtnSigma * mtnSigma));
        // Keep ridge elevated downrange (x > mtnPeakShift) so visual mountain has full backside
        const backPlateau = x > mtnPeakShift ? Math.max(gauss, targetH * 0.72) : gauss;
        const rampIn = x < -10 ? (x + 15) / 5 : 1;
        corridorH = backPlateau * rampIn;
      }
    }

    // Smooth mask: 0 inside centerline approach corridor (|z| <= 45), 1 outside (|z| >= 110)
    const corridorMask = Math.min(1, Math.max(0, (Math.abs(z) - 45) / 65));

    // Surrounding canyon/mountain relief outside the centerline approach corridor
    const outerRamp = 1 / (1 + Math.exp(-(x + 40) * 0.028));
    const rampAtZero = 1 / (1 + Math.exp(-40 * 0.028));
    const gorgeWall = isGorge ? Math.pow(Math.min(1, Math.abs(z) / 480), 1.55) * targetH * 0.9 : 0;
    const noise =
      Math.sin(x * 0.008 + z * 0.006) * 0.45 +
      Math.cos(x * 0.019 - z * 0.014) * 0.3 +
      Math.sin(z * 0.032) * 0.25;

    let outerH = (outerRamp / rampAtZero) * targetH + gorgeWall + noise * (targetH * 0.24) * outerRamp;
    if (x < -300) {
      outerH *= Math.max(0, 1 - (-300 - x) / 600);
    }
    outerH = Math.max(0, outerH);

    let h = corridorH * (1 - corridorMask) + outerH * corridorMask;
    // Also ensure centerline x < -15 stays flat near y = 0 inside |z| < 45
    if (x < -15 && corridorMask === 0) {
      h = 0;
    }
    h = Math.max(0, h);
    pos.setY(i, h);

    // Elevation shading (forest -> slate rock -> snow cap)
    const frac = h / Math.max(1, targetH * 1.15);
    if (frac < 0.38) {
      tmpColor.copy(cValley).lerp(cRock, frac / 0.38);
    } else if (frac < 0.78) {
      tmpColor.copy(cRock);
    } else {
      tmpColor.copy(cRock).lerp(cSnow, Math.min(1, (frac - 0.78) / 0.35));
    }
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.05,
    flatShading: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  group.add(mesh);
  disposables.push(geo, mat);
}

/**
 * Main entry point to build the complete 3D environment for a crash scenario.
 */
export function buildEnvironment(scene, crash) {
  const group = new THREE.Group();
  const disposables = [];
  const weather = crash.weather || {};
  const kinematics = crash.kinematics || {};
  const obstacle = kinematics.obstacle || { type: 'concrete-berm', heightM: 4, widthM: 40, depthM: 12 };
  const timeOfDay = weather.timeOfDay || 'day';

  // 1. Sky Dome & Exponential Fog
  const sky = createSkyDome(timeOfDay);
  group.add(sky.mesh);
  disposables.push(sky.mesh.geometry, sky.mesh.material);

  const visM = Math.max(350, weather.visibilityM || 10000);
  // Map visibility (e.g., 400m -> 0.0028, 10000m -> 0.00018) so distant horizon blends nicely without obscuring nearby plane
  const fogDensity = Math.min(0.0028, 1.35 / visM);
  scene.fog = new THREE.FogExp2(sky.horizonColor.getHex(), fogDensity);
  scene.background = sky.horizonColor.clone();

  // 2. Lighting (Hemisphere + Directional Sun/Moon with Shadows)
  const hemiIntensity = timeOfDay === 'night' ? 0.45 : timeOfDay === 'dusk' ? 0.7 : 0.95;
  const hemiLight = new THREE.HemisphereLight(
    timeOfDay === 'night' ? '#334155' : '#e0f2fe',
    timeOfDay === 'night' ? '#0f172a' : '#334155',
    hemiIntensity
  );
  group.add(hemiLight);

  const sunIntensity = timeOfDay === 'night' ? 0.75 : timeOfDay === 'dusk' ? 1.55 : 2.1;
  const sunLight = new THREE.DirectionalLight(sky.sunColor, sunIntensity);
  sunLight.position.set(-180, timeOfDay === 'dusk' ? 90 : 280, 160);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.width = 2048;
  sunLight.shadow.mapSize.height = 2048;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 1600;
  const d = 260;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0005;
  group.add(sunLight);
  group.add(sunLight.target);

  // 3. Soft Volumetric-Style Cloud Deck (at altitude for depth & speed cues)
  const cloudGroup = new THREE.Group();
  const cloudGeo = new THREE.SphereGeometry(1, 10, 8);
  const cloudMat = new THREE.MeshStandardMaterial({
    color: timeOfDay === 'night' ? '#1e293b' : timeOfDay === 'dusk' ? '#cbd5e1' : '#ffffff',
    transparent: true,
    opacity: timeOfDay === 'night' ? 0.25 : 0.45,
    roughness: 1.0,
    depthWrite: false,
  });
  const cloudAlt = Math.max(220, (kinematics.initialAltitudeM || 100) + 180);
  for (let i = 0; i < 64; i++) {
    const puff = new THREE.Mesh(cloudGeo, cloudMat);
    const px = -3400 + ((i * 257) % 6800);
    const pz = -2300 + ((i * 491) % 4600);
    if (Math.abs(pz) < 130) continue; // Keep flight path clear
    puff.position.set(px, cloudAlt + (i % 5) * 35, pz);
    puff.scale.set(95 + (i % 4) * 45, 16 + (i % 3) * 8, 65 + (i % 5) * 30);
    cloudGroup.add(puff);
  }
  group.add(cloudGroup);
  disposables.push(cloudGeo, cloudMat);

  // 4. Scenario-Specific Ground & Obstacle Construction
  let dynamicObstacleObj = null;
  let waterMesh = null;
  let waterBasePositions = null;
  let heliRotor = null;
  let fireTruckBars = null;

  const obsType = obstacle.type || 'concrete-berm';

  if (obsType === 'concrete-berm') {
    // Runway ending just ahead of berm at x = -20, berm centered at x = 0, plus downrange recovery strip
    addRunwayAndAirportBase(group, disposables, timeOfDay, -20, true);

    const bermW = Math.max(28, obstacle.widthM || 44);
    const bermH = Math.max(2.5, obstacle.heightM || 4.0);
    const bermD = Math.max(8, obstacle.depthM || 14);

    // Concrete sloped earth/concrete embankment
    const bermGeo = new THREE.BoxGeometry(bermD, bermH, bermW);
    const bermMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.85, metalness: 0.05 });
    const berm = new THREE.Mesh(bermGeo, bermMat);
    berm.position.set(0, bermH * 0.5, 0);
    berm.castShadow = true;
    berm.receiveShadow = true;
    group.add(berm);

    // Hazard yellow/black chevron strip on face (-X)
    const hazardGeo = new THREE.BoxGeometry(0.25, bermH * 0.35, bermW * 0.96);
    const hazardMat = new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.6 });
    const hazard = new THREE.Mesh(hazardGeo, hazardMat);
    hazard.position.set(-bermD * 0.5 - 0.1, bermH * 0.72, 0);
    group.add(hazard);

    // ILS Localizer Antenna Array atop the concrete berm
    const barGeo = new THREE.BoxGeometry(0.6, 0.6, bermW * 0.78);
    const redWhiteMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.5 });
    const antBar = new THREE.Mesh(barGeo, redWhiteMat);
    antBar.position.set(0, bermH + 2.2, 0);
    group.add(antBar);

    const mastGeo = new THREE.CylinderGeometry(0.14, 0.18, 2.5, 8);
    const mastMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.4 });
    for (let z = -bermW * 0.35; z <= bermW * 0.35; z += bermW * 0.14) {
      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(0, bermH + 1.25, z);
      group.add(mast);
    }
    // Red obstruction beacons atop localizer
    const obsLightGeo = new THREE.SphereGeometry(0.35, 8, 8);
    const obsLightMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });
    for (const z of [-bermW * 0.36, 0, bermW * 0.36]) {
      const l = new THREE.Mesh(obsLightGeo, obsLightMat);
      l.position.set(0, bermH + 2.8, z);
      group.add(l);
    }

    disposables.push(bermGeo, bermMat, hazardGeo, hazardMat, barGeo, redWhiteMat, mastGeo, mastMat, obsLightGeo, obsLightMat);
  } else if (obsType === 'aircraft-runway') {
    addRunwayAndAirportBase(group, disposables, timeOfDay, 3500);

    // Second aircraft on runway (e.g., Coast Guard Dash 8 turboprop or narrowbody)
    const isTurboprop = /dash|atr|turboprop|coast guard|dhc/i.test(obstacle.label || '');
    const secondSpec = {
      type: isTurboprop ? 'turboprop-highwing' : 'narrowbody-twin',
      lengthM: obstacle.depthM || (isTurboprop ? 25.7 : 37.5),
      wingspanM: obstacle.widthM || (isTurboprop ? 27.4 : 35.8),
      heightM: obstacle.heightM || 8.4,
      fuselageDiameterM: isTurboprop ? 2.7 : 3.7,
      gearDown: true,
      livery: { primary: '#f8fafc', accent: '#ea580c', tail: '#dc2626' },
    };
    const otherPlane = createAircraftMesh(secondSpec, { retroCount: 0, ventralCount: 0, lateralCount: 0 });
    otherPlane.setThrustersVisible(false);
    otherPlane.group.position.set(0, secondSpec.fuselageDiameterM * 0.5 + 1.4, 0);
    group.add(otherPlane.group);
    dynamicObstacleObj = otherPlane;
  } else if (obsType === 'aircraft-midair') {
    // Extended ground / river / city lights below for spatial orientation across 60s flights
    const groundGeo = new THREE.PlaneGeometry(14000, 10000);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      color: timeOfDay === 'night' ? '#0a0f1c' : '#1f3622',
      roughness: 0.95,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.receiveShadow = true;
    group.add(ground);
    disposables.push(groundGeo, groundMat);

    // River / coastline strip near x = 0 for Potomac / midair depth
    const riverGeo = new THREE.PlaneGeometry(520, 10000);
    riverGeo.rotateX(-Math.PI / 2);
    const riverMat = new THREE.MeshStandardMaterial({
      color: timeOfDay === 'night' ? '#0c1e35' : '#1d4ed8',
      roughness: 0.25,
      metalness: 0.6,
    });
    const river = new THREE.Mesh(riverGeo, riverMat);
    river.position.set(0, 0.2, 0);
    group.add(river);
    disposables.push(riverGeo, riverMat);

    // Downrange emergency runway strip at x = 750..3500 for mid-air survivors descending to land
    const downRwyGeo = new THREE.PlaneGeometry(2750, 46);
    downRwyGeo.rotateX(-Math.PI / 2);
    const downRwyMat = new THREE.MeshStandardMaterial({ color: '#1e2229', roughness: 0.8 });
    const downRwy = new THREE.Mesh(downRwyGeo, downRwyMat);
    downRwy.position.set(2125, 0.25, 0);
    downRwy.receiveShadow = true;
    group.add(downRwy);
    disposables.push(downRwyGeo, downRwyMat);

    const isHeli = /heli|black hawk|uh-60|chopper/i.test(obstacle.label || '');
    if (isHeli) {
      const heli = createHelicopterMesh();
      group.add(heli.group);
      dynamicObstacleObj = { group: heli.group, updateAnimation(dt) { heli.mainRotor.rotation.y += dt * 22; }, dispose() {} };
      heliRotor = heli.mainRotor;
    } else {
      const otherSpec = {
        type: 'narrowbody-twin',
        lengthM: obstacle.depthM || 36,
        wingspanM: obstacle.widthM || 34,
        heightM: obstacle.heightM || 11,
        fuselageDiameterM: 3.6,
        gearDown: false,
        livery: { primary: '#e2e8f0', accent: '#2563eb', tail: '#1e40af' },
      };
      const otherPlane = createAircraftMesh(otherSpec, { retroCount: 0, ventralCount: 0, lateralCount: 0 });
      otherPlane.setThrustersVisible(false);
      group.add(otherPlane.group);
      dynamicObstacleObj = otherPlane;
    }
  } else if (obsType === 'firetruck') {
    addRunwayAndAirportBase(group, disposables, timeOfDay, 3500);
    const truck = createFireTruckMesh();
    group.add(truck.group);
    fireTruckBars = truck;
    dynamicObstacleObj = { group: truck.group, updateAnimation() {}, dispose() {} };
  } else if (obsType === 'mountain' || obsType === 'gorge-slope') {
    buildTerrainMesh(group, disposables, obstacle, timeOfDay, obsType === 'gorge-slope');
  } else if (obsType === 'water') {
    // Animated ocean / river surface at y = 0 covering [-7000..+7000, -5000..+5000]
    const waterGeo = new THREE.PlaneGeometry(14000, 10000, 110, 90);
    waterGeo.rotateX(-Math.PI / 2);
    waterBasePositions = new Float32Array(waterGeo.attributes.position.array);
    const waterMat = new THREE.MeshStandardMaterial({
      color: timeOfDay === 'night' ? '#082032' : timeOfDay === 'dusk' ? '#0c4a6e' : '#0284c7',
      roughness: 0.2,
      metalness: 0.72,
    });
    waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.receiveShadow = true;
    group.add(waterMesh);
    disposables.push(waterGeo, waterMat);

    // Runway / shore approach pier at x < -140 so coastal crashes have unmistakable runway reference
    const pierGeo = new THREE.BoxGeometry(3060, 2.5, 48);
    const pierMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.85 });
    const pier = new THREE.Mesh(pierGeo, pierMat);
    pier.position.set(-1670, 0.8, 0);
    group.add(pier);
    disposables.push(pierGeo, pierMat);
  } else {
    // 'urban-buildings' or 'ground-impact'
    addRunwayAndAirportBase(group, disposables, timeOfDay, -280, true);

    if (obsType === 'urban-buildings') {
      const bldgH = Math.max(12, obstacle.heightM || 24);
      const bldgMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.7, metalness: 0.2 });
      const winLitMat = new THREE.MeshStandardMaterial({
        color: '#fef08a',
        emissive: '#f59e0b',
        emissiveIntensity: timeOfDay === 'day' ? 0.1 : 0.85,
      });

      // Primary target building cluster at x = 0, z = 0 plus surrounding city block
      for (let i = 0; i < 28; i++) {
        const isPrimary = i === 0;
        const bx = isPrimary ? 0 : 10 + ((i * 37) % 240);
        const bz = isPrimary ? 0 : ((i % 2 === 0 ? 1 : -1) * (25 + ((i * 53) % 180)));
        const bw = isPrimary ? (obstacle.depthM || 26) : 16 + (i % 4) * 7;
        const bd = isPrimary ? (obstacle.widthM || 32) : 16 + (i % 3) * 8;
        const bh = isPrimary ? bldgH : 12 + ((i * 19) % Math.max(14, bldgH * 1.1));

        const geo = new THREE.BoxGeometry(bw, bh, bd);
        const mesh = new THREE.Mesh(geo, bldgMat);
        mesh.position.set(bx, bh * 0.5, bz);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);

        // Glowing window accent strip
        const stripGeo = new THREE.BoxGeometry(bw + 0.2, bh * 0.65, bd + 0.2);
        const strip = new THREE.Mesh(stripGeo, winLitMat);
        strip.position.set(bx, bh * 0.52, bz);
        strip.scale.set(1, 0.12, 1);
        group.add(strip);

        disposables.push(geo, stripGeo);
      }
      disposables.push(bldgMat, winLitMat);
    } else {
      // 'ground-impact' impact zone markers / rough terrain perimeter around x = 0
      const scarGeo = new THREE.CircleGeometry(32, 24);
      scarGeo.rotateX(-Math.PI / 2);
      const scarMat = new THREE.MeshStandardMaterial({ color: '#3f2e21', roughness: 0.95 });
      const scar = new THREE.Mesh(scarGeo, scarMat);
      scar.position.set(0, 0.03, 0);
      group.add(scar);
      disposables.push(scarGeo, scarMat);
    }
  }

  scene.add(group);

  let animTime = 0;

  return {
    group,
    update(t, frame, dt) {
      animTime += dt;

      // Keep sun shadow frustum centered near aircraft so crisp shadows follow the plane
      if (frame) {
        sunLight.target.position.set(frame.x, 0, frame.z);
        sunLight.position.set(frame.x - 180, timeOfDay === 'dusk' ? 95 : 280, frame.z + 160);
      }

      // Dynamic moving obstacle driven by frame.obstaclePos
      if (dynamicObstacleObj && frame && frame.obstaclePos) {
        const op = frame.obstaclePos;
        const baseOffset = obsType === 'aircraft-runway' ? 2.8 : 0;
        dynamicObstacleObj.group.position.set(op.x || 0, Math.max(baseOffset, op.y || 0), op.z || 0);
        dynamicObstacleObj.group.rotation.set(0, op.yawRad || 0, 0, 'YXZ');
        if (dynamicObstacleObj.updateAnimation) {
          dynamicObstacleObj.updateAnimation(dt, obstacle.closingSpeedMs || 35, true);
        }
      }

      // Flashing fire truck emergency lights
      if (fireTruckBars) {
        const pulse = Math.sin(animTime * 16) > 0;
        fireTruckBars.redBar.visible = pulse;
        fireTruckBars.blueBar.visible = !pulse;
      }

      // Subtle helicopter rotor spin even if obstaclePos static
      if (heliRotor) {
        heliRotor.rotation.y += dt * 22;
      }

      // Animated shimmering ocean / river waves
      if (waterMesh && waterBasePositions) {
        const pos = waterMesh.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const bx = waterBasePositions[i * 3];
          const bz = waterBasePositions[i * 3 + 2];
          const wave = Math.sin(bx * 0.035 + animTime * 2.2) * 0.35 + Math.cos(bz * 0.045 - animTime * 1.7) * 0.25;
          pos.setY(i, wave);
        }
        pos.needsUpdate = true;
      }
    },
    dispose() {
      scene.remove(group);
      scene.fog = null;
      if (dynamicObstacleObj && dynamicObstacleObj.dispose) {
        dynamicObstacleObj.dispose();
      }
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
    },
  };
}
