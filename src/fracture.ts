import * as THREE from 'three';

export const FRAGMENT_COUNT = 14;
const SHELL_FLOOR = -1.2;

interface Fragment {
  mesh: THREE.Mesh;
  material: THREE.MeshPhysicalMaterial;
  velocity: THREE.Vector3;
  angular: THREE.Vector3;
  home: THREE.Vector3;
  baseOpacity: number;
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  material: THREE.PointsMaterial;
  age: number;
  life: number;
}

interface Flash {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  age: number;
  life: number;
}

/**
 * Pre-splits the shell into connected-ish shards at load time, then animates
 * them with hand-written gravity/drag. No physics engine, no runtime CSG.
 */
export class FractureSystem {
  private readonly parent: THREE.Group;
  private readonly shellMesh: THREE.Mesh;
  private readonly shellMaterial: THREE.MeshPhysicalMaterial;
  private readonly fragmentsGroup = new THREE.Group();
  private readonly fragments: Fragment[] = [];
  private particles: ParticleBurst | null = null;
  private flash: Flash | null = null;
  private sparkTexture: THREE.CanvasTexture;
  private flashTexture: THREE.CanvasTexture;
  private active = false;
  private elapsed = 0;
  private prepared = false;

  constructor(parent: THREE.Group, shellMesh: THREE.Mesh, shellMaterial: THREE.MeshPhysicalMaterial) {
    this.parent = parent;
    this.shellMesh = shellMesh;
    this.shellMaterial = shellMaterial;
    this.fragmentsGroup.name = 'ShellFragments';
    this.fragmentsGroup.visible = false;
    this.parent.add(this.fragmentsGroup);
    this.sparkTexture = createRadialTexture(64, [[0, 'rgba(255,240,220,1)'], [0.35, 'rgba(255,210,180,0.9)'], [1, 'rgba(255,170,140,0)']]);
    this.flashTexture = createRadialTexture(128, [[0, 'rgba(255,248,235,0.95)'], [0.4, 'rgba(255,214,188,0.55)'], [1, 'rgba(255,160,130,0)']]);
  }

  get isBroken(): boolean {
    return this.shellMesh.visible === false;
  }

  get shardCount(): number {
    return this.fragments.length;
  }

  prepare(count = FRAGMENT_COUNT): void {
    if (this.prepared) return;
    this.prepared = true;

    const geometry = this.shellMesh.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const normal = geometry.getAttribute('normal') as THREE.BufferAttribute | null;
    const uv = geometry.getAttribute('uv') as THREE.BufferAttribute | null;
    const index = geometry.getIndex();
    const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
    if (triangleCount < 12) return;

    const vertexIndex = (triangle: number, corner: number): number =>
      index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner;

    const triangleCentroid = (triangle: number, target: THREE.Vector3): THREE.Vector3 => {
      target.set(0, 0, 0);
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = vertexIndex(triangle, corner);
        target.x += position.getX(vertex);
        target.y += position.getY(vertex);
        target.z += position.getZ(vertex);
      }
      return target.multiplyScalar(1 / 3);
    };

    // The source photogrammetry mesh has ~543 construction triangles that
    // bridge the top and bottom poles through the interior. They are invisible
    // on the intact shell but would become long needles once released, so the
    // fracture pass ignores long/zero-area triangles.
    const validTriangles: number[] = [];
    const MAX_EDGE = 0.3;
    for (let t = 0; t < triangleCount; t += 1) {
      const ia = vertexIndex(t, 0);
      const ib = vertexIndex(t, 1);
      const ic = vertexIndex(t, 2);
      const ax = position.getX(ia);
      const ay = position.getY(ia);
      const az = position.getZ(ia);
      const bx = position.getX(ib);
      const by = position.getY(ib);
      const bz = position.getZ(ib);
      const cx = position.getX(ic);
      const cy = position.getY(ic);
      const cz = position.getZ(ic);

      const edge = Math.max(
        Math.hypot(ax - bx, ay - by, az - bz),
        Math.hypot(bx - cx, by - cy, bz - cz),
        Math.hypot(ax - cx, ay - cy, az - cz),
      );
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);

