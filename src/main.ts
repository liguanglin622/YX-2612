import './style.css';
import * as THREE from 'three';
import { createStage, type Stage } from './scene';
import {
  createFallbackLitchi,
  loadLitchi,
  type LitchiRig,
  type LoadProgress,
} from './litchi';
import { FractureSystem, FRAGMENT_COUNT } from './fracture';
import { SquishSystem } from './squish';
import { ShellSqueezeSystem } from './shellSquish';
import roomBackgroundUrl from './assets/room-in-lychee.jpg';
import { AudioEngine } from './audio';
import type { HandFrame, HandTracker as HandTrackerInstance } from './handTracking';

const canvas = byId<HTMLCanvasElement>('stage');
const worldImage = byId<HTMLDivElement>('worldImage');
const loader = byId<HTMLDivElement>('loader');
const loaderBar = byId<HTMLSpanElement>('loaderBar');
const loaderPct = byId<HTMLSpanElement>('loaderPct');
const loaderStatus = byId<HTMLSpanElement>('loaderStatus');
const soundToggle = byId<HTMLButtonElement>('soundToggle');
const soundLabel = byId<HTMLSpanElement>('soundLabel');
const cameraToggle = byId<HTMLButtonElement>('cameraToggle');
const cameraLabel = byId<HTMLSpanElement>('cameraLabel');
const resetButton = byId<HTMLButtonElement>('resetButton');
const camPanel = byId<HTMLElement>('camPanel');
const camClose = byId<HTMLButtonElement>('camClose');
const camVideo = byId<HTMLVideoElement>('camVideo');
const camCanvas = byId<HTMLCanvasElement>('camCanvas');
const camBoot = byId<HTMLDivElement>('camBoot');
const camBootText = byId<HTMLElement>('camBootText');
const camStatus = byId<HTMLSpanElement>('camStatus');
const pinchFill = byId<HTMLElement>('pinchFill');
const handCursor = byId<HTMLDivElement>('handCursor');
const tapCue = byId<HTMLDivElement>('tapCue');
const hintText = byId<HTMLSpanElement>('hintText');
const toastStack = byId<HTMLDivElement>('toastStack');
const fatal = byId<HTMLDivElement>('fatal');
const fatalMsg = byId<HTMLParagraphElement>('fatalMsg');
const stepElements = Array.from(document.querySelectorAll<HTMLElement>('.step'));
const squeezeHud = byId<HTMLDivElement>('squeezeHud');
const squeezeLabel = byId<HTMLElement>('squeezeLabel');

let stage: Stage;
let rig: LitchiRig;
let fracture: FractureSystem;
let squish: SquishSystem;
let shellSqueeze: ShellSqueezeSystem;

const audio = new AudioEngine();
let handTracker: HandTrackerInstance | null = null;

let broken = false;
let mouseDragging = false;
let shellPressing = false;
let gestureShellPressing = false;
let burstTimer = 0;
let squeezeHudTimer = 0;
let squeezeHudX = 0;
let squeezeHudY = 0;
let gestureActive = false;
let hasSquished = false;
let cameraOn = false;
let cameraBusy = false;
let cameraSession = 0;
let downInfo: { x: number; y: number; time: number; ndc: THREE.Vector2 } | null = null;
let lastHoverCheck = 0;
let lastCamStatus = '';
let lastGestureGrabCheck = 0;
let lastGestureHoverCheck = 0;
let toastCount = 0;

const raycaster = new THREE.Raycaster();
const hoverNdc = new THREE.Vector2();
const effectNdc = new THREE.Vector2();
const gestureNdc = new THREE.Vector2();
const parallaxTarget = new THREE.Vector2();
const parallaxCurrent = new THREE.Vector2();
const lastSqueezePoint = new THREE.Vector3();
let hasSqueezePoint = false;

const bootStartedAt = performance.now();
const prefersReducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

boot().catch((error: unknown) => {
  console.error(error);
  fatal.hidden = false;
  fatalMsg.textContent =
    error instanceof Error ? error.message : '初始化失败，请刷新页面后重试。';
  loader.classList.add('is-hidden');
});

