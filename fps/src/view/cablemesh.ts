/**
 * A cable as a tube whose vertices are rewritten in place each frame (fixed topology, no
 * allocations): Catmull-Rom through the rope nodes, parallel-transport frames, analytic normals.
 * Sleeping cables are skipped (their `version` doesn't change).
 */
import * as THREE from 'three';
import type { Cable } from '../sim/rope3d';

export class CableMesh {
  mesh: THREE.Mesh;
  material: THREE.MeshPhongMaterial;
  private geo: THREE.BufferGeometry;
  private pos: Float32Array;
  private nor: Float32Array;
  private rings: number;
  private px: Float32Array; private py: Float32Array; private pz: Float32Array;
  private seen = -1;

  constructor(public cable: Cable, color: string, private radius: number, private radial = 8, private sub = 3) {
    this.rings = (cable.n - 1) * sub + 1;
    const nv = this.rings * radial;
    this.pos = new Float32Array(nv * 3);
    this.nor = new Float32Array(nv * 3);
    this.px = new Float32Array(this.rings); this.py = new Float32Array(this.rings); this.pz = new Float32Array(this.rings);
    const idx: number[] = [];
    for (let r = 0; r < this.rings - 1; r++) for (let k = 0; k < radial; k++) {
      const a = r * radial + k, b = r * radial + ((k + 1) % radial), c = a + radial, d = b + radial;
      idx.push(a, c, b, b, c, d);
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(idx);
    this.material = new THREE.MeshPhongMaterial({ color: new THREE.Color(color), shininess: 50, specular: new THREE.Color('#3a3f47') });
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.update(true);
  }

  update(force = false) {
    const c = this.cable;
    if (!force && c.version === this.seen) return;
    this.seen = c.version;
    const { px, py, pz, sub } = this;
    const n = c.n, x = c.x, y = c.y, z = c.z;
    // Catmull-Rom (uniform) through the nodes
    let r = 0;
    for (let i = 0; i < n - 1; i++) {
      const i0 = Math.max(0, i - 1), i2 = i + 1, i3 = Math.min(n - 1, i + 2);
      for (let s = 0; s < sub; s++) {
        const t = s / sub, t2 = t * t, t3 = t2 * t;
        const a = -0.5 * t3 + t2 - 0.5 * t, b = 1.5 * t3 - 2.5 * t2 + 1, cc = -1.5 * t3 + 2 * t2 + 0.5 * t, d = 0.5 * t3 - 0.5 * t2;
        px[r] = a * x[i0] + b * x[i] + cc * x[i2] + d * x[i3];
        py[r] = a * y[i0] + b * y[i] + cc * y[i2] + d * y[i3];
        pz[r] = a * z[i0] + b * z[i] + cc * z[i2] + d * z[i3];
        r++;
      }
    }
    px[r] = x[n - 1]; py[r] = y[n - 1]; pz[r] = z[n - 1];
    // parallel transport frames
    const { pos, nor, radial, radius, rings } = this;
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < rings; k++) {
      const a = Math.max(0, k - 1), b = Math.min(rings - 1, k + 1);
      let tx = px[b] - px[a], ty = py[b] - py[a], tz = pz[b] - pz[a];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      if (k === 0) { // any normal perpendicular to the first tangent
        if (Math.abs(ty) < 0.9) { nx = -tz; ny = 0; nz = tx; } else { nx = 0; ny = tz; nz = -ty; }
      }
      const dot = nx * tx + ny * ty + nz * tz;
      nx -= dot * tx; ny -= dot * ty; nz -= dot * tz;
      let nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-6) { if (Math.abs(ty) < 0.9) { nx = -tz; ny = 0; nz = tx; } else { nx = 0; ny = tz; nz = -ty; } nl = Math.hypot(nx, ny, nz); }
      nx /= nl; ny /= nl; nz /= nl;
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      for (let q = 0; q < radial; q++) {
        const ang = (q / radial) * Math.PI * 2, co = Math.cos(ang), si = Math.sin(ang);
        const ox = nx * co + bx * si, oy = ny * co + by * si, oz = nz * co + bz * si;
        const v = (k * radial + q) * 3;
        nor[v] = ox; nor[v + 1] = oy; nor[v + 2] = oz;
        pos[v] = px[k] + ox * radius; pos[v + 1] = py[k] + oy * radius; pos[v + 2] = pz[k] + oz * radius;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }

  /** Point on the smoothed curve at fraction u (0..1), for the power-on light pulse. */
  at(u: number, out: THREE.Vector3) {
    const k = Math.min(this.rings - 1, Math.max(0, Math.round(u * (this.rings - 1))));
    return out.set(this.px[k], this.py[k], this.pz[k]);
  }

  dispose() { this.geo.dispose(); this.material.dispose(); }
}
