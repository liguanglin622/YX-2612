import * as THREE from 'three';

const GRAB_RADIUS = 0.72;
const MAX_DRAG = 0.72;
const PRESS_DEPTH = 0.085;

/**
 * CPU spring-mesh squish. Each vertex keeps its rest position, a displacement
 * and a velocity; the drag point creates a smooth Gaussian dent that springs
 * back with a little overshoot when released.
 */
export class SquishSystem {
  private readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positionAttribute: THREE.BufferAttribute;
  private readonly rest: Float32Array;
  private readonly displacement: Float32Array;
  private readonly velocity: Float32Array;
  private readonly raycaster = new THREE.Raycaster();
  private readonly dragPlane = new THREE.Plane();
  private readonly anchorWorld = new THREE.Vector3();
  private readonly anchorLocal = new THREE.Vector3();
  private readonly normalLocal = new THREE.Vector3();
  private readonly dragLocal = new THREE.Vector3();
  private readonly planeHit = new THREE.Vector3();
  private readonly pointer = new THREE.Vector2();
  private readonly count: number;
  private grabbing = false;
  private animating = false;
  private revealTime = 0;
  private revealing = false;
  private lastDragPlayed = 0;

  constructor(mesh: THREE.Mesh, geometry: THREE.BufferGeometry) {
    this.mesh = mesh;
    this.geometry = geometry;
    this.positionAttribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    this.rest = new Float32Array(this.positionAttribute.array as Float32Array);
    this.displacement = new Float32Array(this.rest.length);
    this.velocity = new Float32Array(this.rest.length);
    this.count = this.positionAttribute.count;

    // Deformation can push the surface slightly outside its rest bounds; inflate
    // the raycast sphere so grabbing never silently misses.
    if (geometry.boundingSphere) geometry.boundingSphere.radius *= 1.35;
  }

  get isDragging(): boolean {
    return this.grabbing;
  }

  get isAnimating(): boolean {
    return this.animating || this.revealing;
  }

  get vertexCount(): number {
    return this.count;
  }

  tryGrab(ndc: THREE.Vector2, camera: THREE.Camera): boolean {
    this.pointer.copy(ndc);
    this.raycaster.setFromCamera(this.pointer, camera);
    const hits = this.raycaster.intersectObject(this.mesh, false);
    if (hits.length === 0) return false;

    const hit = hits[0];
    this.anchorWorld.copy(hit.point);
    this.anchorLocal.copy(hit.point);
    this.mesh.worldToLocal(this.anchorLocal);

    const faceNormal = hit.face?.normal ?? new THREE.Vector3(0, 1, 0);
    this.normalLocal.copy(faceNormal).normalize();
    if (this.normalLocal.dot(this.anchorLocal) < 0) this.normalLocal.negate();

    const viewDirection = new THREE.Vector3();
    camera.getWorldDirection(viewDirection);
    this.dragPlane.setFromNormalAndCoplanarPoint(
      viewDirection.negate().normalize(),
      this.anchorWorld,
    );

    this.dragLocal.set(0, 0, 0);
    this.grabbing = true;
    this.animating = true;
    this.revealing = false;
    this.mesh.scale.setScalar(1);
    this.lastDragPlayed = 0;
    return true;
  }

  drag(ndc: THREE.Vector2, camera: THREE.Camera): void {
    if (!this.grabbing) return;
    this.pointer.copy(ndc);
    this.raycaster.setFromCamera(this.pointer, camera);

    if (!this.raycaster.ray.intersectPlane(this.dragPlane, this.planeHit)) return;

    this.planeHit.sub(this.anchorWorld);
    if (this.planeHit.length() > MAX_DRAG) this.planeHit.setLength(MAX_DRAG);

    // The mesh only ever has uniform scale during the reveal pop.
    const scale = this.mesh.scale.x || 1;
    this.dragLocal.copy(this.planeHit).divideScalar(scale);

    if (this.planeHit.lengthSq() > 0.0004) this.lastDragPlayed = 0;
  }

  /** Current screen-space drag amount, 0..1 — handy for audio/UX feedback. */
  get dragAmount(): number {
    return Math.min(1, this.dragLocal.length() / MAX_DRAG);
  }

  consumeDragSoundFlag(): boolean {
    if (this.lastDragPlayed === 0) {
      this.lastDragPlayed = 1;
      return true;
    }
    return false;
  }

