/**
 * Simple work glove built from primitives. Local frame: fingers point along +Z, back of the hand
 * is +Y, thumb on -X (right hand; mirror with scale.x = -1 for the left one).
 */
import * as THREE from 'three';

export type Pose = 'open' | 'point' | 'grip';

const GLOVE = '#4a5a70';
const CUFF = '#6f7b8c';
/** where a held thing sits inside the curled fingers (local) */
export const GRIP = new THREE.Vector3(0, -0.022, 0.062);

export class Hand {
  root = new THREE.Group();
  private fingers: THREE.Group[] = [];
  private thumb: THREE.Group;
  private curl = [0.2, 0.2, 0.2, 0.2];
  private thumbCurl = 0.2;
  /** small prop held in the hand (zip tie for the left hand) */
  prop: THREE.Object3D | null = null;

  constructor(left = false) {
    const mat = new THREE.MeshLambertMaterial({ color: GLOVE, side: THREE.DoubleSide });
    const cuffMat = new THREE.MeshLambertMaterial({ color: CUFF, side: THREE.DoubleSide });
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.026, 0.08), mat);
    palm.position.set(0, 0, 0.0);
    this.root.add(palm);
    const knuckle = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.05, 4, 8), mat);
    knuckle.rotation.z = Math.PI / 2; knuckle.position.set(0, 0.001, 0.036);
    this.root.add(knuckle);
    const lens = [0.036, 0.042, 0.04, 0.032];
    [-0.027, -0.009, 0.009, 0.027].forEach((x, i) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0, 0.042);
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, lens[i], 4, 8), mat);
      f.rotation.x = Math.PI / 2; f.position.z = lens[i] / 2 + 0.006;
      pivot.add(f);
      this.root.add(pivot);
      this.fingers.push(pivot);
    });
    this.thumb = new THREE.Group();
    this.thumb.position.set(-0.04, -0.004, 0.005);
    const th = new THREE.Mesh(new THREE.CapsuleGeometry(0.0095, 0.034, 4, 8), mat);
    th.rotation.x = Math.PI / 2; th.position.z = 0.024;
    this.thumb.add(th);
    this.thumb.rotation.y = -0.6;
    this.root.add(this.thumb);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.036, 0.04, 12), cuffMat);
    cuff.rotation.x = Math.PI / 2; cuff.position.z = -0.058;
    this.root.add(cuff);
    // forearm in a work-jacket sleeve, running back off screen
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.048, 0.42, 12), new THREE.MeshLambertMaterial({ color: '#2f3746', side: THREE.DoubleSide }));
    sleeve.rotation.x = Math.PI / 2; sleeve.position.z = -0.28;
    this.root.add(sleeve);
    if (left) this.root.scale.x = -1;
  }

  /** Ease the fingers towards a pose. */
  pose(p: Pose, dt: number) {
    const target = p === 'grip' ? [1.35, 1.45, 1.45, 1.4] : p === 'point' ? [0.05, 1.3, 1.35, 1.3] : [0.2, 0.25, 0.25, 0.3];
    const thumbT = p === 'grip' ? 0.9 : p === 'point' ? 0.6 : 0.2;
    const k = 1 - Math.exp(-dt * 18);
    this.fingers.forEach((f, i) => {
      this.curl[i] += (target[i] - this.curl[i]) * k;
      f.rotation.x = this.curl[i]; // positive x rotation curls +Z towards -Y (into the palm)
    });
    this.thumbCurl += (thumbT - this.thumbCurl) * k;
    this.thumb.rotation.y = -0.6 + this.thumbCurl * 0.9;
    this.thumb.rotation.x = this.thumbCurl * 0.5;
  }
}