      if (edge <= MAX_EDGE && area > 0.0000001) validTriangles.push(t);
    }
    if (validTriangles.length < 12) return;

    // Even-ish shard seeds via farthest-point sampling of actual surface points.
    const sampleCount = Math.min(validTriangles.length, 5000);
    const stride = validTriangles.length / sampleCount;
    const samples: THREE.Vector3[] = [];
    const temporary = new THREE.Vector3();
    for (let i = 0; i < sampleCount; i += 1) {
      const triangle = validTriangles[Math.min(validTriangles.length - 1, Math.floor(i * stride))];
      triangleCentroid(triangle, temporary);
      samples.push(temporary.clone());
    }

    const shardCount = Math.max(8, Math.min(count, samples.length));
    const random = mulberry32(0x9e3779b9);
    const seeds: THREE.Vector3[] = [samples[Math.floor(random() * samples.length)].clone()];

    while (seeds.length < shardCount) {
      let bestIndex = 0;
      let bestDistance = -1;
      for (let i = 0; i < samples.length; i += 1) {
        const sample = samples[i];
        let nearest = Infinity;
        for (let s = 0; s < seeds.length; s += 1) {
          const distance = sample.distanceToSquared(seeds[s]);
          if (distance < nearest) nearest = distance;
        }
        if (nearest > bestDistance) {
          bestDistance = nearest;
          bestIndex = i;
        }
      }
      seeds.push(samples[bestIndex].clone());
    }

    // Assign each valid triangle to its closest seed.
    const assignment = new Uint8Array(validTriangles.length);
    const centroids = Array.from({ length: shardCount }, () => new THREE.Vector3());
    const counts = new Uint32Array(shardCount);

    for (let i = 0; i < validTriangles.length; i += 1) {
      const triangle = validTriangles[i];
      triangleCentroid(triangle, temporary);
      let closest = 0;
      let bestDistance = Infinity;
      for (let s = 0; s < shardCount; s += 1) {
        const distance = temporary.distanceToSquared(seeds[s]);
        if (distance < bestDistance) {
          bestDistance = distance;
          closest = s;
        }
      }
      assignment[i] = closest;
      centroids[closest].add(temporary);
      counts[closest] += 1;
    }

    for (let s = 0; s < shardCount; s += 1) {
      if (counts[s] === 0) continue;
      centroids[s].multiplyScalar(1 / counts[s]);
    }

    // Collect triangle soup per shard (positions stay absolute for now).
    const builders = Array.from({ length: shardCount }, () => ({
      positions: [] as number[],
      normals: [] as number[],
      uvs: [] as number[],
    }));

    for (let i = 0; i < validTriangles.length; i += 1) {
      const triangle = validTriangles[i];
      const shard = assignment[i];
      const builder = builders[shard];
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = vertexIndex(triangle, corner);
        builder.positions.push(position.getX(vertex), position.getY(vertex), position.getZ(vertex));
        if (normal) {
          builder.normals.push(normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex));
        }
        if (uv) {
          builder.uvs.push(uv.getX(vertex), uv.getY(vertex));
        }
      }
    }

    for (let s = 0; s < shardCount; s += 1) {
      if (counts[s] === 0) continue;
      const builder = builders[s];
      const fragmentGeometry = new THREE.BufferGeometry();
      fragmentGeometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(builder.positions, 3),
      );
      if (builder.normals.length === builder.positions.length) {
        fragmentGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(builder.normals, 3));
      } else {
        fragmentGeometry.computeVertexNormals();
      }
      if (builder.uvs.length === (builder.positions.length / 3) * 2) {
        fragmentGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(builder.uvs, 2));
      }

      const home = centroids[s].clone();
      fragmentGeometry.translate(-home.x, -home.y, -home.z);
      fragmentGeometry.computeBoundingSphere();

      const material = this.shellMaterial.clone();
      material.transparent = true;
      material.opacity = this.shellMaterial.opacity;
      material.side = THREE.DoubleSide;
      material.depthWrite = true;
      material.roughness = Math.min(1, this.shellMaterial.roughness + 0.08);

      const mesh = new THREE.Mesh(fragmentGeometry, material);
      mesh.name = `ShellShard_${String(s + 1).padStart(2, '0')}`;
      mesh.position.copy(home);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.fragmentsGroup.add(mesh);

      this.fragments.push({
        mesh,
        material,
        velocity: new THREE.Vector3(),
        angular: new THREE.Vector3(),
        home,
        baseOpacity: this.shellMaterial.opacity,
      });
    }
  }

  burst(origin = new THREE.Vector3(0, 0, 0)): void {
    if (this.isBroken) return;
    if (!this.prepared) this.prepare();
    if (this.fragmentsGroup.parent !== this.parent) this.parent.add(this.fragmentsGroup);
    if (this.fragments.length === 0) {
      this.shellMesh.visible = false;
      return;
    }

    this.shellMesh.visible = false;
    this.fragmentsGroup.visible = true;
    this.active = true;
    this.elapsed = 0;

    const random = mulberry32(0x51ed270b);

    for (const fragment of this.fragments) {
      fragment.mesh.visible = true;
      fragment.mesh.position.copy(fragment.home);
      fragment.mesh.rotation.set(0, 0, 0);
      fragment.mesh.scale.setScalar(1);
      fragment.material.opacity = fragment.baseOpacity;

      const outward = fragment.home.clone().sub(origin);
      if (outward.lengthSq() < 0.0001) outward.copy(fragment.home);
      outward.normalize();
      const speed = 1.35 + random() * 2.35;
      const lift = 0.75 + random() * 1.2;
      fragment.velocity
        .copy(outward)
        .multiplyScalar(speed)
        .add(new THREE.Vector3((random() - 0.5) * 0.8, lift, (random() - 0.5) * 0.8));

      fragment.angular.set(
        (random() - 0.5) * 9,
        (random() - 0.5) * 9,
        (random() - 0.5) * 9,
      );
    }

    this.spawnParticles(origin);
    this.spawnFlash(origin);
  }

  update(dt: number): void {
    if (!this.active) return;
    this.elapsed += dt;

    const fade = smoothstep(0.28, 1.12, this.elapsed);
    for (const fragment of this.fragments) {
      if (!fragment.mesh.visible) continue;
      const { mesh, velocity, angular } = fragment;

      velocity.y -= 4.6 * dt;
      velocity.multiplyScalar(Math.exp(-1.15 * dt));
      mesh.position.addScaledVector(velocity, dt);

      if (mesh.position.y < SHELL_FLOOR) {
        mesh.position.y = SHELL_FLOOR;
        if (velocity.y < 0) velocity.y *= -0.26;
        velocity.x *= 0.72;
        velocity.z *= 0.72;
        angular.multiplyScalar(0.72);
      }

      mesh.rotation.x += angular.x * dt;
      mesh.rotation.y += angular.y * dt;
      mesh.rotation.z += angular.z * dt;
      angular.multiplyScalar(Math.exp(-0.75 * dt));
      fragment.material.opacity = Math.max(0, fragment.baseOpacity * (1 - fade));

      if (this.elapsed > 1.24) mesh.visible = false;
    }

    this.updateParticles(dt);
    this.updateFlash(dt);

    if (this.elapsed > 1.3) {
      this.active = false;
      this.fragmentsGroup.visible = false;
      this.parent.remove(this.fragmentsGroup);
    }
  }

  reset(): void {
    this.active = false;
    this.elapsed = 0;
    this.fragmentsGroup.visible = false;
    this.parent.remove(this.fragmentsGroup);
    this.shellMesh.visible = true;
    for (const fragment of this.fragments) {
      fragment.mesh.visible = false;
      fragment.mesh.position.copy(fragment.home);
      fragment.mesh.rotation.set(0, 0, 0);
      fragment.material.opacity = fragment.baseOpacity;
    }
    this.clearParticles();
    this.clearFlash();
  }

  dispose(): void {
    for (const fragment of this.fragments) {
      fragment.mesh.geometry.dispose();
      fragment.material.dispose();
    }
    this.fragments.length = 0;
    this.clearParticles();
    this.clearFlash();
    this.sparkTexture.dispose();
    this.flashTexture.dispose();
    this.parent.remove(this.fragmentsGroup);
  }

  private spawnParticles(origin: THREE.Vector3): void {
    this.clearParticles();
    const count = 54;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const random = mulberry32(0xabcdef01);

    for (let i = 0; i < count; i += 1) {
      const base = i * 3;
      const theta = random() * Math.PI * 2;
      const phi = Math.acos(2 * random() - 1);
      const direction = new THREE.Vector3(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      );
      positions[base] = origin.x + direction.x * 0.05;
      positions[base + 1] = origin.y + direction.y * 0.05;
      positions[base + 2] = origin.z + direction.z * 0.05;
      const speed = 0.4 + random() * 2.2;
      velocities[base] = direction.x * speed;
      velocities[base + 1] = direction.y * speed + 0.5;
      velocities[base + 2] = direction.z * speed;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: 0xffe2c8,
      size: 0.055,
      map: this.sparkTexture,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
      alphaTest: 0.01,
    });
    const points = new THREE.Points(geometry, material);
    points.name = 'CrackDust';
    points.frustumCulled = false;
    this.parent.add(points);
    this.particles = { points, velocities, material, age: 0, life: 0.85 };
  }

  private spawnFlash(origin: THREE.Vector3): void {
    this.clearFlash();
    const material = new THREE.SpriteMaterial({
      map: this.flashTexture,
      color: 0xfff0da,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(material);
    sprite.name = 'CrackFlash';
    sprite.position.copy(origin);
    sprite.scale.setScalar(0.28);
    this.parent.add(sprite);
    this.flash = { sprite, material, age: 0, life: 0.28 };
  }

  private updateParticles(dt: number): void {
    if (!this.particles) return;
    const { points, velocities, material } = this.particles;
    this.particles.age += dt;
    const attribute = points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    for (let i = 0; i < array.length / 3; i += 1) {
      const base = i * 3;
      velocities[base + 1] -= 4.2 * dt;
      array[base] += velocities[base] * dt;
      array[base + 1] += velocities[base + 1] * dt;
      array[base + 2] += velocities[base + 2] * dt;
    }
    attribute.needsUpdate = true;
    material.opacity = Math.max(0, 0.9 * (1 - this.particles.age / this.particles.life));
    if (this.particles.age > this.particles.life) this.clearParticles();
  }

  private updateFlash(dt: number): void {
    if (!this.flash) return;
    this.flash.age += dt;
    const progress = this.flash.age / this.flash.life;
    this.flash.sprite.scale.setScalar(0.28 + progress * 1.2);
    this.flash.material.opacity = Math.max(0, 0.6 * (1 - progress));
    if (progress >= 1) this.clearFlash();
  }

  private clearParticles(): void {
    if (!this.particles) return;
    this.parent.remove(this.particles.points);
    this.particles.points.geometry.dispose();
    this.particles.material.dispose();
    this.particles = null;
  }

  private clearFlash(): void {
    if (!this.flash) return;
    this.parent.remove(this.flash.sprite);
    this.flash.material.dispose();
    this.flash = null;
  }
}

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}

function mulberry32(seed: number): () => number {
  let value = seed;
  return () => {
    value |= 0;
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRadialTexture(
  size: number,
  stops: Array<[number, string]>,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