async function boot(): Promise<void> {
  try {
    stage = createStage(canvas);
  } catch (error) {
    console.error('WebGL unavailable', error);
    fatal.hidden = false;
    fatalMsg.textContent = '当前浏览器未能创建 WebGL 上下文。请开启硬件加速或更换现代浏览器。';
    loader.classList.add('is-hidden');
    return;
  }

  setupUI();
  setupPointerEvents();
  setupKeyboard();

  try {
    rig = await loadLitchi(
      `${import.meta.env.BASE_URL}models/litchi.glb`,
      onLoadProgress,
      stage.renderer.capabilities.getMaxAnisotropy(),
    );
  } catch (error) {
    console.error('Model failed, using procedural fallback.', error);
    rig = createFallbackLitchi(stage.renderer.capabilities.getMaxAnisotropy());
    window.setTimeout(() => {
      toast('模型加载失败，已切换到程序化荔枝。', 'error');
    }, 1100);
  }

  stage.scene.add(rig.group);

  loaderStatus.textContent = '正在切开脆壳…';
  loaderBar.style.width = '97%';
  loaderPct.textContent = '97%';
  await nextFrame();

  fracture = new FractureSystem(rig.group, rig.shellMesh, rig.shellMaterial);
  fracture.prepare(FRAGMENT_COUNT);
  // Install the shader dent only after shards have cloned the untouched material.
  shellSqueeze = new ShellSqueezeSystem(rig.shellMesh, rig.shellMaterial);
  squish = new SquishSystem(rig.fleshMesh, rig.fleshGeometry);

  stage.fitToBounds(rig.bounds);
  stage.controls.addEventListener('start', () => stage.setAutoRotate(false));
  stage.renderer.setAnimationLoop(tick);

  if (import.meta.env.DEV) {
    Object.assign(window, {
      __litchi: {
        stage,
        rig,
        fracture,
        squish,
        shellSqueeze,
        burstAt,
        resetExperience,
        audio,
        get broken() {
          return broken;
        },
        get handFrame() {
          return handTracker?.frame ?? null;
        },
        get cameraOn() {
          return cameraOn;
        },
      },
    });
  }

  loaderBar.style.width = '100%';
  loaderPct.textContent = '100%';
  loaderStatus.textContent = '准备就绪';
  await wait(Math.max(0, 950 - (performance.now() - bootStartedAt)));

  document.body.classList.add('is-ready');
  loader.classList.add('is-hidden');
  window.setTimeout(() => {
    loader.hidden = true;
  }, 900);
  updateSteps();

  // If the browser already remembers a granted camera permission (or the page
  // was opened with ?camera=1), don't make the user hunt for the button again.
  window.setTimeout(() => {
    void maybeAutoStartCamera();
  }, 900);
}

// ------------------------------------------------------------------ frame loop

function tick(now: number): void {
  stage.timer.update(now);
  const dt = Math.min(stage.timer.getDelta(), 0.05);

  updateWorldParallax(dt);
  stage.controls.update();
  fracture.update(dt);
  shellSqueeze.update(dt);
  if (shellPressing || gestureShellPressing) {
    updateSqueezeHud(squeezeHudX, squeezeHudY, shellSqueeze.amount);
  }
  squish.update(dt);

  if (handTracker?.hasCamera) {
    const frame = handTracker.update(now);
    handTracker.renderPreview();
    if (cameraOn) handleHandFrame(frame);
  }

  stage.render(dt);
}

// ------------------------------------------------------------------ UI

function setupUI(): void {
  worldImage.style.backgroundImage = `url("${roomBackgroundUrl}")`;
  document.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });
  document.addEventListener('keydown', unlockAudio, { once: true, capture: true });

  soundToggle.addEventListener('click', () => {
    void audio.unlock();
    const muted = !audio.isMuted;
    audio.setMuted(muted);
    soundToggle.classList.toggle('is-muted', muted);
    soundToggle.classList.toggle('is-on', !muted);
    soundToggle.setAttribute('aria-pressed', String(!muted));
    soundLabel.textContent = muted ? '静音' : '声音';
  });

  cameraToggle.addEventListener('click', () => {
    void audio.unlock();
    void toggleCamera();
  });

  camClose.addEventListener('click', () => stopCamera());
  resetButton.addEventListener('click', () => resetExperience());

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    toast('图形上下文丢失，请刷新页面。', 'error');
  });
}

