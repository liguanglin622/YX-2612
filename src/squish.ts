import * as THREE from 'three';

const GRAB_RADIUS = 0.72;
const MAX_DRAG = 0.72;
const PRESS_DEPTH = 0.085;

interface DewBurst {
  points: THREE.Points;
  material: THREE.PointsMaterial;
  velocities: Float32Array;
  ages: Float32Array;
  life: number;
}

/**
 * CPU spring-mesh squish. Each vertex keeps its rest position, a displacement
 * and a velocity; the drag point creates a smooth Gaussian dent that springs
 * back with a little overshoot when released.
 */
export class SquishSystem {
  private readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshPhysicalMaterial;
  private readonly dewTexture: THREE.CanvasTexture;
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
  private dew: DewBurst | null = null;

  constructor(mesh: THREE.Mesh, geometry: THREE.BufferGeometry) {
    this.mesh = mesh;
    this.geometry = geometry;
    this.material = mesh.material as THREE.MeshPhysicalMaterial;
    this.dewTexture = createDewTexture();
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
    const strength = this.dragAmount;
    this.grabbing = false;
    this.animating = true;
    this.dragLocal.set(0, 0, 0);
    if (strength > 0.08) this.emitDew(strength);
  }

  reveal(): void {
    this.revealTime = 0;
    this.revealing = true;
  }

  update(dt: number): void {
    const liveDrag = this.grabbing ? this.dragAmount : 0;
    this.material.clearcoat = 0.32 + liveDrag * 0.38;
    this.material.clearcoatRoughness = 0.26 - liveDrag * 0.12;
    this.material.roughness = 0.44 - liveDrag * 0.08;
    this.updateDew(dt);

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
    this.clearDew();
    this.material.clearcoat = 0.32;
    this.material.clearcoatRoughness = 0.26;
    this.material.roughness = 0.44;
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

  private emitDew(strength: number): void {
    const parent = this.mesh.parent;
    if (!parent) return;
    this.clearDew();

    const count = Math.max(8, Math.round(10 + strength * 14));
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const ages = new Float32Array(count);
    const origin = this.anchorWorld.clone();
    parent.worldToLocal(origin);

    for (let i = 0; i < count; i += 1) {
      const base = i * 3;
      const angle = Math.random() * Math.PI * 2;
      const lift = 0.12 + Math.random() * 0.72;
      positions[base] = origin.x + (Math.random() - 0.5) * 0.14;
      positions[base + 1] = origin.y + (Math.random() - 0.5) * 0.14;
      positions[base + 2] = origin.z + 0.02 + Math.random() * 0.12;
      velocities[base] = Math.cos(angle) * (0.14 + Math.random() * 0.42) * strength;
      velocities[base + 1] = lift * strength;
      velocities[base + 2] = Math.sin(angle) * (0.12 + Math.random() * 0.34) * strength;
      ages[i] = -Math.random() * 0.04;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: 0xfff1dd,
      size: 0.035 + strength * 0.018,
      map: this.dewTexture,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      alphaTest: 0.04,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geometry, material);
    points.name = 'PulpDew';
    points.frustumCulled = false;
    parent.add(points);
    this.dew = { points, material, velocities, ages, life: 0.62 + strength * 0.24 };
  }

  private updateDew(dt: number): void {
    if (!this.dew) return;
    const { points, material, velocities, ages, life } = this.dew;
    const attribute = points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const positions = attribute.array as Float32Array;
    let alive = false;

    for (let i = 0; i < ages.length; i += 1) {
      ages[i] += dt;
      if (ages[i] < 0) continue;
      if (ages[i] > life) continue;
      alive = true;
      const base = i * 3;
      velocities[base + 1] -= 3.6 * dt;
      positions[base] += velocities[base] * dt;
      positions[base + 1] += velocities[base + 1] * dt;
      positions[base + 2] += velocities[base + 2] * dt;
    }

    attribute.needsUpdate = true;
    material.opacity = Math.max(0, 0.9 * (1 - Math.max(...ages) / life));
    if (!alive) this.clearDew();
  }

  private clearDew(): void {
    if (!this.dew) return;
    this.dew.points.parent?.remove(this.dew.points);
    this.dew.points.geometry.dispose();
    this.dew.material.dispose();
    this.dew = null;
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

function createDewTexture(): THREE.CanvasTexture {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const gradient = ctx.createRadialGradient(size * 0.42, size * 0.35, 1, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.34, 'rgba(255, 246, 226, 0.95)');
  gradient.addColorStop(0.78, 'rgba(255, 218, 184, 0.55)');
  gradient.addColorStop(1, 'rgba(255, 208, 170, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}
