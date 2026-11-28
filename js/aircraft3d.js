import * as THREE from 'three';

/**
 * Procedural 3D Commercial Airliner & SpaceX Thruster Pod Builder.
 *
 * Coordinate convention (local aircraft space):
 *   +X = Forward (nose at +length/2, tail at -length/2)
 *   +Y = Up (dorsal fin)
 *   +Z = Starboard / Right wing (port / left wing is -Z)
 *
 * Rotation convention in world space:
 *   Euler(rollRad, yawRad, pitchRad, 'YZX') -> R_y(yaw) * R_z(pitch) * R_x(roll)
 *   Positive pitchRad = nose up (+Y)
 *   Positive rollRad  = right wing (+Z) down (-Y)
 *   Positive yawRad   = nose left (-Z)
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Creates a crisp procedural livery texture for the fuselage (windows, cheatline, doors).
 */
function createFuselageTexture(livery = {}) {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const primary = livery.primary || '#f1f5f9';
  const accent = livery.accent || '#0284c7';

  // Base paint (top/sides primary, subtle belly grey)
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, width, height);

  // In LatheGeometry (phiStart = -PI/2) rotated -90 deg around Z:
  // u = 0 & 1 is TOP (+Y), u = 0.25 is STARBOARD (+Z), u = 0.5 is BOTTOM (-Y), u = 0.75 is PORT (-Z).
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, width, height);

  // Belly darker grey strip centered at u = 0.5 (bottom -Y)
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(width * 0.36, 0, width * 0.28, height);

  // Airline accent cheatlines & cabin windows along starboard (u ~ 0.25) and port (u ~ 0.75) sides
  // Note: v=1 (nose) is canvas y=0; v=0 (tail) is canvas y=height.
  const drawSideDetails = (uCenter, topDirSign) => {
    const xCenter = uCenter * width;
    const stripeW = width * 0.028;
    ctx.fillStyle = accent;
    ctx.fillRect(xCenter - stripeW * 0.5, height * 0.14, stripeW, height * 0.74);

    // Cabin windows slightly above cheatline (toward TOP u=0 or u=1)
    const winX = xCenter + topDirSign * (width * 0.036);
    const winW = width * 0.015;
    const winH = 6;
    ctx.fillStyle = '#0f172a';
    for (let y = height * 0.24; y < height * 0.76; y += 13) {
      if (Math.abs(y - height * 0.24) < 12 || Math.abs(y - height * 0.75) < 12) continue;
      ctx.fillRect(winX - winW * 0.5, y, winW, winH);
    }

    // Forward & aft passenger doors
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 2;
    ctx.strokeRect(winX - width * 0.011, height * 0.20, width * 0.022, 18);
    ctx.strokeRect(winX - width * 0.011, height * 0.75, width * 0.022, 18);
  };

  // For starboard u=0.25, TOP (u=0) is -u direction (-1); for port u=0.75, TOP (u=1) is +u direction (+1)
  drawSideDetails(0.25, -1);
  drawSideDetails(0.75, 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Creates a swept extruded airfoil/wing shape in XZ, extruded in Y.
 */
function createSweptWingGeometry(spanHalf, rootChord, tipChord, sweepBackX, thicknessRoot, thicknessTip, sideSign) {
  // Build 2D planform in (x = chordwise, y = spanwise) then extrude thin and taper/dihedral
  const shape = new THREE.Shape();
  // Root leading edge at (rootChord * 0.45, 0), trailing edge at (-rootChord * 0.55, 0)
  const rootLE = rootChord * 0.45;
  const rootTE = -rootChord * 0.55;
  const tipLE = rootLE - sweepBackX;
  const tipTE = tipLE - tipChord;

  shape.moveTo(rootLE, 0);
  shape.lineTo(tipLE, spanHalf);
  shape.lineTo(tipTE, spanHalf);
  shape.lineTo(rootTE, 0);
  shape.closePath();

  const extrudeSettings = {
    steps: 1,
    depth: thicknessRoot,
    bevelEnabled: true,
    bevelThickness: thicknessRoot * 0.35,
    bevelSize: Math.min(0.25, tipChord * 0.08),
    bevelSegments: 2,
  };

  const geo = new THREE.ExtrudeGeometry(shape, extrudeSettings);
  // Map extruded geometry so X stays X (forward/aft), extruded Z becomes -Y (thickness), +Y becomes +Z (span)
  geo.rotateX(Math.PI / 2);
  // Center thickness around Y = 0
  geo.translate(0, thicknessRoot * 0.5, 0);

  // Taper thickness linearly toward wingtip and apply realistic airfoil camber
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const spanT = clamp(Math.abs(z) / Math.max(0.1, spanHalf), 0, 1);
    const scaleY = 1 - spanT * (1 - thicknessTip / Math.max(0.05, thicknessRoot));
    pos.setY(i, y * scaleY);
    if (sideSign < 0) {
      pos.setZ(i, -z);
    }
  }
  if (sideSign < 0) {
    // Mirroring Z flips winding; recompute normals and flip triangle winding
    const index = geo.index;
    if (index) {
      for (let i = 0; i < index.count; i += 3) {
        const b = index.getX(i + 1);
        const c = index.getX(i + 2);
        index.setX(i + 1, c);
        index.setX(i + 2, b);
      }
    } else {
      for (let i = 0; i < pos.count; i += 3) {
        const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
        const x2 = pos.getX(i + 2), y2 = pos.getY(i + 2), z2 = pos.getZ(i + 2);
        pos.setXYZ(i + 1, x2, y2, z2);
        pos.setXYZ(i + 2, x1, y1, z1);
      }
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a turbofan engine nacelle with spinning fan blades inside intake.
 */
function createTurbofanNacelle(radius, length, accentColor, isGhost, ghostMat) {
  const nacelleGroup = new THREE.Group();

  const cowlingMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#e2e8f0',
        roughness: 0.35,
        metalness: 0.45,
      });
  const lipMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#cbd5e1',
        roughness: 0.2,
        metalness: 0.85,
      });
  const darkInnerMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#0f172a',
        roughness: 0.7,
        metalness: 0.4,
      });
  const exhaustMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#334155',
        roughness: 0.4,
        metalness: 0.75,
      });

  // Outer aerodynamic barrel (Lathe profile rotated along +X)
  const pts = [
    new THREE.Vector2(radius * 0.62, -length * 0.5),
    new THREE.Vector2(radius * 0.88, -length * 0.25),
    new THREE.Vector2(radius * 1.0, length * 0.1),
    new THREE.Vector2(radius * 0.96, length * 0.42),
    new THREE.Vector2(radius * 0.85, length * 0.5),
  ];
  const barrelGeo = new THREE.LatheGeometry(pts, 20);
  barrelGeo.rotateZ(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, cowlingMat);
  barrel.castShadow = !isGhost;
  barrel.receiveShadow = !isGhost;
  nacelleGroup.add(barrel);

  // Silver intake lip ring at +length * 0.48
  const lipGeo = new THREE.TorusGeometry(radius * 0.85, radius * 0.11, 10, 22);
  lipGeo.rotateY(Math.PI / 2);
  const lip = new THREE.Mesh(lipGeo, lipMat);
  lip.position.x = length * 0.47;
  nacelleGroup.add(lip);

  // Dark intake cavity
  const cavityGeo = new THREE.CylinderGeometry(radius * 0.78, radius * 0.78, length * 0.22, 18);
  cavityGeo.rotateZ(Math.PI / 2);
  const cavity = new THREE.Mesh(cavityGeo, darkInnerMat);
  cavity.position.x = length * 0.36;
  nacelleGroup.add(cavity);

  // Spinning fan + white spiral spinner
  const fanGroup = new THREE.Group();
  fanGroup.position.x = length * 0.39;
  const spinnerGeo = new THREE.ConeGeometry(radius * 0.24, radius * 0.42, 12);
  spinnerGeo.rotateZ(-Math.PI / 2);
  const spinner = new THREE.Mesh(spinnerGeo, isGhost ? ghostMat : new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.3 }));
  spinner.position.x = radius * 0.16;
  fanGroup.add(spinner);

  if (!isGhost) {
    const bladeGeo = new THREE.BoxGeometry(0.04, radius * 0.72, radius * 0.14);
    const bladeMat = new THREE.MeshStandardMaterial({ color: '#64748b', metalness: 0.7, roughness: 0.3 });
    const numBlades = 10;
    for (let i = 0; i < numBlades; i++) {
      const angle = (i / numBlades) * Math.PI * 2;
      const blade = new THREE.Mesh(bladeGeo, bladeMat);
      blade.position.y = Math.cos(angle) * radius * 0.4;
      blade.position.z = Math.sin(angle) * radius * 0.4;
      blade.rotation.x = angle;
      blade.rotation.y = 0.35;
      fanGroup.add(blade);
    }
  }
  nacelleGroup.add(fanGroup);

  // Rear exhaust core cone
  const coneGeo = new THREE.ConeGeometry(radius * 0.45, length * 0.42, 16);
  coneGeo.rotateZ(Math.PI / 2);
  const cone = new THREE.Mesh(coneGeo, exhaustMat);
  cone.position.x = -length * 0.52;
  nacelleGroup.add(cone);

  // Subtle accent stripe on nacelle
  if (!isGhost && accentColor) {
    const bandGeo = new THREE.CylinderGeometry(radius * 1.006, radius * 1.006, length * 0.14, 20, 1, true);
    bandGeo.rotateZ(Math.PI / 2);
    const bandMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.4, side: THREE.DoubleSide });
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.x = length * 0.05;
    nacelleGroup.add(band);
  }

  return { group: nacelleGroup, spinnerGroup: fanGroup };
}