  release(): void {
    if (!this.grabbing) return;
    this.grabbing = false;
    this.animating = true;
    this.dragLocal.set(0, 0, 0);
  }

  reveal(): void {
    this.revealTime = 0;
    this.revealing = true;
  }

  update(dt: number): void {
    if (this.revealing) {
      this.revealTime += dt;
      const t = this.revealTime;
      const scale = 1 - 0.15 * Math.exp(-6.5 * t) * Math.cos(15 * t);
      this.mesh.scale.setScalar(scale);
      if (t > 0.95) {
        this.revealing = false;
        this.mesh.scale.setScalar(1);
      }
    }

    if (!this.animating) return;

    const clampedDt = Math.min(dt, 0.033);
    const stiffness = this.grabbing ? 118 : 44;
    const damping = Math.pow(this.grabbing ? 0.84 : 0.895, clampedDt * 60);
    const press = this.grabbing ? PRESS_DEPTH : 0;
    const anchor = this.anchorLocal;
    const normal = this.normalLocal;
    const drag = this.dragLocal;
    const radiusSq = GRAB_RADIUS * GRAB_RADIUS;
    const sigmaSq = 2 * Math.pow(GRAB_RADIUS * 0.5, 2);
    const inner = GRAB_RADIUS * 0.78;

    const positions = this.positionAttribute.array as Float32Array;
    const rest = this.rest;
    const displacement = this.displacement;
    const velocity = this.velocity;

    let maxDisplacement = 0;
    let maxVelocity = 0;

    for (let i = 0; i < this.count; i += 1) {
      const base = i * 3;
      let targetX = 0;
      let targetY = 0;
      let targetZ = 0;

      if (this.grabbing) {
        const dx = rest[base] - anchor.x;
        const dy = rest[base + 1] - anchor.y;
        const dz = rest[base + 2] - anchor.z;
        const distanceSq = dx * dx + dy * dy + dz * dz;

        if (distanceSq < radiusSq) {
          const distance = Math.sqrt(distanceSq);
          let weight = Math.exp(-distanceSq / sigmaSq);
          if (distance > inner) {
            const t = smoothstep(inner, GRAB_RADIUS, distance);
            weight *= 1 - t;
          }
          if (weight > 0.0001) {
            targetX = drag.x * weight * 1.08 - normal.x * press * weight;
            targetY = drag.y * weight * 1.08 - normal.y * press * weight;
            targetZ = drag.z * weight * 1.08 - normal.z * press * weight;
          }
        }
      }

      let vx = velocity[base];
      let vy = velocity[base + 1];
      let vz = velocity[base + 2];

      vx += (targetX - displacement[base]) * stiffness * clampedDt;
      vy += (targetY - displacement[base + 1]) * stiffness * clampedDt;
      vz += (targetZ - displacement[base + 2]) * stiffness * clampedDt;
      vx *= damping;
      vy *= damping;
      vz *= damping;

      velocity[base] = vx;
      velocity[base + 1] = vy;
      velocity[base + 2] = vz;

      displacement[base] += vx * clampedDt;
      displacement[base + 1] += vy * clampedDt;
      displacement[base + 2] += vz * clampedDt;

      positions[base] = rest[base] + displacement[base];
      positions[base + 1] = rest[base + 1] + displacement[base + 1];
      positions[base + 2] = rest[base + 2] + displacement[base + 2];

      maxDisplacement = Math.max(
        maxDisplacement,
        Math.abs(displacement[base]),
        Math.abs(displacement[base + 1]),
        Math.abs(displacement[base + 2]),
      );
      maxVelocity = Math.max(
        maxVelocity,
        Math.abs(vx),
        Math.abs(vy),
        Math.abs(vz),
      );
    }

    this.positionAttribute.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();

    if (!this.grabbing && maxDisplacement < 0.0004 && maxVelocity < 0.0015) {
      this.animating = false;
      this.settle();
    }
  }

  reset(): void {
    this.grabbing = false;
    this.animating = false;
    this.revealing = false;
    this.revealTime = 0;
    this.mesh.scale.setScalar(1);
    this.dragLocal.set(0, 0, 0);
    this.displacement.fill(0);
    this.velocity.fill(0);
    const positions = this.positionAttribute.array as Float32Array;
    positions.set(this.rest);
    this.positionAttribute.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }

  private settle(): void {
    this.displacement.fill(0);
    this.velocity.fill(0);
    const positions = this.positionAttribute.array as Float32Array;
    positions.set(this.rest);
    this.positionAttribute.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
}

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}
