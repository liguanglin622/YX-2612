import * as THREE from 'three';

const MAX_PUSH = 0.29;
const SPRING = 150;
const DAMPING = 0.78;

/**
 * Press-to-crack feedback. The shell mesh stays untouched for fracture and
 * raycasting; a small vertex-shader dent makes the visible surface yield under
 * the pointer, with a springy volume squish around it.
 */
export class ShellSqueezeSystem {
  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.MeshPhysicalMaterial;
  private readonly raycaster = new THREE.Raycaster();
  private readonly hitWorld = new THREE.Vector3();
  private readonly hitLocal = new THREE.Vector3();
  private readonly normalWorld = new THREE.Vector3();
  private readonly pushLocal = new THREE.Vector3(0, 0, -1);
  private readonly downNdc = new THREE.Vector2();
  private readonly uniforms = {
    uPress: { value: 0 },
    uPinch: { value: 0 },
    uAnchor: { value: new THREE.Vector3() },
    uPush: { value: new THREE.Vector3(0, 0, -1) },
  };

  private active = false;
  private pressure = 0;
  private target = 0;
  private velocity = 0;
  private holdTime = 0;
  private readonly baseClearcoat: number;
  private readonly baseSheen: number;

  constructor(mesh: THREE.Mesh, material: THREE.MeshPhysicalMaterial) {
    this.mesh = mesh;
    this.material = material;
    this.baseClearcoat = material.clearcoat;
    this.baseSheen = material.sheen;
    this.installShader();
  }

  get isPressing(): boolean {
    return this.active;
  }

  /** 0..1 pressure, useful for audio, haptics and HUD feedback. */
  get amount(): number {
    return Math.min(1, this.pressure);
  }

  press(ndc: THREE.Vector2, camera: THREE.Camera): boolean {
    const hit = this.raycast(ndc, camera);
    if (!hit) return false;

    this.active = true;
    this.target = 0.3;
    this.holdTime = 0;
    this.pressure = Math.max(this.pressure, 0.1);
    this.velocity = Math.max(this.velocity, 0.8);
    this.downNdc.copy(ndc);
    this.captureHit(hit);
    return true;
  }

  drag(ndc: THREE.Vector2, camera: THREE.Camera): void {
    if (!this.active) return;

    const hit = this.raycast(ndc, camera);
    if (hit) this.captureHit(hit);

    const travel = this.downNdc.distanceTo(ndc);
    this.target = THREE.MathUtils.clamp(0.26 + this.holdTime * 0.86 + travel * 1.25, 0.26, 1);
  }

  release(): void {
    this.active = false;
    this.target = 0;
  }

  update(dt: number): void {
    if (this.active) {
      this.holdTime += dt;
      this.target = Math.max(this.target, Math.min(0.72, 0.24 + this.holdTime * 0.82));
    }

    const clampedDt = Math.min(dt, 0.033);
    this.velocity += (this.target - this.pressure) * SPRING * clampedDt;
    this.velocity *= Math.pow(DAMPING, clampedDt * 60);
    this.pressure += this.velocity * clampedDt;

    if (!this.active && Math.abs(this.pressure) < 0.0005) {
      this.pressure = 0;
      this.velocity = 0;
    }

    const eased = THREE.MathUtils.smoothstep(this.pressure, 0, 1);
    this.uniforms.uPress.value = eased;
    this.uniforms.uPinch.value = eased;
    this.material.clearcoat = this.baseClearcoat + eased * 0.28;
    this.material.sheen = this.baseSheen + eased * 0.3;
  }

  reset(): void {
    this.active = false;
    this.pressure = 0;
    this.target = 0;
    this.velocity = 0;
    this.holdTime = 0;
    this.uniforms.uPress.value = 0;
    this.uniforms.uPinch.value = 0;
    this.material.clearcoat = this.baseClearcoat;
    this.material.sheen = this.baseSheen;
  }

  private raycast(ndc: THREE.Vector2, camera: THREE.Camera): THREE.Intersection | null {
    this.raycaster.setFromCamera(ndc, camera);
    const hits = this.raycaster.intersectObject(this.mesh, false);
    return hits.length > 0 ? hits[0] : null;
  }

  private captureHit(hit: THREE.Intersection): void {
    this.hitWorld.copy(hit.point);
    this.hitLocal.copy(hit.point);
    this.mesh.worldToLocal(this.hitLocal);

    if (hit.face) {
      this.normalWorld.copy(hit.face.normal).transformDirection(this.mesh.matrixWorld).normalize();
      if (this.normalWorld.dot(hit.point.clone().sub(this.mesh.getWorldPosition(new THREE.Vector3()))) < 0) {
        this.normalWorld.negate();
      }
    } else {
      this.normalWorld.set(0, 0, 1).transformDirection(this.mesh.matrixWorld).normalize();
    }

    this.pushLocal.copy(this.normalWorld).negate();
    this.uniforms.uAnchor.value.copy(this.hitLocal);
    this.uniforms.uPush.value.copy(this.pushLocal);
  }

  private installShader(): void {
    const material = this.material;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uPress = this.uniforms.uPress;
      shader.uniforms.uPinch = this.uniforms.uPinch;
      shader.uniforms.uAnchor = this.uniforms.uAnchor;
      shader.uniforms.uPush = this.uniforms.uPush;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uPress;
uniform float uPinch;
uniform vec3 uAnchor;
uniform vec3 uPush;`,
        )
        .replace(
          '#include <begin_vertex>',
          `vec3 transformed = position;
vec3 squeezeDelta = transformed - uAnchor;
float squeezeDistance = length(squeezeDelta);
float dent = exp(-squeezeDistance * squeezeDistance * 12.0);
float shoulder = exp(-pow((squeezeDistance - 0.44) * 7.5, 2.0));
transformed += uPush * dent * uPress * ${MAX_PUSH.toFixed(3)};
transformed.xz *= 1.0 + uPress * shoulder * 0.042;
transformed.y *= 1.0 - uPress * 0.038;`,
        );
    };
    material.customProgramCacheKey = () => 'lychee-shell-squeeze-v2';
    material.needsUpdate = true;
  }
}