/**
 * Builds a turboprop nacelle + 6-blade spinning propeller & blur disc.
 */
function createTurbopropNacelle(radius, length, accentColor, isGhost, ghostMat) {
  const group = new THREE.Group();
  const cowlingMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.35, metalness: 0.3 });
  const darkMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.5, metalness: 0.5 });

  const bodyGeo = new THREE.CylinderGeometry(radius * 0.72, radius * 0.55, length, 14);
  bodyGeo.rotateZ(Math.PI / 2);
  const body = new THREE.Mesh(bodyGeo, cowlingMat);
  body.castShadow = !isGhost;
  group.add(body);

  // Intake scoop under spinner
  const scoopGeo = new THREE.BoxGeometry(length * 0.35, radius * 0.42, radius * 0.7);
  const scoop = new THREE.Mesh(scoopGeo, darkMat);
  scoop.position.set(length * 0.25, -radius * 0.55, 0);
  group.add(scoop);

  // Propeller hub & blades
  const propGroup = new THREE.Group();
  propGroup.position.x = length * 0.52;

  const hubGeo = new THREE.ConeGeometry(radius * 0.48, radius * 1.25, 14);
  hubGeo.rotateZ(-Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, isGhost ? ghostMat : new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.6, roughness: 0.25 }));
  hub.position.x = radius * 0.45;
  propGroup.add(hub);

  const propRadius = Math.max(1.45, radius * 3.1);
  const bladeMat = isGhost ? ghostMat : new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.4 });
  const tipMat = isGhost ? ghostMat : new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.4 });
  const numBlades = 6;
  for (let i = 0; i < numBlades; i++) {
    const angle = (i / numBlades) * Math.PI * 2;
    const holder = new THREE.Group();
    holder.rotation.x = angle;

    const bladeGeo = new THREE.BoxGeometry(0.06, propRadius * 0.86, propRadius * 0.11);
    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    blade.position.y = propRadius * 0.46;
    blade.rotation.y = 0.28;
    holder.add(blade);

    if (!isGhost) {
      const tipGeo = new THREE.BoxGeometry(0.065, propRadius * 0.14, propRadius * 0.11);
      const tip = new THREE.Mesh(tipGeo, tipMat);
      tip.position.y = propRadius * 0.93;
      tip.rotation.y = 0.28;
      holder.add(tip);
    }
    propGroup.add(holder);
  }

  let blurDisc = null;
  if (!isGhost) {
    const discGeo = new THREE.CircleGeometry(propRadius, 24);
    discGeo.rotateY(Math.PI / 2);
    const discMat = new THREE.MeshBasicMaterial({
      color: '#cbd5e1',
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    blurDisc = new THREE.Mesh(discGeo, discMat);
    propGroup.add(blurDisc);
  }

  group.add(propGroup);
  return { group, propGroup, blurDisc };
}

/**
 * Builds a sleek SpaceX thruster pod cluster (fairing + metallic nozzles + emissive throats).
 */
function createThrusterPodMesh(nozzleCount, nozzleRadius, fairingColor, nozzleDirLocal) {
  const podGroup = new THREE.Group();

  const count = clamp(Math.round(nozzleCount), 1, 6);
  const fairingMat = new THREE.MeshStandardMaterial({
    color: fairingColor || '#1e293b',
    roughness: 0.35,
    metalness: 0.5,
  });
  const bellMat = new THREE.MeshStandardMaterial({
    color: '#94a3b8',
    roughness: 0.25,
    metalness: 0.85,
    side: THREE.DoubleSide,
  });

  // Fairing body oriented roughly along nozzle direction
  const fWidth = nozzleRadius * (2.6 + (count - 1) * 1.85);
  const fLength = nozzleRadius * 5.2;
  const fHeight = nozzleRadius * 2.5;
  const fairingGeo = new THREE.BoxGeometry(fLength, fHeight, fWidth);
  const fairing = new THREE.Mesh(fairingGeo, fairingMat);
  fairing.castShadow = true;
  podGroup.add(fairing);

  // Subtle SpaceX white stripe plate on fairing
  const stripeMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.3, metalness: 0.2 });
  const stripeGeo = new THREE.BoxGeometry(fLength * 0.72, fHeight * 1.04, fWidth * 0.38);
  const stripe = new THREE.Mesh(stripeGeo, stripeMat);
  podGroup.add(stripe);

  const throats = [];
  const mounts = [];

  for (let i = 0; i < count; i++) {
    const offset = count === 1 ? 0 : (i - (count - 1) * 0.5) * (nozzleRadius * 1.9);
    const nozzleHolder = new THREE.Group();
    nozzleHolder.position.set(fLength * 0.46, 0, offset);

    // Nozzle bell pointing along +X in nozzleHolder local space
    const bellGeo = new THREE.CylinderGeometry(nozzleRadius * 0.52, nozzleRadius * 0.96, nozzleRadius * 1.8, 12, 1, true);
    bellGeo.rotateZ(-Math.PI / 2);
    const bell = new THREE.Mesh(bellGeo, bellMat);
    bell.position.x = nozzleRadius * 0.7;
    nozzleHolder.add(bell);

    // Glowing inner throat disc
    const throatGeo = new THREE.CircleGeometry(nozzleRadius * 0.74, 12);
    throatGeo.rotateY(Math.PI / 2);
    const throatMat = new THREE.MeshStandardMaterial({
      color: '#0f172a',
      emissive: new THREE.Color('#ff7b29'),
      emissiveIntensity: 0.0,
      roughness: 0.4,
      side: THREE.DoubleSide,
    });
    const throat = new THREE.Mesh(throatGeo, throatMat);
    throat.position.x = nozzleRadius * 1.45;
    nozzleHolder.add(throat);
    throats.push(throatMat);

    // Exhaust anchor point at nozzle exit plane
    const exitAnchor = new THREE.Object3D();
    exitAnchor.position.set(nozzleRadius * 1.55, 0, 0);
    nozzleHolder.add(exitAnchor);
    mounts.push(exitAnchor);

    podGroup.add(nozzleHolder);
  }

  // Rotate entire pod so its +X nozzle axis points along nozzleDirLocal
  const targetDir = nozzleDirLocal.clone().normalize();
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), targetDir);
  podGroup.quaternion.copy(quat);

  return { group: podGroup, throats, mounts };
}