function updateSteps(): void {
  for (const step of stepElements) {
    const key = step.dataset.step;
    step.classList.remove('is-active', 'is-done');
    if (key === 'crack') {
      if (broken) step.classList.add('is-done');
      else step.classList.add('is-active');
    } else if (key === 'squish') {
      if (broken && !hasSquished) step.classList.add('is-active');
      else if (hasSquished) step.classList.add('is-done');
    } else if (key === 'gesture') {
      if (cameraOn && broken && hasSquished) step.classList.add('is-active');
    }
  }
}

function toast(message: string, tone: 'default' | 'error' = 'default'): void {
  const element = document.createElement('div');
  toastCount += 1;
  element.id = `toast-${toastCount}`;
  element.className = tone === 'error' ? 'toast is-error' : 'toast';
  element.textContent = message;
  toastStack.appendChild(element);
  while (toastStack.children.length > 3) toastStack.firstElementChild?.remove();

  window.setTimeout(() => {
    element.classList.add('is-out');
    window.setTimeout(() => element.remove(), 420);
  }, tone === 'error' ? 5600 : 3400);
}

function setCameraStatus(text: string): void {
  if (text === lastCamStatus) return;
  lastCamStatus = text;
  camStatus.textContent = text;
}

// ------------------------------------------------------------------ pointer

