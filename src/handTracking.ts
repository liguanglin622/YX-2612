import {
  FilesetResolver,
  HandLandmarker,
  type HandLandmarkerResult,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';

export interface HandFrame {
  present: boolean;
  pinching: boolean;
  justPinched: boolean;
  justReleased: boolean;
  /** 0 = open hand, 1 = fully closed pinch. */
  pinchStrength: number;
  /** thumb-tip to index-tip distance, normalised by palm length. */
  ratio: number;
  ndc: { x: number; y: number };
  landmarks: NormalizedLandmark[] | null;
}

const PINCH_CLOSE = 0.32;
const PINCH_OPEN = 0.46;

/**
 * Camera + MediaPipe Hands. The model and WASM are served locally so the
 * experience keeps working without a CDN. Camera is only requested on an
 * explicit click and every failure falls back to mouse/touch.
 */
export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: Canvas2DContext | null = null;
  private lastVideoTime = -1;
  private lastResult: HandLandmarkerResult | null = null;
  private lastFrame: HandFrame = emptyFrame();
  private pinching = false;
  private hasCursor = false;
  private smoothX = 0;
  private smoothY = 0;
  private loadingModel: Promise<void> | null = null;
  private previewActive = false;
  onCameraEnded: (() => void) | null = null;

  get hasCamera(): boolean {
    return this.previewActive;
  }

  get hasHand(): boolean {
    return this.lastFrame.present;
  }

  get frame(): HandFrame {
    return this.lastFrame;
  }

  async openCamera(video: HTMLVideoElement, canvas: HTMLCanvasElement): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持摄像头，请使用 http://localhost 或 https 访问');
    }

    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30, max: 30 },
      },
    });

    video.srcObject = this.stream;
    video.muted = true;
    await video.play();
    this.previewActive = true;
    this.lastVideoTime = -1;
    this.lastResult = null;
    this.lastFrame = emptyFrame();
    this.hasCursor = false;
    this.pinching = false;

    const track = this.stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        this.previewActive = false;
        this.onCameraEnded?.();
      });
    }
  }

  /** The heavy part: about 30 MB of WASM + 7.5 MB task model. */
  async loadModel(): Promise<void> {
    if (this.landmarker) return;
    if (this.loadingModel) return this.loadingModel;

    this.loadingModel = (async () => {
      const base = import.meta.env.BASE_URL;
      const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`);
      const options = {
        runningMode: 'VIDEO' as const,
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      };

      try {
        this.landmarker = await HandLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: {
            modelAssetPath: `${base}models/hand_landmarker.task`,
            delegate: 'GPU',
          },
        });
      } catch (gpuError) {
        console.warn('MediaPipe GPU delegate failed, retrying on CPU.', gpuError);
        this.landmarker = await HandLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: {
            modelAssetPath: `${base}models/hand_landmarker.task`,
            delegate: 'CPU',
          },
        });
      }
    })();

    try {
      await this.loadingModel;
    } finally {
      this.loadingModel = null;
    }
  }

  /** Call once per rendered frame. Cheap when there is no new camera frame. */
  update(now: number): HandFrame {
    if (!this.previewActive || !this.landmarker || !this.video || !this.ctx) {
      return this.lastFrame;
    }

    const video = this.video;
    if (video.readyState < 2 || video.videoWidth === 0) return this.lastFrame;

    if (video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      try {
        this.lastResult = this.landmarker.detectForVideo(video, now);
      } catch (error) {
        console.warn('HandLandmarker frame failed', error);
        return this.lastFrame;
      }
      this.consumeResult();
    } else if (this.lastFrame.justPinched || this.lastFrame.justReleased) {
      // Edge events live for exactly one rendered frame, even though the
      // camera detects at 30 fps while the renderer may run at 60.
      this.lastFrame = { ...this.lastFrame, justPinched: false, justReleased: false };
    }

    return this.lastFrame;
  }

  renderPreview(): void {
    if (!this.previewActive || !this.video || !this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const width = this.canvas.width;
    const height = this.canvas.height;

    ctx.clearRect(0, 0, width, height);
    if (this.video.readyState >= 2) {
      ctx.save();
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(this.video, 0, 0, width, height);
      ctx.restore();
    }

    const landmarks = this.lastFrame.landmarks;
    if (landmarks) {
      drawSkeleton(ctx, landmarks, width, height, this.lastFrame.pinching);
    } else {
      ctx.save();
      ctx.fillStyle = 'rgba(255, 244, 236, 0.52)';
      ctx.font = '500 10px "Helvetica Neue", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('把手放进画面', width / 2, height - 18);
      ctx.restore();
    }

    // A small mirror indicator.
    ctx.save();
    ctx.fillStyle = 'rgba(255, 244, 236, 0.36)';
    ctx.font = '500 7px "Helvetica Neue", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('MIRROR · LIVE', width - 11, 16);
    ctx.restore();
  }

  stop(): void {
    this.previewActive = false;
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.canvas = null;
    this.ctx = null;
    this.lastResult = null;
    this.lastFrame = emptyFrame();
    this.lastVideoTime = -1;
    this.pinching = false;
    this.hasCursor = false;
  }

  dispose(): void {
    this.stop();
    this.landmarker?.close();
    this.landmarker = null;
  }

  private consumeResult(): void {
    const result = this.lastResult;
    const hand = result?.landmarks?.[0] ?? null;

    if (!hand) {
      const justReleased = this.pinching;
      this.pinching = false;
      this.lastFrame = {
        ...emptyFrame(),
        justReleased,
        ndc: { x: this.smoothX, y: this.smoothY },
      };
      this.hasCursor = false;
      return;
    }

    const thumb = hand[4];
    const index = hand[8];
    const wrist = hand[0];
    const middleBase = hand[9];
    const palm = distance(wrist, middleBase) || 0.001;
    const pinchDistance = distance(thumb, index);
    const ratio = pinchDistance / palm;

    const wasPinching = this.pinching;
    if (this.pinching) this.pinching = ratio < PINCH_OPEN;
    else this.pinching = ratio < PINCH_CLOSE;
    const justPinched = this.pinching && !wasPinching;
    const justReleased = !this.pinching && wasPinching;

    const midX = (thumb.x + index.x) * 0.5;
    const midY = (thumb.y + index.y) * 0.5;
    // Mirror horizontally so moving right in front of the webcam moves right
    // on screen. NDC y is flipped because video coordinates grow downward.
    const targetX = 1 - midX * 2;
    const targetY = 1 - midY * 2;

    if (!this.hasCursor) {
      this.smoothX = targetX;
      this.smoothY = targetY;
      this.hasCursor = true;
    } else {
      this.smoothX += (targetX - this.smoothX) * 0.38;
      this.smoothY += (targetY - this.smoothY) * 0.38;
    }

    const pinchStrength = clamp01(1 - (ratio - 0.24) / 0.34);
    this.lastFrame = {
      present: true,
      pinching: this.pinching,
      justPinched,
      justReleased,
      pinchStrength,
      ratio,
      ndc: { x: this.smoothX, y: this.smoothY },
      landmarks: hand,
    };
  }
}

function emptyFrame(): HandFrame {
  return {
    present: false,
    pinching: false,
    justPinched: false,
    justReleased: false,
    pinchStrength: 0,
    ratio: 1,
    ndc: { x: 0, y: 0 },
    landmarks: null,
  };
}

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: NormalizedLandmark[],
  width: number,
  height: number,
  pinching: boolean,
): void {
  const point = (index: number): { x: number; y: number } => ({
    x: (1 - landmarks[index].x) * width,
    y: landmarks[index].y * height,
  });

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Palm fill gives the hand a readable silhouette against any background.
  const palm = [point(0), point(5), point(9), point(13), point(17), point(0)];
  ctx.beginPath();
  ctx.moveTo(palm[0].x, palm[0].y);
  for (let i = 1; i < palm.length; i += 1) ctx.lineTo(palm[i].x, palm[i].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 241, 230, 0.1)';
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 245, 236, 0.6)';
  ctx.lineWidth = 1.4;
  for (const connection of HandLandmarker.HAND_CONNECTIONS) {
    const from = point(connection.start);
    const to = point(connection.end);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  for (let i = 0; i < landmarks.length; i += 1) {
    const joint = point(i);
    const tip = i === 4 || i === 8;
    ctx.beginPath();
    ctx.arc(joint.x, joint.y, tip ? 2.7 : 1.7, 0, Math.PI * 2);
    ctx.fillStyle = tip ? '#f2a08c' : 'rgba(255, 245, 236, 0.82)';
    ctx.fill();
  }

  const thumb = point(4);
  const index = point(8);
  ctx.beginPath();
  ctx.moveTo(thumb.x, thumb.y);
  ctx.lineTo(index.x, index.y);
  ctx.strokeStyle = pinching ? 'rgba(255, 148, 128, 0.95)' : 'rgba(255, 245, 236, 0.3)';
  ctx.lineWidth = pinching ? 2.2 : 1;
  ctx.setLineDash(pinching ? [] : [2, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  if (pinching) {
    ctx.beginPath();
    ctx.arc((thumb.x + index.x) / 2, (thumb.y + index.y) / 2, 10, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 168, 148, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  ctx.restore();
}

function distance(a: NormalizedLandmark, b: NormalizedLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

type Canvas2DContext = CanvasRenderingContext2D;
