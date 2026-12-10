/**
 * First-person jobs. World units are metres: the back wall is the plane z = 0 (the gear is on
 * it), the floor is y = 0 and the player stands around z = 1 looking at the wall.
 */
import type { ColorKey } from '../../../src/palette';
import type { Box, V3 } from './rope3d';

export type DeviceKind =
  | 'board' | 'router' | 'ont' | 'wallplate' | 'strip' | 'carton'
  | 'enclosure' | 'breaker' | 'terminal' | 'rail'
  | 'rackpost' | 'patch' | 'manager' | 'switch' | 'server';

export interface DeviceDef extends Box { kind: DeviceKind; label?: string; /** false = decoration only */ solid?: boolean }

/** A socket: `p` is its mouth on the device face, `dir` points out of it (unit vector). */
export interface PortDef { p: V3; dir: V3; color: ColorKey; side: 'A' | 'B' }

export interface Level3D {
  id: number;
  key: string;
  title: string;
  tier: string;
  client: string;
  message: string;
  tip: string;
  room: Box;
  devices: DeviceDef[];
  ports: PortDef[];
  /** zip ties available */
  ties: number;
  /** cable length / straight distance between its ports */
  slack: number;
  seed: number;
  plug: 'rj45' | 'wire';
  /** share of plug ends that start loose (the rest start in a wrong port) */
  loose: number;
  /** player start: eye position and the point looked at */
  start: { eye: V3; look: V3 };
  /** fixed camera for the before / after photos */
  photo: { eye: V3; look: V3; fov: number };
}

const ROOM: Box = { x0: -1.25, y0: 0, z0: 0, x1: 1.25, y1: 2.6, z1: 2.0 };

const norm = (x: number, y: number, z: number): V3 => {
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
};
const FRONT = norm(0, 0, 1);

function row(colors: ColorKey[], x0: number, dx: number, y: number, z: number, dir: V3, side: 'A' | 'B'): PortDef[] {
  return colors.map((color, i) => ({ p: { x: x0 + i * dx, y, z }, dir, color, side }));
}

const box = (kind: DeviceKind, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, label?: string, solid = true): DeviceDef =>
  ({ kind, x0, y0, z0, x1, y1, z1, label, solid });

