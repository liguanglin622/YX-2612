import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * The delivered GLB is a single baked photogrammetry mesh. To honour the
 * "Shell / Flesh" two-layer brief we use its surface as the crisp shell and
 * synthesise a slightly smaller, smooth pulp volume from the same bounds.
 */
export const SHELL_OPACITY = 0.8;
const MODEL_HEIGHT = 2.4;

export interface LitchiRig {
  group: THREE.Group;
  shellGroup: THREE.Group;
  shellMesh: THREE.Mesh;
  fleshMesh: THREE.Mesh;
  seedMesh: THREE.Mesh;
  shellMaterial: THREE.MeshPhysicalMaterial;
  fleshMaterial: THREE.MeshPhysicalMaterial;
  shellGeometry: THREE.BufferGeometry;
  fleshGeometry: THREE.BufferGeometry;
  bounds: THREE.Box3;
  usedFallback: boolean;
  dispose(): void;
}

export interface LoadProgress {
  loaded: number;
  total: number;
}

export async function loadLitchi(
  url: string,
  onProgress: (progress: LoadProgress) => void,
  maxAnisotropy = 8,
): Promise<LitchiRig> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const gltf = await loader.loadAsync(url, (event) => {
    onProgress({ loaded: event.loaded, total: event.total || 0 });
  });

  gltf.scene.updateMatrixWorld(true);
  let source: THREE.Mesh | null = null;
  gltf.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!source && mesh.isMesh && mesh.geometry) source = mesh;
  });

  if (!source) throw new Error('GLB contains no mesh');

  const mesh = source as THREE.Mesh;
  const baseMaterial = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
    | THREE.MeshStandardMaterial
    | undefined;

  // Bake the node transform into the geometry so the whole experience can work
  // in one clean local space (raycasting + local-space denting + fracture).
  const geometry = mesh.geometry.clone();
  geometry.applyMatrix4(mesh.matrixWorld);
  normalizeGeometry(geometry, MODEL_HEIGHT);

  const map = baseMaterial?.map ?? null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(maxAnisotropy, 8);
  }

  let roughnessMap = baseMaterial?.roughnessMap ?? null;
  if (roughnessMap) roughnessMap.anisotropy = Math.min(maxAnisotropy, 4);

  const shellMaterial = new THREE.MeshPhysicalMaterial({
    map,
    roughnessMap,
    normalMap: baseMaterial?.normalMap ?? null,
    color: 0xe1a094,
    roughness: 0.55,
    metalness: 0.02,
    clearcoat: 0.24,
    clearcoatRoughness: 0.36,
    sheen: 0.12,
    sheenColor: new THREE.Color(0xffb6a4),
    sheenRoughness: 0.8,
    envMapIntensity: 0.7,
    transparent: true,
    opacity: SHELL_OPACITY,
    depthWrite: true,
    side: THREE.FrontSide,
  });

  const bounds = new THREE.Box3().setFromBufferAttribute(
    geometry.getAttribute('position') as THREE.BufferAttribute,
  );
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());

  const fleshGeometry = createFleshGeometry(size, center);
  const fleshMaterial = createFleshMaterial();

  const group = new THREE.Group();
  group.name = 'Litchi';

  const shellGroup = new THREE.Group();
  shellGroup.name = 'Shell';
  const shellMesh = new THREE.Mesh(geometry, shellMaterial);
  shellMesh.name = 'Shell_Surface';
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  shellMesh.frustumCulled = false;
  shellGroup.add(shellMesh);

  const fleshMesh = new THREE.Mesh(fleshGeometry, fleshMaterial);
  fleshMesh.name = 'Flesh';
  fleshMesh.castShadow = true;
  fleshMesh.receiveShadow = true;
  fleshMesh.frustumCulled = false;

  const seedMesh = createSeedMesh(size, center);
  group.add(shellGroup, fleshMesh, seedMesh);

  const rig: LitchiRig = {
    group,
    shellGroup,
    shellMesh,
    fleshMesh,
    seedMesh,
    shellMaterial,
    fleshMaterial,
    shellGeometry: geometry,
    fleshGeometry,
    bounds,
    usedFallback: false,
    dispose() {
      geometry.dispose();
      fleshGeometry.dispose();
      seedMesh.geometry.dispose();
      (seedMesh.material as THREE.Material).dispose();
      shellMaterial.dispose();
      fleshMaterial.dispose();
      map?.dispose();
      roughnessMap?.dispose();
      roughnessMap = null;
    },
  };

  return rig;
}