/**
 * Main builder for the 3D aircraft rig.
 */
export function createAircraftMesh(aircraftSpec = {}, options = {}) {
  const isGhost = Boolean(options.isGhost);
  const length = aircraftSpec.lengthM || 38;
  const wingspan = aircraftSpec.wingspanM || 35;
  const fusDiam = aircraftSpec.fuselageDiameterM || 3.76;
  const height = aircraftSpec.heightM || 12.5;
  const type = aircraftSpec.type || 'narrowbody-twin';
  const livery = aircraftSpec.livery || { primary: '#f8fafc', accent: '#0284c7', tail: '#0369a1' };
  const gearDown = options.forceGearDown !== undefined ? options.forceGearDown : Boolean(aircraftSpec.gearDown);

  const retroCount = options.retroCount ?? 6;
  const ventralCount = options.ventralCount ?? 4;
  const lateralCount = options.lateralCount ?? 2;

  const root = new THREE.Group();
  const disposables = [];

  const ghostMat = isGhost
    ? new THREE.MeshBasicMaterial({
        color: '#ef4444',
        transparent: true,
        opacity: 0.26,
        wireframe: false,
        depthWrite: false,
      })
    : null;
  const ghostWireMat = isGhost
    ? new THREE.MeshBasicMaterial({
        color: '#fca5a5',
        transparent: true,
        opacity: 0.35,
        wireframe: true,
        depthWrite: false,
      })
    : null;
  if (ghostMat) disposables.push(ghostMat);
  if (ghostWireMat) disposables.push(ghostWireMat);

  const fusRadius = fusDiam * 0.5;
  const halfLen = length * 0.5;

  // 1. FUSELAGE (LatheGeometry along +X with evenly spaced cabin points for clean UV windows)
  const profile = [
    new THREE.Vector2(0.01, -halfLen),
    new THREE.Vector2(fusRadius * 0.24, -halfLen * 0.90),
    new THREE.Vector2(fusRadius * 0.62, -halfLen * 0.68),
    new THREE.Vector2(fusRadius * 0.92, -halfLen * 0.48),
    new THREE.Vector2(fusRadius, -halfLen * 0.30),
    new THREE.Vector2(fusRadius, -halfLen * 0.10),
    new THREE.Vector2(fusRadius, halfLen * 0.12),
    new THREE.Vector2(fusRadius, halfLen * 0.34),
    new THREE.Vector2(fusRadius, halfLen * 0.56),
    new THREE.Vector2(fusRadius * 0.92, halfLen * 0.72),
    new THREE.Vector2(fusRadius * 0.68, halfLen * 0.85),
    new THREE.Vector2(fusRadius * 0.34, halfLen * 0.95),
    new THREE.Vector2(0.01, halfLen),
  ];
  const fusGeo = new THREE.LatheGeometry(profile, 28, -Math.PI / 2, Math.PI * 2);
  fusGeo.rotateZ(-Math.PI / 2);
  disposables.push(fusGeo);

  let fusMat;
  if (isGhost) {
    fusMat = ghostMat;
  } else {
    const fusTex = createFuselageTexture(livery);
    disposables.push(fusTex);
    fusMat = new THREE.MeshStandardMaterial({
      map: fusTex,
      roughness: 0.32,
      metalness: 0.22,
    });
    disposables.push(fusMat);
  }
  const fusMesh = new THREE.Mesh(fusGeo, fusMat);
  fusMesh.castShadow = !isGhost;
  fusMesh.receiveShadow = !isGhost;
  root.add(fusMesh);

  if (isGhost) {
    const wireOverlay = new THREE.Mesh(fusGeo, ghostWireMat);
    root.add(wireOverlay);
  }

  // Cockpit Windshield Wrap (upper hemisphere around +Y when rotated -PI/2 around Z)
  if (!isGhost) {
    const glassGeo = new THREE.CylinderGeometry(
      fusRadius * 0.54,
      fusRadius * 0.76,
      length * 0.052,
      16,
      1,
      false,
      -Math.PI * 0.88,
      Math.PI * 0.76
    );
    glassGeo.rotateZ(-Math.PI / 2);
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#090d16',
      roughness: 0.08,
      metalness: 0.92,
      emissive: '#0f172a',
      emissiveIntensity: 0.25,
    });
    const windshield = new THREE.Mesh(glassGeo, glassMat);
    windshield.position.set(halfLen * 0.83, fusRadius * 0.14, 0);
    root.add(windshield);
    disposables.push(glassGeo, glassMat);
  }

  // Shared wing & tail materials
  const wingMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#e2e8f0',
        roughness: 0.38,
        metalness: 0.32,
      });
  const tailMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: livery.tail || livery.accent || '#0369a1',
        roughness: 0.36,
        metalness: 0.22,
      });
  const darkMetalMat = isGhost
    ? ghostMat
    : new THREE.MeshStandardMaterial({
        color: '#334155',
        roughness: 0.5,
        metalness: 0.7,
      });
  if (!isGhost) disposables.push(wingMat, tailMat, darkMetalMat);

  // 2. WINGS (variant-aware placement, sweep, dihedral)
  const isHighWing = type === 'turboprop-highwing' || type === 'quad-highwing';
  const isTurboprop = type === 'turboprop-highwing';
  const isRearTwin = type === 'rear-twin';
  const isWidebody = type === 'widebody-twin';

  const spanHalf = wingspan * 0.5 - fusRadius * 0.45;
  const wingRootY = isHighWing ? fusRadius * 0.78 : -fusRadius * 0.38;
  const wingRootX = isRearTwin ? -length * 0.04 : length * 0.04;
  const rootChord = isWidebody ? length * 0.20 : isTurboprop ? length * 0.13 : length * 0.16;
  const tipChord = rootChord * (isTurboprop ? 0.48 : 0.28);
  const sweepBack = isTurboprop ? wingspan * 0.04 : wingspan * 0.24;
  const dihedral = isHighWing ? -0.025 : 0.085;

  const wingMeshes = [];
  for (const side of [-1, 1]) {
    const wingGeo = createSweptWingGeometry(
      spanHalf,
      rootChord,
      tipChord,
      sweepBack,
      fusRadius * 0.24,
      fusRadius * 0.08,
      side
    );
    disposables.push(wingGeo);
    const wing = new THREE.Mesh(wingGeo, wingMat);
    wing.position.set(wingRootX, wingRootY, side * fusRadius * 0.45);
    wing.rotation.x = -side * dihedral; // positive dihedral lifts tips (+Y)
    wing.castShadow = !isGhost;
    wing.receiveShadow = !isGhost;
    root.add(wing);
    wingMeshes.push(wing);

    // Winglets on modern commercial jets
    if (!isTurboprop && !isGhost) {
      const wingletH = Math.max(1.2, wingspan * 0.055);
      const wingletGeo = new THREE.BoxGeometry(tipChord * 0.75, wingletH, 0.14);
      const winglet = new THREE.Mesh(wingletGeo, tailMat);
      const tipX = wingRootX + rootChord * 0.45 - sweepBack - tipChord * 0.5;
      const tipY = wingRootY + Math.sin(dihedral) * spanHalf + wingletH * 0.42;
      const tipZ = side * (fusRadius * 0.45 + Math.cos(dihedral) * spanHalf);
      winglet.position.set(tipX, tipY, tipZ);
      winglet.rotation.z = 0.32;
      winglet.rotation.x = side * 0.18;
      root.add(winglet);
      disposables.push(wingletGeo);
    }

    // Flap track canoes under swept wings
    if (!isGhost && !isTurboprop) {
      for (const frac of [0.28, 0.52, 0.74]) {
        const canoeGeo = new THREE.ConeGeometry(fusRadius * 0.08, rootChord * 0.38, 8);
        canoeGeo.rotateZ(Math.PI / 2);
        const canoe = new THREE.Mesh(canoeGeo, wingMat);
        const cz = side * (fusRadius * 0.45 + spanHalf * frac);
        const cy = wingRootY + Math.sin(dihedral) * spanHalf * frac - fusRadius * 0.11;
        const cx = wingRootX - sweepBack * frac - rootChord * (0.42 - 0.15 * frac);
        canoe.position.set(cx, cy, cz);
        root.add(canoe);
        disposables.push(canoeGeo);
      }
    }
  }

  // 3. EMPENNAGE (Vertical & Horizontal Stabilizers)
  const vTailH = Math.max(3.4, height - fusRadius * 2.0);
  const vTailRootC = length * (isWidebody ? 0.16 : 0.14);
  const vTailTipC = vTailRootC * 0.44;
  const vTailSweep = vTailH * 0.65;

  const vShape = new THREE.Shape();
  vShape.moveTo(vTailRootC * 0.5, 0);
  vShape.lineTo(vTailRootC * 0.5 - vTailSweep, vTailH);
  vShape.lineTo(vTailRootC * 0.5 - vTailSweep - vTailTipC, vTailH);
  vShape.lineTo(-vTailRootC * 0.5, 0);
  vShape.closePath();

  const vGeo = new THREE.ExtrudeGeometry(vShape, {
    steps: 1,
    depth: fusRadius * 0.14,
    bevelEnabled: true,
    bevelThickness: fusRadius * 0.04,
    bevelSize: 0.1,
    bevelSegments: 1,
  });
  vGeo.translate(0, 0, -fusRadius * 0.07);
  disposables.push(vGeo);

  const vTail = new THREE.Mesh(vGeo, tailMat);
  vTail.position.set(-halfLen * 0.80, fusRadius * 0.55, 0);
  vTail.castShadow = !isGhost;
  root.add(vTail);

  // Horizontal stabilizers (T-tail for rear-twin & turboprop, low-tail otherwise)
  const isTTail = isRearTwin || isTurboprop;
  const hSpanHalf = wingspan * 0.175;
  const hRootC = length * 0.095;
  const hTipC = hRootC * 0.42;
  const hRootX = isTTail ? -halfLen * 0.80 - vTailSweep * 0.92 : -halfLen * 0.86;
  const hRootY = isTTail ? fusRadius * 0.55 + vTailH * 0.94 : fusRadius * 0.25;

  for (const side of [-1, 1]) {
    const hGeo = createSweptWingGeometry(
      hSpanHalf,
      hRootC,
      hTipC,
      hSpanHalf * 0.52,
      fusRadius * 0.11,
      fusRadius * 0.05,
      side
    );
    disposables.push(hGeo);
    const hStab = new THREE.Mesh(hGeo, wingMat);
    hStab.position.set(hRootX, hRootY, side * fusRadius * 0.15);
    hStab.rotation.x = isTTail ? 0 : -side * 0.07;
    hStab.castShadow = !isGhost;
    root.add(hStab);
  }

  // 4. ENGINES / NACELLES (variant-specific)
  const spinners = [];
  const propellers = [];

  if (isTurboprop) {
    const nacRadius = fusRadius * 0.34;
    const nacLen = length * 0.17;
    for (const side of [-1, 1]) {
      const propObj = createTurbopropNacelle(nacRadius, nacLen, livery.accent, isGhost, ghostMat);
      const ez = side * (fusRadius + wingspan * 0.16);
      const ey = wingRootY - fusRadius * 0.12;
      const ex = wingRootX + rootChord * 0.42;
      propObj.group.position.set(ex, ey, ez);
      root.add(propObj.group);
      propellers.push(propObj);
    }
  } else if (isRearTwin) {
    const nacRadius = fusRadius * 0.40;
    const nacLen = length * 0.15;
    for (const side of [-1, 1]) {
      const nac = createTurbofanNacelle(nacRadius, nacLen, livery.accent, isGhost, ghostMat);
      nac.group.position.set(-halfLen * 0.58, fusRadius * 0.32, side * (fusRadius + nacRadius * 1.15));
      root.add(nac.group);
      spinners.push(nac.spinnerGroup);

      if (!isGhost) {
        const pylonGeo = new THREE.BoxGeometry(nacLen * 0.55, fusRadius * 0.22, nacRadius * 1.1);
        const pylon = new THREE.Mesh(pylonGeo, wingMat);
        pylon.position.set(-halfLen * 0.58, fusRadius * 0.28, side * (fusRadius + nacRadius * 0.55));
        root.add(pylon);
        disposables.push(pylonGeo);
      }
    }
  } else if (type === 'quad-highwing') {
    const nacRadius = fusRadius * 0.30;
    const nacLen = length * 0.12;
    for (const side of [-1, 1]) {
      for (const frac of [0.27, 0.52]) {
        const nac = createTurbofanNacelle(nacRadius, nacLen, livery.accent, isGhost, ghostMat);
        const ez = side * (fusRadius * 0.45 + spanHalf * frac);
        const ey = wingRootY + Math.sin(dihedral) * spanHalf * frac - nacRadius * 1.15;
        const ex = wingRootX - sweepBack * frac + rootChord * 0.22;
        nac.group.position.set(ex, ey, ez);
        root.add(nac.group);
        spinners.push(nac.spinnerGroup);
      }
    }
  } else {
    // narrowbody-twin / widebody-twin underwing turbofans
    const nacRadius = fusRadius * (isWidebody ? 0.54 : 0.48);
    const nacLen = length * (isWidebody ? 0.135 : 0.125);
    const frac = 0.31;
    for (const side of [-1, 1]) {
      const nac = createTurbofanNacelle(nacRadius, nacLen, livery.accent, isGhost, ghostMat);
      const ez = side * (fusRadius * 0.45 + spanHalf * frac);
      const ey = wingRootY + Math.sin(dihedral) * spanHalf * frac - nacRadius * 1.15;
      const ex = wingRootX - sweepBack * frac + rootChord * 0.34;
      nac.group.position.set(ex, ey, ez);
      root.add(nac.group);
      spinners.push(nac.spinnerGroup);

      if (!isGhost) {
        const pylonGeo = new THREE.BoxGeometry(nacLen * 0.65, nacRadius * 0.85, nacRadius * 0.24);
        const pylon = new THREE.Mesh(pylonGeo, wingMat);
        pylon.position.set(ex - nacLen * 0.12, ey + nacRadius * 0.72, ez);
        root.add(pylon);
        disposables.push(pylonGeo);
      }
    }
  }

  // 5. LANDING GEAR (when gearDown is true)
  if (gearDown) {
    const gearGroup = new THREE.Group();
    const strutMat = isGhost ? ghostMat : darkMetalMat;
    const tireMat = isGhost
      ? ghostMat
      : new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.85, metalness: 0.1 });
    if (!isGhost) disposables.push(tireMat);

    const gearDrop = Math.max(1.2, fusDiam * 0.42);
    const wheelRadius = Math.max(0.42, fusDiam * 0.14);

    // Nose gear
    const noseX = halfLen * 0.68;
    const noseStrutGeo = new THREE.CylinderGeometry(0.09, 0.08, gearDrop, 8);
    const noseStrut = new THREE.Mesh(noseStrutGeo, strutMat);
    noseStrut.position.set(noseX, -fusRadius - gearDrop * 0.45, 0);
    gearGroup.add(noseStrut);
    disposables.push(noseStrutGeo);

    for (const wSide of [-1, 1]) {
      const tireGeo = new THREE.CylinderGeometry(wheelRadius * 0.72, wheelRadius * 0.72, 0.24, 14);
      tireGeo.rotateX(Math.PI / 2);
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.position.set(noseX, -fusRadius - gearDrop + wheelRadius * 0.72, wSide * 0.22);
      gearGroup.add(tire);
      disposables.push(tireGeo);
    }

    // Main landing gear (port & starboard)
    const mainX = wingRootX - rootChord * 0.18;
    const mainZ = Math.max(fusRadius * 1.1, wingspan * 0.11);
    for (const side of [-1, 1]) {
      const mStrutGeo = new THREE.CylinderGeometry(0.13, 0.11, gearDrop + (isHighWing ? fusRadius * 0.6 : 0), 8);
      const mStrut = new THREE.Mesh(mStrutGeo, strutMat);
      mStrut.position.set(mainX, -fusRadius - gearDrop * 0.42, side * mainZ);
      gearGroup.add(mStrut);
      disposables.push(mStrutGeo);

      const axleOffsets = isWidebody ? [-0.6, 0.6] : [0];
      for (const ax of axleOffsets) {
        for (const wSide of [-1, 1]) {
          const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.34, 16);
          tireGeo.rotateX(Math.PI / 2);
          const tire = new THREE.Mesh(tireGeo, tireMat);
          tire.position.set(mainX + ax, -fusRadius - gearDrop + wheelRadius, side * mainZ + wSide * 0.34);
          gearGroup.add(tire);
          disposables.push(tireGeo);
        }
      }
    }
    root.add(gearGroup);
  }

  // 6. NAVIGATION STROBES & BEACONS (Non-ghost only)
  const strobes = [];
  if (!isGhost) {
    const tipX = wingRootX + rootChord * 0.45 - sweepBack - tipChord * 0.5;
    const tipY = wingRootY + Math.sin(dihedral) * spanHalf;
    const tipZ = fusRadius * 0.45 + Math.cos(dihedral) * spanHalf;

    const addBeacon = (pos, color, size, phase) => {
      const mat = new THREE.MeshBasicMaterial({ color });
      const geo = new THREE.SphereGeometry(size, 8, 8);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      root.add(mesh);
      disposables.push(geo, mat);
      strobes.push({ mesh, mat, baseColor: new THREE.Color(color), phase });
    };

    // Port (-Z) red, Starboard (+Z) green, Tail (-X) white strobe, Dorsal anti-collision red
    addBeacon(new THREE.Vector3(tipX, tipY, -tipZ), '#ef4444', 0.24, 0.0);
    addBeacon(new THREE.Vector3(tipX, tipY, tipZ), '#22c55e', 0.24, 0.0);
    addBeacon(new THREE.Vector3(-halfLen * 0.96, fusRadius * 0.2, 0), '#f8fafc', 0.22, 0.35);
    addBeacon(new THREE.Vector3(0, fusRadius * 1.05, 0), '#f43f5e', 0.25, 0.7);
  }

  // 7. SPACEX EXTERIOR THRUSTER PODS (Non-ghost only)
  const thrustersGroup = new THREE.Group();
  const nozzleMounts = {
    retro: [],
    ventral: [],
    lateralPort: [],
    lateralStarboard: [],
  };
  const throatMaterials = {
    retro: [],
    ventral: [],
    lateralPort: [],
    lateralStarboard: [],
  };

  if (!isGhost) {
    const nRad = clamp(fusDiam * 0.068, 0.20, 0.42);
    const retroPerSide = Math.max(1, Math.ceil(retroCount / 2));

    // Forward Retro Pods (port & starboard shoulders, canted ~15° outward + forward)
    if (retroCount > 0) {
      const cantRad = (15 * Math.PI) / 180;
      for (const side of [-1, 1]) {
        const dir = new THREE.Vector3(Math.cos(cantRad), -0.05, side * Math.sin(cantRad)).normalize();
        const pod = createThrusterPodMesh(retroPerSide, nRad, '#1e293b', dir);
        pod.group.position.set(halfLen * 0.44, fusRadius * 0.18, side * (fusRadius * 0.98));
        thrustersGroup.add(pod.group);
        nozzleMounts.retro.push(...pod.mounts);
        throatMaterials.retro.push(...pod.throats);
      }
    }

    // Ventral Belly Pods (forward-center & aft-center under fuselage pointing -Y)
    if (ventralCount > 0) {
      const perPod = Math.max(1, Math.ceil(ventralCount / 2));
      const xPositions = [length * 0.12, -length * 0.14];
      for (const vx of xPositions) {
        const pod = createThrusterPodMesh(perPod, nRad * 0.95, '#1e293b', new THREE.Vector3(0, -1, 0));
        pod.group.position.set(vx, -fusRadius * 0.98, 0);
        thrustersGroup.add(pod.group);
        nozzleMounts.ventral.push(...pod.mounts);
        throatMaterials.ventral.push(...pod.throats);
      }
    }

    // Lateral RCS / Divert Pods (aft fuselage flanks pointing ±Z)
    if (lateralCount > 0) {
      const latPerSide = Math.max(1, Math.ceil(lateralCount / 2));
      for (const side of [-1, 1]) {
        const pod = createThrusterPodMesh(latPerSide, nRad * 0.82, '#334155', new THREE.Vector3(0, 0, side));
        pod.group.position.set(-halfLen * 0.62, -fusRadius * 0.1, side * (fusRadius * 0.94));
        thrustersGroup.add(pod.group);
        if (side < 0) {
          nozzleMounts.lateralPort.push(...pod.mounts);
          throatMaterials.lateralPort.push(...pod.throats);
        } else {
          nozzleMounts.lateralStarboard.push(...pod.mounts);
          throatMaterials.lateralStarboard.push(...pod.throats);
        }
      }
    }

    root.add(thrustersGroup);
  }

  let animTime = 0;

  return {
    group: root,
    nozzleMounts,
    dimensions: { length, wingspan, fusDiam, height },
    setThrustersVisible(visible) {
      thrustersGroup.visible = Boolean(visible);
    },
    setThrusterState({ retroThrottle = 0, ventralThrottle = 0, lateralThrottle = 0, lateralDir = 1, coreColor = '#ff9d3b' } = {}) {
      if (isGhost) return;
      const glowColor = new THREE.Color(coreColor);

      for (const mat of throatMaterials.retro) {
        mat.emissive.copy(glowColor);
        mat.emissiveIntensity = retroThrottle > 0.01 ? 1.5 + retroThrottle * 4.5 : 0;
      }
      for (const mat of throatMaterials.ventral) {
        mat.emissive.copy(glowColor);
        mat.emissiveIntensity = ventralThrottle > 0.01 ? 1.5 + ventralThrottle * 4.5 : 0;
      }
      const latMag = Math.abs(lateralThrottle);
      const fireStarboard = lateralDir >= 0;
      for (const mat of throatMaterials.lateralStarboard) {
        mat.emissive.copy(glowColor);
        mat.emissiveIntensity = latMag > 0.01 && fireStarboard ? 1.5 + latMag * 4.0 : 0;
      }
      for (const mat of throatMaterials.lateralPort) {
        mat.emissive.copy(glowColor);
        mat.emissiveIntensity = latMag > 0.01 && !fireStarboard ? 1.5 + latMag * 4.0 : 0;
      }
    },
    updateAnimation(dt, speedMs = 70, propsActive = true) {
      if (isGhost) return;
      animTime += dt;
      const spinRate = propsActive ? Math.max(8, speedMs * 0.55) : 1.5;

      for (const s of spinners) {
        s.rotation.x += dt * spinRate;
      }
      for (const p of propellers) {
        p.propGroup.rotation.x += dt * spinRate * 1.4;
        if (p.blurDisc) {
          p.blurDisc.material.opacity = propsActive ? 0.18 : 0.04;
        }
      }
      for (const st of strobes) {
        const cycle = (animTime + st.phase) % 1.2;
        const flash = cycle < 0.08 || (cycle > 0.14 && cycle < 0.21);
        st.mesh.scale.setScalar(flash ? 1.65 : 0.75);
        st.mat.color.copy(st.baseColor).multiplyScalar(flash ? 1.8 : 0.55);
      }
    },
    dispose() {
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
      root.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    },
  };
}

/**
 * Convenience builder for the translucent Ghost comparison aircraft.
 */
export function createGhostAircraftMesh(aircraftSpec) {
  return createAircraftMesh(aircraftSpec, { isGhost: true });
}