function setupPointerEvents(): void {
  window.addEventListener('pointerdown', onPointerDown, { capture: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', cancelPointer);
  canvas.addEventListener('pointerleave', () => {
    if (!mouseDragging) canvas.classList.remove('is-hovering-pulp', 'is-hovering-shell');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelPointer();
  });
}

function onPointerDown(event: PointerEvent): void {
  if (event.target !== canvas) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (mouseDragging || shellPressing) return;
  void audio.unlock();

  const ndc = toNdc(event.clientX, event.clientY).clone();
  downInfo = { x: event.clientX, y: event.clientY, time: performance.now(), ndc };

  if (!broken) {
    if (gestureShellPressing) endShellGesture(false);
    if (shellSqueeze.press(ndc, stage.camera)) {
      shellPressing = true;
      rememberSqueezePoint(ndc);
      stage.controls.enabled = false;
      stage.setAutoRotate(false);
      canvas.classList.add('is-shell-squeezing');
      showSqueezeHud(event.clientX, event.clientY, shellSqueeze.amount);
      audio.playSquish(0.52);
      event.stopPropagation();
      event.preventDefault();
    }
    return;
  }
  if (gestureActive) endGesture();

  if (squish.tryGrab(ndc, stage.camera)) {
    mouseDragging = true;
    stage.controls.enabled = false;
    canvas.classList.add('is-squishing');
    canvas.classList.remove('is-hovering-pulp');
    hasSquished = true;
    updateSteps();
    audio.playSquish(0.85);
    event.stopPropagation();
    event.preventDefault();
  }
}

function onPointerMove(event: PointerEvent): void {
  updatePointerParallax(event.clientX, event.clientY);

  if (mouseDragging) {
    const ndc = toNdc(event.clientX, event.clientY);
    squish.drag(ndc, stage.camera);
    return;
  }

  if (shellPressing) {
    const ndc = toNdc(event.clientX, event.clientY);
    shellSqueeze.drag(ndc, stage.camera);
    rememberSqueezePoint(ndc);
    updateSqueezeHud(event.clientX, event.clientY, shellSqueeze.amount);
    return;
  }

  const now = performance.now();
  if (now - lastHoverCheck < 55) return;
  lastHoverCheck = now;

  if (event.clientX < 0 || event.clientY < 0) return;
  const rect = canvas.getBoundingClientRect();
  if (
    event.clientX > rect.right ||
    event.clientY > rect.bottom ||
    event.clientX < rect.left ||
    event.clientY < rect.top
  ) {
    canvas.classList.remove('is-hovering-pulp', 'is-hovering-shell');
    return;
  }

  hoverNdc.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(hoverNdc, stage.camera);

  if (broken) {
    const hit = raycaster.intersectObject(rig.fleshMesh, false);
    canvas.classList.toggle('is-hovering-pulp', hit.length > 0);
    canvas.classList.remove('is-hovering-shell');
  } else {
    const hit = raycaster.intersectObject(rig.shellMesh, false);
    canvas.classList.toggle('is-hovering-shell', hit.length > 0);
    canvas.classList.remove('is-hovering-pulp');
  }
}

function onPointerUp(event: PointerEvent): void {
  if (shellPressing) {
    const ndc = toNdc(event.clientX, event.clientY).clone();
    if (raycastShell(ndc)) rememberSqueezePoint(ndc);
    finishShellSqueeze(true);
    downInfo = null;
    return;
  }

  if (mouseDragging) {
    finishMouseDrag();
    downInfo = null;
    return;
  }

  if (downInfo && !broken && event.isPrimary) {
    const dx = event.clientX - downInfo.x;
    const dy = event.clientY - downInfo.y;
    const moved = Math.hypot(dx, dy);
    const elapsed = performance.now() - downInfo.time;

    if (moved < 8 && elapsed < 650) {
      const hit = raycastShell(downInfo.ndc);
      if (hit) burstAt(hit);
    }
  }

  downInfo = null;
}

function onPointerCancel(): void {
  cancelPointer();
}

function cancelPointer(): void {
  if (shellPressing) finishShellSqueeze(false);
  if (gestureShellPressing) endShellGesture(false);
  if (mouseDragging) finishMouseDrag();
  if (gestureActive) endGesture();
  downInfo = null;
}

function finishMouseDrag(): void {
  if (!mouseDragging) return;
  const amount = squish.dragAmount;
  squish.release();
  mouseDragging = false;
  stage.controls.enabled = true;
  canvas.classList.remove('is-squishing');
  audio.playRelease(0.35 + amount * 0.65);
  hasSquished = true;
  updateSteps();
}

function toNdc(clientX: number, clientY: number): THREE.Vector2 {
  const rect = canvas.getBoundingClientRect();
  effectNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  return effectNdc;
}

function rememberSqueezePoint(ndc: THREE.Vector2): void {
  const hit = raycastShell(ndc);
  if (!hit) return;
  lastSqueezePoint.copy(hit);
  hasSqueezePoint = true;
}

function finishShellSqueeze(crack: boolean): void {
  if (!shellPressing) return;
  shellPressing = false;
  stage.controls.enabled = true;
  canvas.classList.remove('is-shell-squeezing');
  shellSqueeze.release();
  hideSqueezeHud();

  if (crack && hasSqueezePoint) {
    scheduleShellBurst(lastSqueezePoint.clone());
  } else {
    hasSqueezePoint = false;
  }
}

function scheduleShellBurst(point: THREE.Vector3): void {
  if (broken) return;
  window.clearTimeout(burstTimer);
  burstTimer = window.setTimeout(() => {
    burstTimer = 0;
    if (!broken) burstAt(point);
  }, 72);
}

function updateSqueezeHud(x: number, y: number, amount: number): void {
  squeezeHudX = x;
  squeezeHudY = y;
  window.clearTimeout(squeezeHudTimer);
  squeezeHud.hidden = false;
  squeezeHud.classList.add('is-visible');
  squeezeHud.style.left = `${x.toFixed(1)}px`;
  squeezeHud.style.top = `${y.toFixed(1)}px`;
  squeezeHud.style.setProperty('--press', THREE.MathUtils.clamp(amount, 0, 1).toFixed(3));
  const strong = amount > 0.3;
  squeezeHud.classList.toggle('is-strong', strong);
  squeezeLabel.textContent = strong ? '松手 · 掰开' : amount > 0.12 ? '再用力一点' : '轻轻捏住';
}

function showSqueezeHud(x: number, y: number, amount: number): void {
  squeezeHud.hidden = false;
  requestAnimationFrame(() => {
    squeezeHud.classList.add('is-visible');
  });
  updateSqueezeHud(x, y, amount);
}

function hideSqueezeHud(): void {
  squeezeHud.classList.remove('is-visible', 'is-strong');
  window.clearTimeout(squeezeHudTimer);
  squeezeHudTimer = window.setTimeout(() => {
    if (!squeezeHud.classList.contains('is-visible')) squeezeHud.hidden = true;
  }, 260);
}

function updatePointerParallax(x: number, y: number): void {
  if (prefersReducedMotion) return;
  parallaxTarget.set(
    (x / Math.max(window.innerWidth, 1) - 0.5) * -16,
    (y / Math.max(window.innerHeight, 1) - 0.5) * -12,
  );
}

function updateWorldParallax(dt: number): void {
  if (!worldImage || prefersReducedMotion) return;
  const ease = 1 - Math.exp(-dt * 3.4);
  parallaxCurrent.lerp(parallaxTarget, ease);
  worldImage.style.setProperty('--world-x', `${parallaxCurrent.x.toFixed(2)}px`);
  worldImage.style.setProperty('--world-y', `${parallaxCurrent.y.toFixed(2)}px`);
}

// ------------------------------------------------------------------ actions

function raycastShell(ndc: THREE.Vector2): THREE.Vector3 | null {
  raycaster.setFromCamera(ndc, stage.camera);
  const hits = raycaster.intersectObject(rig.shellMesh, false);
  return hits.length > 0 ? hits[0].point.clone() : null;
}

function isOverFlesh(ndc: { x: number; y: number }): boolean {
  raycaster.setFromCamera(gestureNdc.set(ndc.x, ndc.y), stage.camera);
  return raycaster.intersectObject(rig.fleshMesh, false).length > 0;
}

function burstAt(point: THREE.Vector3): void {
  if (broken) return;
  broken = true;
  hasSquished = false;
  hasSqueezePoint = false;
  document.body.classList.add('is-cracked');
  stage.setAutoRotate(false);
  fracture.burst(point);
  rig.seedMesh.visible = true;
  squish.reveal();
  audio.playCrack(1);
  stage.shake(0.045, 0.42);
  tapCue.classList.add('is-hidden');
  hintText.textContent = '按住果肉捏一捏，松手会 Q 弹回弹';
  updateSteps();
  toast('咔嚓。果肉从壳里弹出来了，继续捏。');
  if ('vibrate' in navigator) navigator.vibrate?.(18);
}

function resetExperience(): void {
  if (!squish) return;
  window.clearTimeout(burstTimer);
  burstTimer = 0;
  if (shellPressing) finishShellSqueeze(false);
  if (gestureShellPressing) endShellGesture(false);
  if (!broken) {
    stage.controls.reset();
    stage.setAutoRotate(true);
    toast('已经是一颗完整的荔枝。');
    return;
  }

  if (mouseDragging) {
    squish.release();
    mouseDragging = false;
    stage.controls.enabled = true;
    canvas.classList.remove('is-squishing');
  }
  if (gestureActive) endGesture();

  broken = false;
  hasSquished = false;
  rig.seedMesh.visible = false;
  fracture.reset();
  shellSqueeze.reset();
  squish.reset();
  hasSqueezePoint = false;
  document.body.classList.remove('is-cracked');
  hideSqueezeHud();
  stage.controls.reset();
  stage.setAutoRotate(!cameraOn);
  stage.shake(0.018, 0.22);
  tapCue.classList.remove('is-hidden');
  hintText.textContent = '按住外壳揉一揉，松手掰开';
  updateSteps();
  audio.playPop();
  toast('荔枝重新长好了 · 再来一次。');
}

// ------------------------------------------------------------------ camera + gestures

async function toggleCamera(): Promise<void> {
  if (cameraBusy) return;
  if (cameraOn) {
    stopCamera();
    return;
  }
  await startCamera();
}

async function maybeAutoStartCamera(): Promise<void> {
  if (cameraOn || cameraBusy) return;
  const force = new URLSearchParams(window.location.search).get('camera') === '1';
  let granted = false;

  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'camera' as PermissionName });
      granted = status.state === 'granted';
    }
  } catch {
    // Permissions API is not available in every browser; the button still works.
  }

  if (granted || force) await startCamera();
}