export const LEVELS3D: Level3D[] = [
  {
    id: 1,
    key: 'router',
    title: 'Home Router',
    tier: 'Home closet',
    client: 'Rosa',
    message: 'The TV is sulking and the cats are judging me. Please fix the router corner!',
    tip: 'Grab a plug, look at a port with the SAME color and symbol, click to plug it in.',
    room: ROOM,
    devices: [
      box('board', -0.8, 0.25, 0, 0.8, 1.75, 0.018, undefined, true),
      box('router', -0.1, 1.38, 0.018, 0.26, 1.48, 0.14, 'ROUTER'),
      box('ont', -0.62, 0.88, 0.018, -0.4, 1.06, 0.08, 'FIBER'),
      box('wallplate', 0.19, 0.36, 0.018, 0.45, 0.48, 0.03, 'TV / PC'),
      box('strip', 0.45, 0, 0.05, 0.9, 0.05, 0.12),
      box('carton', -1.05, 0, 0.05, -0.7, 0.3, 0.4),
    ],
    ports: [
      ...row(['yellow', 'blue', 'blue'], 0.0, 0.075, 1.418, 0.14, FRONT, 'A'),
      { p: { x: -0.51, y: 0.93, z: 0.08 }, dir: FRONT, color: 'yellow', side: 'B' },
      ...row(['blue', 'blue'], 0.25, 0.14, 0.415, 0.03, FRONT, 'B'),
    ],
    ties: 1,
    slack: 1.12,
    seed: 11,
    plug: 'rj45',
    loose: 0.3,
    start: { eye: { x: 0, y: 1.6, z: 1.05 }, look: { x: -0.05, y: 1.0, z: 0 } },
    photo: { eye: { x: -0.05, y: 1.12, z: 1.55 }, look: { x: -0.08, y: 0.92, z: 0 }, fov: 52 },
  },
  {
    id: 2,
    key: 'panel',
    title: 'Electrical Panel',
    tier: 'Workshop',
    client: 'Dolores',
    message: 'Someone rewired my panel like a bowl of noodles. Match the wires, tie them neatly.',
    tip: 'Pull each wire into a terminal of its color and symbol. Then zip same-color pairs together.',
    room: ROOM,
    devices: [
      box('enclosure', -0.44, 0.73, 0, 0.44, 1.87, 0.02),
      box('enclosure', -0.44, 0.73, 0, -0.42, 1.87, 0.16, undefined, true),
      box('enclosure', 0.42, 0.73, 0, 0.44, 1.87, 0.16, undefined, true),
      box('enclosure', -0.44, 1.85, 0, 0.44, 1.87, 0.16, undefined, true),
      box('enclosure', -0.44, 0.73, 0, 0.44, 0.75, 0.16, undefined, true),
      box('rail', -0.38, 1.585, 0.02, 0.38, 1.615, 0.035, undefined, false),
      ...[0, 1, 2, 3, 4, 5].map((i) => box('breaker', -0.175 + i * 0.07 - 0.03, 1.5, 0.02, -0.175 + i * 0.07 + 0.03, 1.7, 0.095)),
      box('rail', -0.38, 0.935, 0.02, 0.38, 0.965, 0.035, undefined, false),
      box('terminal', -0.24, 0.9, 0.02, 0.24, 1.0, 0.08, 'TERMINALS'),
      box('board', -0.9, 0.2, 0, -0.5, 0.6, 0.02, undefined, false),
    ],
    ports: [
      ...row(['orange', 'orange', 'black', 'black', 'white', 'white'], -0.175, 0.07, 1.53, 0.095, norm(0, -0.55, 0.84), 'A'),
      ...row(['orange', 'orange', 'black', 'black', 'white', 'white'], -0.2, 0.08, 0.97, 0.08, norm(0, 0.5, 0.87), 'B'),
    ],
    ties: 3,
    slack: 1.3,
    seed: 47,
    plug: 'wire',
    loose: 0.25,
    start: { eye: { x: 0, y: 1.6, z: 0.95 }, look: { x: 0, y: 1.22, z: 0 } },
    photo: { eye: { x: 0, y: 1.27, z: 1.4 }, look: { x: 0, y: 1.22, z: 0 }, fov: 55 },
  },
  {
    id: 3,
    key: 'rack',
    title: 'Datacenter Rack',
    tier: 'Small datacenter',
    client: 'Ada',
    message: 'Our rack looks like a bird nest and the night shift cannot find a thing. Make it shine.',
    tip: 'Patch panel on top, switch and server below. Same color and symbol, then zip each color.',
    room: ROOM,
    devices: [
      box('rackpost', -0.275, 0, 0.3, -0.245, 1.95, 0.36),
      box('rackpost', 0.245, 0, 0.3, 0.275, 1.95, 0.36),
      box('rackpost', -0.275, 0, 0.02, -0.245, 1.95, 0.06),
      box('rackpost', 0.245, 0, 0.02, 0.275, 1.95, 0.06),
      box('rackpost', -0.275, 1.95, 0.02, 0.275, 1.99, 0.36),
      box('patch', -0.245, 1.5, 0.06, 0.245, 1.59, 0.33, 'PATCH PANEL'),
      box('manager', -0.245, 1.4, 0.06, 0.245, 1.445, 0.31),
      box('switch', -0.245, 1.25, 0.06, 0.245, 1.34, 0.33, 'SWITCH'),
      box('server', -0.245, 0.93, 0.06, 0.245, 1.04, 0.33, 'SERVER'),
      box('server', -0.245, 0.58, 0.06, 0.245, 0.76, 0.33, 'SERVER'),
      box('server', -0.245, 0.24, 0.06, 0.245, 0.42, 0.33, 'STORAGE'),
    ],
    ports: [
      ...row(['sky', 'sky', 'white', 'white', 'black', 'black', 'orange', 'orange'], -0.175, 0.05, 1.545, 0.33, FRONT, 'A'),
      ...row(['sky', 'sky', 'white', 'white'], -0.17, 0.05, 1.295, 0.33, FRONT, 'B'),
      ...row(['black', 'black', 'orange', 'orange'], 0.03, 0.05, 0.985, 0.33, FRONT, 'B'),
    ],
    ties: 4,
    slack: 1.45,
    seed: 5,
    plug: 'rj45',
    loose: 0.2,
    start: { eye: { x: 0, y: 1.6, z: 1.15 }, look: { x: 0, y: 1.25, z: 0.3 } },
    photo: { eye: { x: 0, y: 1.3, z: 1.45 }, look: { x: 0, y: 1.25, z: 0.3 }, fov: 48 },
  },
];
