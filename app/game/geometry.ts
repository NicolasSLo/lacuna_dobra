export interface Vec2 {
  x: number;
  y: number;
}

export interface SegmentHit {
  point: Vec2;
  /** Position along segment A, from 0 to 1. */
  t: number;
  /** Position along segment B, from 0 to 1. */
  u: number;
}

export interface TrailIntersection {
  intersection: Vec2;
  /** Segment crossed by the newest segment. */
  segmentIndex: number;
  /** Index of the newest segment (trail.length - 2). */
  newSegmentIndex: number;
  /** Vertices of the newly enclosed loop; closure is implicit. */
  polygon: Vec2[];
  area: number;
}

export const EPSILON = 1e-8;

export const vec = (x = 0, y = 0): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (v: Vec2, amount: number): Vec2 => ({ x: v.x * amount, y: v.y * amount });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const lengthSq = (v: Vec2): number => dot(v, v);
export const length = (v: Vec2): number => Math.sqrt(lengthSq(v));
export const distSq = (a: Vec2, b: Vec2): number => lengthSq(sub(a, b));
export const dist = (a: Vec2, b: Vec2): number => Math.sqrt(distSq(a, b));
export const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerpVec = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
});

export function normalize(v: Vec2, fallback: Vec2 = { x: 0, y: 0 }): Vec2 {
  const magnitude = length(v);
  return magnitude > EPSILON ? scale(v, 1 / magnitude) : { ...fallback };
}

export function nearestPointOnSegment(point: Vec2, a: Vec2, b: Vec2): Vec2 {
  const edge = sub(b, a);
  const denominator = lengthSq(edge);
  if (denominator <= EPSILON) return { ...a };
  return add(a, scale(edge, clamp(dot(sub(point, a), edge) / denominator, 0, 1)));
}

export function segmentIntersection(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2,
  epsilon = EPSILON,
): SegmentHit | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const denominator = cross(r, s);
  const offset = sub(c, a);

  if (Math.abs(denominator) <= epsilon) return null;
  const t = cross(offset, s) / denominator;
  const u = cross(offset, r) / denominator;
  if (t < -epsilon || t > 1 + epsilon || u < -epsilon || u > 1 + epsilon) return null;

  const safeT = clamp(t, 0, 1);
  return { point: add(a, scale(r, safeT)), t: safeT, u: clamp(u, 0, 1) };
}

/** Signed area: positive for counter-clockwise winding. */
export function signedPolygonArea(polygon: readonly Vec2[]): number {
  if (polygon.length < 3) return 0;
  let twiceArea = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const next = (i + 1) % polygon.length;
    twiceArea += cross(polygon[i], polygon[next]);
  }
  return twiceArea * 0.5;
}

export const polygonArea = (polygon: readonly Vec2[]): number =>
  Math.abs(signedPolygonArea(polygon));

/** Boundary points count as inside. */
export function pointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[j];
    const b = polygon[i];
    const nearest = nearestPointOnSegment(point, a, b);
    if (distSq(point, nearest) <= EPSILON * EPSILON) return true;
    const crossesRay = (a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crossesRay) inside = !inside;
  }
  return inside;
}

/**
 * Finds a crossing made by the newest trail segment and extracts its loop.
 * Adjacent segments and endpoint-only contacts are ignored.
 */
export function findTrailSelfIntersection(
  trail: readonly Vec2[],
  minArea = 0,
): TrailIntersection | null {
  if (trail.length < 4) return null;
  const newSegmentIndex = trail.length - 2;
  const newestA = trail[newSegmentIndex];
  const newestB = trail[newSegmentIndex + 1];
  let best: TrailIntersection | null = null;

  for (let i = 0; i < newSegmentIndex - 1; i += 1) {
    const hit = segmentIntersection(trail[i], trail[i + 1], newestA, newestB);
    if (!hit || hit.t <= EPSILON || hit.t >= 1 - EPSILON
      || hit.u <= EPSILON || hit.u >= 1 - EPSILON) continue;

    const polygon = [hit.point, ...trail.slice(i + 1, newSegmentIndex + 1)];
    const area = polygonArea(polygon);
    if (area < minArea) continue;
    // Closest crossing to the newest tip is the loop completed this frame.
    if (!best || hit.u > segmentProgress(best.intersection, newestA, newestB)) {
      best = { intersection: hit.point, segmentIndex: i, newSegmentIndex, polygon, area };
    }
  }
  return best;
}

function segmentProgress(point: Vec2, a: Vec2, b: Vec2): number {
  const edge = sub(b, a);
  const denominator = lengthSq(edge);
  return denominator <= EPSILON ? 0 : clamp(dot(sub(point, a), edge) / denominator, 0, 1);
}

function hashSeed(seed: number | string): number {
  if (typeof seed === "number") return seed >>> 0;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Compact deterministic PRNG (Mulberry32). */
export class SeededRng {
  private state: number;

  constructor(seed: number | string = 0x6d2b79f5) {
    this.state = hashSeed(seed) || 0x6d2b79f5;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let value = this.state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  float(min = 0, max = 1): number {
    return lerp(min, max, this.next());
  }

  int(min: number, maxExclusive: number): number {
    if (maxExclusive <= min) throw new RangeError("maxExclusive must be greater than min");
    return Math.floor(this.float(min, maxExclusive));
  }

  chance(probability: number): boolean {
    return this.next() < clamp(probability, 0, 1);
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError("Cannot pick from an empty array");
    return items[this.int(0, items.length)];
  }

  shuffle<T>(items: readonly T[]): T[] {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
}