async function startCamera(): Promise<void> {
  if (cameraBusy) return;
  const session = ++cameraSession;
  cameraBusy = true;
  cameraToggle.classList.add('is-busy');
  cameraToggle.setAttribute('aria-busy', 'true');
  cameraLabel.textContent = '启动中';
  camPanel.classList.add('is-open');
  camPanel.removeAttribute('inert');
  camPanel.setAttribute('aria-hidden', 'false');
  camBoot.classList.remove('is-hidden');
  camBootText.textContent = '请求摄像头…';
  setCameraStatus('等待摄像头权限…');
  handCursor.hidden = true;

  try {
    if (!handTracker) {
      const { HandTracker } = await import('./handTracking');
      if (session !== cameraSession) return;
      handTracker = new HandTracker();
      handTracker.onCameraEnded = () => {
        if (cameraOn) {
          stopCamera();
          toast('摄像头连接中断，已回退到鼠标 / 触控。', 'error');
        }
      };
    }

    await handTracker.openCamera(camVideo, camCanvas);
    if (session !== cameraSession) {
      handTracker.stop();
      return;
    }
    camBootText.textContent = '加载手势模型…';
    setCameraStatus('首次加载手势模型，约 5–15 秒…');
    if (!prefersReducedMotion) {
      window.setTimeout(() => {
        if (cameraBusy) camBootText.textContent = '马上就好…';
      }, 5000);
    }
    await handTracker.loadModel();
    if (session !== cameraSession) {
      handTracker.stop();
      return;
    }

    cameraOn = true;
    cameraBusy = false;
    stage.setAutoRotate(false);
    cameraToggle.classList.remove('is-busy');
    cameraToggle.removeAttribute('aria-busy');
    cameraToggle.classList.add('is-live');
    cameraToggle.setAttribute('aria-pressed', 'true');
    cameraLabel.textContent = '手势中';
    camBoot.classList.add('is-hidden');
    setCameraStatus('张手移动 · 捏合抓取');
    updateSteps();
    toast('手势已开启：张开手掌移动，捏合揉壳或抓取果肉。');
  } catch (error) {
    if (session !== cameraSession) return;
    console.error('Camera / hand model failed', error);
    cameraBusy = false;
    cameraToggle.classList.remove('is-busy');
    cameraToggle.removeAttribute('aria-busy');
    handTracker?.stop();
    camPanel.classList.remove('is-open');
    camPanel.setAttribute('aria-hidden', 'true');
    camPanel.setAttribute('inert', '');
    cameraToggle.classList.remove('is-live');
    cameraToggle.setAttribute('aria-pressed', 'false');
    cameraLabel.textContent = '摄像头';
    handCursor.hidden = true;
    toast(cameraErrorMessage(error), 'error');
  }
}

