import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  timer: THREE.Timer;
  /** Frame the given bounds, keeping the current orbit direction. */
  fitToBounds(bounds: THREE.Box3): void;
  /** A short, decaying handheld-camera kick. */
  shake(strength: number, duration: number): void;
  setAutoRotate(on: boolean): void;
  resize(): void;
  render(dt: number): void;
  dispose(): void;
}

interface StageState {
  bounds: THREE.Box3 | null;
  shakeTime: number;
  shakeDuration: number;
  shakeStrength: number;
  lastAspect: number;
  motes: THREE.Points | null;
  moteBase: Float32Array | null;
  elapsed: number;
}

const CREAM = '#f5e7da';

/**
 * A minimal "product film" set: warm paper gradient, studio reflections,
 * soft floor shadow and one gently orbiting camera.
 */
export function createStage(canvas: HTMLCanvasElement): Stage {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });

  const mobile = matchMedia('(max-width: 900px)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.75 : 2));
  renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(CREAM, 1);

  const scene = new THREE.Scene();
  scene.background = createBackdrop();
  scene.backgroundIntensity = 1;

  const camera = new THREE.PerspectiveCamera(
    30,
    (canvas.clientWidth || window.innerWidth) / (canvas.clientHeight || window.innerHeight),
    0.1,
    100,
  );
  camera.position.set(0, 0.45, 6.2);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.rotateSpeed = 0.48;
  controls.zoomSpeed = 0.65;
  controls.minPolarAngle = Math.PI * 0.19;
  controls.maxPolarAngle = Math.PI * 0.68;
  controls.minDistance = 3.6;
  controls.maxDistance = 8.8;
  controls.autoRotate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  controls.autoRotateSpeed = 0.36;
  controls.saveState();

  // ---------------------------------------------------------------- environment

  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const envMap = pmrem.fromScene(room, 0.04).texture;
  scene.environment = envMap;
  scene.environmentIntensity = 0.22;
  room.dispose();
  pmrem.dispose();

  // ---------------------------------------------------------------- lights

  const hemi = new THREE.HemisphereLight(0xfff2e5, 0x43241e, 0.55);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffe4cb, 1.5);
  key.position.set(3.6, 5.2, 4.2);
  key.castShadow = true;
  key.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  key.shadow.camera.left = -4;
  key.shadow.camera.right = 4;
  key.shadow.camera.top = 4;
  key.shadow.camera.bottom = -4;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 18;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xcfe0ff, 0.55);
  fill.position.set(-5.4, 1.2, 3.6);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffa68f, 1.1);
  rim.position.set(-1.8, 3.2, -5.2);
  scene.add(rim);

  const bounce = new THREE.PointLight(0xffd3b8, 0.8, 7, 2);
  bounce.position.set(-0.5, -1.8, 1.6);
  scene.add(bounce);

  // A fake soft contact shadow that never looks like a hard game shadow.
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(8, 64),
    new THREE.ShadowMaterial({ color: 0x4a211b, opacity: 0.22 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.28;
  floor.receiveShadow = true;
  floor.renderOrder = 0;
  scene.add(floor);

  // ---------------------------------------------------------------- motes

  const moteGeometry = new THREE.BufferGeometry();
  const moteCount = 26;
  const motePositions = new Float32Array(moteCount * 3);
  const moteBase = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 1.9 + Math.random() * 2.6;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius - 0.6;
    const y = -1 + Math.random() * 3.4;
    motePositions.set([x, y, z], i * 3);
    moteBase.set([x, y, z], i * 3);
  }
  moteGeometry.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteTexture = createMoteTexture();
  const moteMaterial = new THREE.PointsMaterial({
    color: 0xffe9d4,
    size: 0.04,
    map: moteTexture,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.42,
    alphaTest: 0.01,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const motes = new THREE.Points(moteGeometry, moteMaterial);
  motes.frustumCulled = false;
  scene.add(motes);

  const state: StageState = {
    bounds: null,
    shakeTime: 0,
    shakeDuration: 0.4,
    shakeStrength: 0,
    lastAspect: camera.aspect,
    motes,
    moteBase,
    elapsed: 0,
  };

  const timer = new THREE.Timer();
  timer.connect(document);

  function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, width < 900 ? 1.75 : 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();

    if (state.bounds && Math.abs(camera.aspect - state.lastAspect) > 0.06) {
      state.lastAspect = camera.aspect;
      fitToBounds(state.bounds);
    }
  }

  function fitToBounds(bounds: THREE.Box3): void {
    state.bounds = bounds.clone();
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());

    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const tan = Math.tan(vFov / 2);
    const fit = camera.aspect < 0.85 ? 0.88 : 0.75;
    const distanceForHeight = size.y / 2 / tan;
    const distanceForWidth = size.x / 2 / (tan * camera.aspect);
    const distance = Math.max(distanceForHeight, distanceForWidth) / fit;

    controls.target.set(center.x, center.y, center.z);
    camera.position.set(center.x, center.y + size.y * 0.08, center.z + distance);
    controls.minDistance = distance * 0.62;
    controls.maxDistance = distance * 1.45;
    controls.update();
    controls.saveState();
    state.lastAspect = camera.aspect;
  }

  function shake(strength: number, duration: number): void {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    state.shakeStrength = strength;
    state.shakeTime = duration;
    state.shakeDuration = duration;
  }

  function setAutoRotate(on: boolean): void {
    controls.autoRotate = on && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  resize();

  function render(dt: number): void {
    state.elapsed += dt;

    if (state.motes && state.moteBase) {
      const attribute = state.motes.geometry.getAttribute('position') as THREE.BufferAttribute;
      const array = attribute.array as Float32Array;
      for (let i = 0; i < array.length / 3; i += 1) {
        const base = i * 3;
        array[base] = state.moteBase[base] + Math.sin(state.elapsed * 0.17 + i * 1.7) * 0.16;
        array[base + 1] =
          state.moteBase[base + 1] + Math.sin(state.elapsed * 0.31 + i * 0.9) * 0.12;
        array[base + 2] =
          state.moteBase[base + 2] + Math.cos(state.elapsed * 0.14 + i * 2.3) * 0.16;
      }
      attribute.needsUpdate = true;
    }

    let shakeOffset: THREE.Vector3 | null = null;
    if (state.shakeTime > 0) {
      state.shakeTime = Math.max(0, state.shakeTime - dt);
      const envelope = state.shakeTime / state.shakeDuration;
      const amount = state.shakeStrength * envelope * envelope;
      const t = state.elapsed * 1000;
      shakeOffset = new THREE.Vector3(
        Math.sin(t * 0.081) * amount,
        Math.cos(t * 0.107) * amount * 0.65,
        Math.sin(t * 0.067 + 1.2) * amount * 0.5,
      );
      camera.position.add(shakeOffset);
      camera.updateMatrixWorld();
    }

    renderer.render(scene, camera);

    if (shakeOffset) {
      camera.position.sub(shakeOffset);
      camera.updateMatrixWorld();
    }
  }

  function dispose(): void {
    window.removeEventListener('resize', resize);
    window.removeEventListener('orientationchange', resize);
    controls.dispose();
    moteTexture.dispose();
    envMap.dispose();
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
    renderer.dispose();
  }

  return { renderer, scene, camera, controls, timer, fitToBounds, shake, setAutoRotate, resize, render, dispose };
}

function createMoteTexture(): THREE.CanvasTexture {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.35, 'rgba(255, 244, 230, 0.7)');
  gradient.addColorStop(1, 'rgba(255, 244, 230, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Warm, slightly out-of-focus paper backdrop. Drawn once, no network needed. */
function createBackdrop(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');

  const base = ctx.createLinearGradient(0, 0, size * 0.2, size);
  base.addColorStop(0, '#fbf2e8');
  base.addColorStop(0.4, '#f3e0cf');
  base.addColorStop(0.74, '#e8cbb7');
  base.addColorStop(1, '#dcb6a1');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  const blob = (x: number, y: number, radius: number, inner: string, outer: string) => {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };

  // A warm blush behind the fruit + cool daylight from the upper left.
  blob(size * 0.6, size * 0.48, size * 0.52, 'rgba(211, 119, 101, 0.36)', 'rgba(211, 119, 101, 0)');
  blob(size * 0.18, size * 0.14, size * 0.5, 'rgba(255, 253, 247, 0.68)', 'rgba(255, 253, 247, 0)');
  blob(size * 0.92, size * 0.82, size * 0.46, 'rgba(150, 78, 66, 0.22)', 'rgba(150, 78, 66, 0)');

  // Very soft table edge at the bottom keeps the object grounded.
  const floor = ctx.createLinearGradient(0, size * 0.68, 0, size);
  floor.addColorStop(0, 'rgba(173, 104, 86, 0)');
  floor.addColorStop(1, 'rgba(141, 74, 62, 0.18)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, size * 0.68, size, size * 0.32);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