/** Last-resort litchi so the interaction still works if the GLB cannot load. */
export function createFallbackLitchi(maxAnisotropy = 4): LitchiRig {
  const size = new THREE.Vector3(1.96, 2.4, 1.82);
  const center = new THREE.Vector3(0, 0, 0);

  const geometry = createFallbackShellGeometry(size, center);
  const texture = createFallbackShellTexture();
  texture.anisotropy = maxAnisotropy;
  texture.colorSpace = THREE.SRGBColorSpace;

  const shellMaterial = new THREE.MeshPhysicalMaterial({
    map: texture,
    color: 0xffffff,
    roughness: 0.5,
    metalness: 0.02,
    clearcoat: 0.5,
    clearcoatRoughness: 0.3,
    sheen: 0.4,
    sheenColor: new THREE.Color(0xffb6a4),
    transparent: true,
    opacity: SHELL_OPACITY,
    depthWrite: true,
  });

  const fleshGeometry = createFleshGeometry(size, center);
  const fleshMaterial = createFleshMaterial();

  const group = new THREE.Group();
  group.name = 'Litchi';

  const shellGroup = new THREE.Group();
  shellGroup.name = 'Shell';
  const shellMesh = new THREE.Mesh(geometry, shellMaterial);
  shellMesh.name = 'Shell_Surface';
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  shellMesh.frustumCulled = false;
  shellGroup.add(shellMesh);

  const fleshMesh = new THREE.Mesh(fleshGeometry, fleshMaterial);
  fleshMesh.name = 'Flesh';
  fleshMesh.castShadow = true;
  fleshMesh.receiveShadow = true;
  fleshMesh.frustumCulled = false;

  const seedMesh = createSeedMesh(size, center);
  group.add(shellGroup, fleshMesh, seedMesh);

  const bounds = new THREE.Box3().setFromBufferAttribute(
    geometry.getAttribute('position') as THREE.BufferAttribute,
  );

  return {
    group,
    shellGroup,
    shellMesh,
    fleshMesh,
    seedMesh,
    shellMaterial,
    fleshMaterial,
    shellGeometry: geometry,
    fleshGeometry,
    bounds,
    usedFallback: true,
    dispose() {
      geometry.dispose();
      fleshGeometry.dispose();
      seedMesh.geometry.dispose();
      (seedMesh.material as THREE.Material).dispose();
      shellMaterial.dispose();
      fleshMaterial.dispose();
      texture.dispose();
    },
  };
}

function normalizeGeometry(geometry: THREE.BufferGeometry, targetHeight: number): void {
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return;

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = targetHeight / Math.max(size.y, 0.0001);

  geometry.translate(-center.x, -center.y, -center.z);
  geometry.scale(scale, scale, scale);

  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  // Keep a stable vertex count while releasing attributes we do not render.
  for (const name of Object.keys(geometry.attributes)) {
    if (!['position', 'normal', 'uv'].includes(name)) geometry.deleteAttribute(name);
  }
  if (!geometry.getAttribute('uv')) {
    const count = position.count;
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
}

function createFleshMaterial(): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: 0xffccb8,
    roughness: 0.44,
    metalness: 0,
    transmission: 0.26,
    thickness: 0.9,
    ior: 1.38,
    attenuationColor: new THREE.Color(0xff7a62),
    attenuationDistance: 0.4,
    clearcoat: 0.32,
    clearcoatRoughness: 0.26,
    sheen: 0.35,
    sheenColor: new THREE.Color(0xffb09d),
    sheenRoughness: 0.68,
    envMapIntensity: 0.15,
    vertexColors: true,
    side: THREE.FrontSide,
  });
}

/**
 * A smooth lychee-pulp volume: icosphere, ellipsoid scaled to the shell, and a
 * tiny low-frequency wobble so it feels hand-peeled instead of mathematically
 * perfect.
 */