function stopCamera(): void {
  if (!cameraOn && !cameraBusy) {
    camPanel.classList.remove('is-open');
    camPanel.setAttribute('aria-hidden', 'true');
    camPanel.setAttribute('inert', '');
    return;
  }

  cameraSession += 1;
  cameraOn = false;
  cameraBusy = false;
  handTracker?.stop();
  camPanel.classList.remove('is-open');
  camPanel.setAttribute('aria-hidden', 'true');
  camPanel.setAttribute('inert', '');
  cameraToggle.classList.remove('is-live', 'is-busy');
  cameraToggle.removeAttribute('aria-busy');
  cameraToggle.setAttribute('aria-pressed', 'false');
  cameraLabel.textContent = '摄像头';
  handCursor.hidden = true;
  pinchFill.style.transform = 'scaleX(0)';
  setCameraStatus('摄像头已关闭');

  if (gestureShellPressing) endShellGesture(false);
  if (gestureActive) endGesture();
  if (!broken) stage.setAutoRotate(true);
  updateSteps();
  toast('手势已关闭，继续用鼠标 / 触控吧。');
}

function cameraErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return '摄像头权限被拒绝。点地址栏左侧图标 → 网站设置 → 摄像头 → 允许，然后刷新重试。';
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return '没有找到可用摄像头。已回退到鼠标 / 触控。';
    }
    if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
      return '摄像头被其他应用占用。已回退到鼠标 / 触控。';
    }
  }
  if (error instanceof Error && error.message) return `${error.message}。已回退到鼠标 / 触控。`;
  return '摄像头或手势模型启动失败。已回退到鼠标 / 触控。';
}

function handleHandFrame(frame: HandFrame): void {
  if (!cameraOn) return;

  let handX = 0;
  let handY = 0;

  if (frame.present) {
    handCursor.hidden = false;
    handX = (frame.ndc.x * 0.5 + 0.5) * window.innerWidth;
    handY = (-frame.ndc.y * 0.5 + 0.5) * window.innerHeight;
    handCursor.style.left = `${handX.toFixed(1)}px`;
    handCursor.style.top = `${handY.toFixed(1)}px`;
    handCursor.classList.toggle('is-pinching', frame.pinching);
    pinchFill.style.transform = `scaleX(${frame.pinchStrength.toFixed(3)})`;

    if (gestureActive || gestureShellPressing) {
      handCursor.classList.add('is-over-target');
    } else if (performance.now() - lastGestureHoverCheck > 100) {
      lastGestureHoverCheck = performance.now();
      handCursor.classList.toggle(
        'is-over-target',
        broken ? isOverFlesh(frame.ndc) : !!raycastShell(gestureNdc.set(frame.ndc.x, frame.ndc.y)),
      );
    }

    if (frame.pinching) {
      setCameraStatus(broken ? '捏合中 · 拖拽果肉' : '捏合中 · 松手掰开');
    } else {
      setCameraStatus('张开手掌 · 移动光标');
    }
  } else {
    handCursor.hidden = true;
    handCursor.classList.remove('is-pinching', 'is-over-target', 'is-charging');
    pinchFill.style.transform = 'scaleX(0)';
    setCameraStatus('把手放进画面');
  }

  if (frame.justReleased) {
    if (gestureShellPressing) endShellGesture(true);
    if (gestureActive) endGesture();
  }

  if (!frame.present) {
    if (gestureShellPressing) endShellGesture(false);
    if (gestureActive) endGesture();
    return;
  }

  if (frame.justPinched && !mouseDragging && !shellPressing) {
    void audio.unlock();
    if (!broken) {
      const ndc = gestureNdc.set(frame.ndc.x, frame.ndc.y);
      if (shellSqueeze.press(ndc, stage.camera)) {
        gestureShellPressing = true;
        rememberSqueezePoint(ndc.clone());
        handCursor.classList.add('is-charging');
        updateSqueezeHud(handX, handY, shellSqueeze.amount);
        audio.playSquish(0.52);
      }
    } else if (!gestureActive) {
      if (squish.tryGrab(gestureNdc.set(frame.ndc.x, frame.ndc.y), stage.camera)) {
        gestureActive = true;
        hasSquished = true;
        updateSteps();
        audio.playSquish(0.8);
      }
    }
  }

  if (gestureShellPressing) {
    if (frame.pinching) {
      const ndc = gestureNdc.set(frame.ndc.x, frame.ndc.y);
      shellSqueeze.drag(ndc, stage.camera);
      rememberSqueezePoint(ndc);
      updateSqueezeHud(handX, handY, shellSqueeze.amount);
    } else {
      endShellGesture(true);
    }
  }

  if (gestureActive && frame.pinching && !mouseDragging) {
    squish.drag(gestureNdc.set(frame.ndc.x, frame.ndc.y), stage.camera);
    if (squish.consumeDragSoundFlag() && Math.random() < 0.55) {
      audio.playSquish(0.25 + squish.dragAmount * 0.45);
    }
  }

  // A pinched hand that wanders onto the pulp should also catch it.
  if (
    frame.pinching &&
    !gestureActive &&
    !gestureShellPressing &&
    !mouseDragging &&
    broken &&
    performance.now() - lastGestureGrabCheck > 90
  ) {
    lastGestureGrabCheck = performance.now();
    if (squish.tryGrab(gestureNdc.set(frame.ndc.x, frame.ndc.y), stage.camera)) {
      gestureActive = true;
      hasSquished = true;
      updateSteps();
      audio.playSquish(0.8);
    }
  }

  if (gestureActive && !frame.pinching) endGesture();
}

function endShellGesture(crack: boolean): void {
  if (!gestureShellPressing) return;
  gestureShellPressing = false;
  shellSqueeze.release();
  handCursor.classList.remove('is-charging');
  hideSqueezeHud();
  audio.playRelease(0.22);

  if (crack && hasSqueezePoint) {
    scheduleShellBurst(lastSqueezePoint.clone());
  } else {
    hasSqueezePoint = false;
  }
}

function endGesture(): void {
  if (!gestureActive) return;
  const amount = squish.dragAmount;
  squish.release();
  gestureActive = false;
  handCursor.classList.remove('is-pinching');
  audio.playRelease(0.35 + amount * 0.55);
}

// ------------------------------------------------------------------ misc

function setupKeyboard(): void {
  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'r' || event.key === 'R') resetExperience();
    if (event.key === 'm' || event.key === 'M') soundToggle.click();
    if (event.key === 'c' || event.key === 'C') void toggleCamera();
    if (event.key === 'Escape' && cameraOn) stopCamera();
  });
}

function onLoadProgress(progress: LoadProgress): void {
  const percent =
    progress.total > 0
      ? Math.min(96, Math.round((progress.loaded / progress.total) * 100))
      : Math.min(94, Math.round((progress.loaded / 1_700_000) * 92));
  loaderBar.style.width = `${percent}%`;
  loaderPct.textContent = `${percent}%`;
  if (percent > 6) loaderStatus.textContent = '正在加载荔枝模型';
}

function unlockAudio(): void {
  void audio.unlock();
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}