function createFleshGeometry(
  shellSize: THREE.Vector3,
  center: THREE.Vector3,
): THREE.BufferGeometry {
  let geometry: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 28);
  geometry.deleteAttribute('normal');
  geometry.deleteAttribute('uv');
  geometry = mergeVertices(geometry);
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const radius = new THREE.Vector3(
    (shellSize.x / 2) * 0.87,
    (shellSize.y / 2) * 0.885,
    (shellSize.z / 2) * 0.87,
  );

  for (let i = 0; i < position.count; i += 1) {
    const nx = position.getX(i);
    const ny = position.getY(i);
    const nz = position.getZ(i);

    const wobble =
      1 +
      0.034 * Math.sin(nx * 6.1 + ny * 3.4) * Math.sin(nz * 5.6 - ny * 2.2) +
      0.018 * Math.sin(nx * 12.7 + ny * 9.3 + nz * 7.1) +
      0.012 * Math.cos(ny * 15.3 - nx * 4.7) +
      0.006 * Math.sin(nx * 34 + ny * 27) * Math.sin(nz * 31 - ny * 19);

    // Small stem-end dimple, so the peeled pulp reads as fruit rather than a ball.
    const dimple = ny > 0.62 ? -0.055 * Math.pow((ny - 0.62) / 0.38, 2) : 0;

    position.setXYZ(
      i,
      center.x + nx * radius.x * wobble,
      center.y + (ny + dimple) * radius.y * wobble,
      center.z + nz * radius.z * wobble,
    );
  }

  position.needsUpdate = true;

  // Soft mottled colour variation, much cheaper than a texture and it keeps
  // the pulp from looking like a perfectly uniform plastic ball.
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const nx = position.getX(i);
    const ny = position.getY(i);
    const nz = position.getZ(i);
    const mottle =
      0.5 +
      0.5 *
        Math.sin(nx * 4.6 + ny * 3.1 + nz * 2.4) *
        Math.sin(ny * 6.8 - nz * 5.2 + 0.7);
    const lift = 0.93 + mottle * 0.07;
    colors[i * 3] = lift;
    colors[i * 3 + 1] = 0.92 + mottle * 0.08;
    colors[i * 3 + 2] = 0.9 + mottle * 0.1;
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createSeedMesh(shellSize: THREE.Vector3, center: THREE.Vector3): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(1, 32, 24);
  geometry.scale(
    (shellSize.x / 2) * 0.2,
    (shellSize.y / 2) * 0.29,
    (shellSize.z / 2) * 0.2,
  );
  const material = new THREE.MeshPhysicalMaterial({
    color: 0x4c2719,
    roughness: 0.62,
    metalness: 0,
    clearcoat: 0.25,
    clearcoatRoughness: 0.5,
  });
  const seed = new THREE.Mesh(geometry, material);
  seed.name = 'Seed';
  seed.position.set(center.x, center.y - shellSize.y * 0.06, center.z);
  seed.rotation.z = 0.22;
  seed.visible = false;
  return seed;
}

function createFallbackShellGeometry(
  size: THREE.Vector3,
  center: THREE.Vector3,
): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(1, 6);
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;

  for (let i = 0; i < position.count; i += 1) {
    const nx = position.getX(i);
    const ny = position.getY(i);
    const nz = position.getZ(i);

    const bumps =
      1 +
      0.035 * Math.sin(nx * 17 + ny * 11) * Math.sin(nz * 15 - nx * 4) +
      0.018 * Math.sin(ny * 31 + nz * 23);

    position.setXYZ(
      i,
      center.x + nx * (size.x / 2) * bumps,
      center.y + ny * (size.y / 2) * bumps,
      center.z + nz * (size.z / 2) * bumps,
    );
  }

  position.needsUpdate = true;
  const merged = mergeVertices(geometry);
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  geometry.dispose();
  return merged;
}

function createFallbackShellTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');

  const base = ctx.createLinearGradient(0, 0, size, size);
  base.addColorStop(0, '#c94747');
  base.addColorStop(0.5, '#a92b36');
  base.addColorStop(1, '#7d2029');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 900; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 2 + Math.random() * 7;
    const light = Math.random() > 0.55;
    const gradient = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
    gradient.addColorStop(0, light ? 'rgba(255, 179, 156, 0.35)' : 'rgba(84, 15, 26, 0.42)');
    gradient.addColorStop(1, 'rgba(84, 15, 26, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
