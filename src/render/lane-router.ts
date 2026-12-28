import type { Point, Rect } from './router';

/** Himmelsrichtungen als Bewegungsrichtung im Gassenraster. */
export type RouteDir = 0 | 1 | 2 | 3;
export const ROUTE_DIR_EAST: RouteDir = 0;
export const ROUTE_DIR_WEST: RouteDir = 1;
export const ROUTE_DIR_SOUTH: RouteDir = 2;
export const ROUTE_DIR_NORTH: RouteDir = 3;
export const DIR_DX: readonly [number, number, number, number] = [1, -1, 0, 0];
export const DIR_DY: readonly [number, number, number, number] = [0, 0, 1, -1];

export function oppositeDir(dir: RouteDir): RouteDir {
  return (dir ^ 1) as RouteDir;
}

export interface LaneGridOptions {
  /** Abstand, den eine Route zu jeder Karte einhält. */
  clearance?: number;
  /** Zuschlag pro Richtungswechsel. */
  bendPenalty?: number;
  /** Stub-Endpunkte, deren Koordinaten als Zugangslinien ins Raster aufgenommen werden. */
  terminalPoints?: readonly Point[];
  /** Abstand der äußeren Randspur von den Karten. */
  outerOffset?: number;
  /** Kostenfaktor-Zuschlag auf den aufgeblähten Hinderniskanten. */
  boundaryPenalty?: number;
  /** Kostenfaktor-Zuschlag auf reinen Terminal-Zugangslinien. */
  terminalPenalty?: number;
  /** Kostenfaktor-Zuschlag auf zusätzliche Korridorspuren neben der Gassenmitte. */
  lanePenalty?: number;
  /** Mindestabstand paralleler Spuren bei der Belegung. */
  minParallel?: number;
  /** Stub-Endpunkte als Hindernisse für andere Routen markieren (Standard: an). */
  markTerminals?: boolean;
}

export interface LaneGrid {
  xs: number[];
  ys: number[];
  /** Kostenfaktor für vertikale Fahrten auf `xs[i]`. */
  xFactor: number[];
  /** Kostenfaktor für horizontale Fahrten auf `ys[i]`. */
  yFactor: number[];
  nx: number;
  ny: number;
  blockedPoint: Uint8Array;
  blockedHorizontal: Uint8Array;
  blockedVertical: Uint8Array;
  /** Rasterpunkte, an denen ein Stub-Endpunkt einer Kante liegt. */
  terminalMask: Uint8Array;
  bendPenalty: number;
  minParallel: number;
  xIndexOf: Map<number, number>;
  yIndexOf: Map<number, number>;
}

export interface LaneOccupancy {
  horizontal: Uint8Array;
  vertical: Uint8Array;
}

interface InflatedRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Untere Einfügeposition in einem aufsteigend sortierten Zahlenarray. */
function lowerBound(values: readonly number[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function findAxisIndex(
  values: readonly number[],
  index: ReadonlyMap<number, number>,
  value: number,
): number | undefined {
  const exact = index.get(value);
  if (exact !== undefined) return exact;
  const pos = lowerBound(values, value);
  let best = -1;
  let bestDiff = Infinity;
  for (const cand of [pos - 1, pos]) {
    if (cand < 0 || cand >= values.length) continue;
    const diff = Math.abs(values[cand]! - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = cand;
    }
  }
  return best >= 0 && bestDiff <= 1e-4 ? best : undefined;
}

/**
 * Baut ein globales orthogonales Gassenraster:
 * - Kanten der um `clearance` aufgeblähten Karten als Hindernisgrenzen,
 * - Mittellinien der freien Lücken zwischen Karten (bevorzugte Fahrspuren),
 * - äußere Randspuren,
 * - alle Terminal-Stub-Punkte als Zugangslinien.
 *
 * Bevorzugte Gassenmitten sind am günstigsten; aufgeblähte Hinderniskanten und
 * Terminal-Zugangslinien werden mit einem Kostenfaktor belegt.
 */
export function buildLaneGrid(obstacles: readonly Rect[], options: LaneGridOptions = {}): LaneGrid {
  const clearance = options.clearance ?? 10;
  const bendPenalty = options.bendPenalty ?? 40;
  const outerOffset = options.outerOffset ?? clearance + 8;
  const boundaryPenalty = options.boundaryPenalty ?? 0.25;
  const terminalPenalty = options.terminalPenalty ?? 0.45;
  const lanePenalty = options.lanePenalty ?? 0.08;
  const minParallel = options.minParallel ?? 8;
  const rects = obstacles.filter((rect) => rect.width > 0 && rect.height > 0);

  const boundaryX = new Set<number>();
  const boundaryY = new Set<number>();
  const preferredX = new Set<number>();
  const preferredY = new Set<number>();
  const corridorX = new Set<number>();
  const corridorY = new Set<number>();
  const terminalX = new Set<number>();
  const terminalY = new Set<number>();

  const roundLane = (value: number): number => Math.round(value * 100) / 100;
  /** Verteilt zusätzliche Spuren (Abstand ≥ 8 px) in einem breiten Korridor. */
  const addCorridorLanes = (
    left: number,
    right: number,
    preferred: Set<number>,
    corridor: Set<number>,
  ): void => {
    const width = right - left;
    if (width < 2) return;
    preferred.add(roundLane(left + width / 2));
    // Zusätzliche Spuren nur in mittleren Korridoren; sehr breite Lücken
    // bleiben bei einer bevorzugten Mittellinie, damit das Raster kompakt bleibt.
    if (width < 24 || width > 120) return;
    let intervals = Math.floor(width / 8);
    if (intervals > 4) intervals = 4;
    if (intervals % 2 === 1) intervals -= 1;
    if (intervals < 2) return;
    for (let k = 1; k < intervals; k += 1) {
      const value = roundLane(left + (width * k) / intervals);
      if (k === intervals / 2) preferred.add(value);
      else corridor.add(value);
    }
  };
  const inflated: InflatedRect[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
    const inflatedRect: InflatedRect = {
      left: rect.x - clearance,
      right: rect.x + rect.width + clearance,
      top: rect.y - clearance,
      bottom: rect.y + rect.height + clearance,
    };
    inflated.push(inflatedRect);
    boundaryX.add(inflatedRect.left);
    boundaryX.add(inflatedRect.right);
    boundaryY.add(inflatedRect.top);
    boundaryY.add(inflatedRect.bottom);
  }

  // Gassenmitten aus allen freien Lücken zwischen Karten mit Überlappung in
  // der Gegenrichtung.
  for (let i = 0; i < rects.length; i += 1) {
    const a = rects[i]!;
    const aRight = a.x + a.width;
    const aBottom = a.y + a.height;
    for (let j = i + 1; j < rects.length; j += 1) {
      const b = rects[j]!;
      const bRight = b.x + b.width;
      const bBottom = b.y + b.height;
      const verticalOverlap = a.y < bBottom && b.y < aBottom;
      if (verticalOverlap) {
        if (aRight <= b.x) {
          const gap = b.x - aRight;
          if (gap >= 2 * clearance + 2) {
            addCorridorLanes(aRight + clearance, b.x - clearance, preferredX, corridorX);
          }
        } else if (bRight <= a.x) {
          const gap = a.x - bRight;
          if (gap >= 2 * clearance + 2) {
            addCorridorLanes(bRight + clearance, a.x - clearance, preferredX, corridorX);
          }
        }
      }
      const horizontalOverlap = a.x < bRight && b.x < aRight;
      if (horizontalOverlap) {
        if (aBottom <= b.y) {
          const gap = b.y - aBottom;
          if (gap >= 2 * clearance + 2) {
            addCorridorLanes(aBottom + clearance, b.y - clearance, preferredY, corridorY);
          }
        } else if (bBottom <= a.y) {
          const gap = a.y - bBottom;
          if (gap >= 2 * clearance + 2) {
            addCorridorLanes(bBottom + clearance, a.y - clearance, preferredY, corridorY);
          }
        }
      }
    }
  }

  if (rects.length > 0) {
    preferredX.add(minX - outerOffset);
    preferredX.add(maxX + outerOffset);
    preferredY.add(minY - outerOffset);
    preferredY.add(maxY + outerOffset);
  }

  for (const point of options.terminalPoints ?? []) {
    terminalX.add(point.x);
    terminalY.add(point.y);
  }

  const buildAxis = (
    boundary: ReadonlySet<number>,
    preferred: ReadonlySet<number>,
    corridor: ReadonlySet<number>,
    terminal: ReadonlySet<number>,
  ): { values: number[]; factors: number[]; index: Map<number, number> } => {
    const values = [
      ...new Set<number>([...boundary, ...preferred, ...corridor, ...terminal]),
    ].sort((a, b) => a - b);
    const factors = values.map((value) => {
      if (preferred.has(value)) return 1;
      if (corridor.has(value)) return 1 + lanePenalty;
      if (boundary.has(value)) return 1 + boundaryPenalty;
      if (terminal.has(value)) return 1 + terminalPenalty;
      return 1 + terminalPenalty;
    });
    const index = new Map<number, number>();
    values.forEach((value, i) => index.set(value, i));
    return { values, factors, index };
  };

  const xAxis = buildAxis(boundaryX, preferredX, corridorX, terminalX);
  const yAxis = buildAxis(boundaryY, preferredY, corridorY, terminalY);
  const xs = xAxis.values;
  const ys = yAxis.values;
  const nx = xs.length;
  const ny = ys.length;

  const blockedPoint = new Uint8Array(nx * ny);
  const blockedHorizontal = new Uint8Array(Math.max(0, nx - 1) * ny);
  const blockedVertical = new Uint8Array(nx * Math.max(0, ny - 1));
  for (const rect of inflated) {
    const xStart = xAxis.index.get(rect.left);
    const xEnd = xAxis.index.get(rect.right);
    const yStart = yAxis.index.get(rect.top);
    const yEnd = yAxis.index.get(rect.bottom);
    if (xStart === undefined || xEnd === undefined || yStart === undefined || yEnd === undefined) continue;
    for (let iy = yStart + 1; iy < yEnd; iy += 1) {
      const pointRow = iy * nx;
      const segmentRow = iy * (nx - 1);
      for (let ix = xStart + 1; ix < xEnd; ix += 1) blockedPoint[pointRow + ix] = 1;
      for (let ix = xStart; ix < xEnd; ix += 1) blockedHorizontal[segmentRow + ix] = 1;
    }
    for (let iy = yStart; iy < yEnd; iy += 1) {
      const segmentRow = iy * nx;
      for (let ix = xStart + 1; ix < xEnd; ix += 1) blockedVertical[segmentRow + ix] = 1;
    }
  }

  const terminalMask = new Uint8Array(nx * ny);
  if (options.markTerminals !== false) {
    for (const point of options.terminalPoints ?? []) {
      const ix = xAxis.index.get(point.x);
      const iy = yAxis.index.get(point.y);
      if (ix !== undefined && iy !== undefined) terminalMask[iy * nx + ix] = 1;
    }
  }

  return {
    xs,
    ys,
    xFactor: xAxis.factors,
    yFactor: yAxis.factors,
    nx,
    ny,
    blockedPoint,
    blockedHorizontal,
    blockedVertical,
    terminalMask,
    bendPenalty,
    minParallel,
    xIndexOf: xAxis.index,
    yIndexOf: yAxis.index,
  };
}

export function createLaneOccupancy(grid: LaneGrid): LaneOccupancy {
  return {
    horizontal: new Uint8Array(Math.max(0, grid.nx - 1) * grid.ny),
    vertical: new Uint8Array(grid.nx * Math.max(0, grid.ny - 1)),
  };
}

/**
 * Markiert die orthogonalen Segmente eines Pfads als belegt. Wegen
 * `minParallel` werden auch nahe parallele Nachbarspuren gesperrt, sodass neue
 * Kanten weder kollinear noch zu dicht parallel laufen.
 */
export function addPathToOccupancy(
  grid: LaneGrid,
  occupancy: LaneOccupancy,
  points: readonly Point[],
  minParallel = grid.minParallel,
): void {
  const eps = 0.01;
  const { nx, ny, xs, ys } = grid;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index]!;
    const b = points[index + 1]!;
    if (Math.abs(a.y - b.y) <= eps) {
      const y = (a.y + b.y) / 2;
      const x1 = Math.min(a.x, b.x);
      const x2 = Math.max(a.x, b.x);
      if (x2 - x1 <= eps || nx < 2) continue;
      const startIx = Math.max(0, lowerBound(xs, x1 + eps) - 1);
      const endIx = Math.min(nx - 2, lowerBound(xs, x2 - eps) - 1);
      if (endIx < startIx) continue;
      const jStart = lowerBound(ys, y - minParallel);
      for (let j = jStart; j < ny; j += 1) {
        const line = ys[j]!;
        if (line > y + minParallel) break;
        if (Math.abs(line - y) >= minParallel - 1e-6) continue;
        const row = j * (nx - 1);
        for (let ix = startIx; ix <= endIx; ix += 1) occupancy.horizontal[row + ix] = 1;
      }
    } else if (Math.abs(a.x - b.x) <= eps) {
      const x = (a.x + b.x) / 2;
      const y1 = Math.min(a.y, b.y);
      const y2 = Math.max(a.y, b.y);
      if (y2 - y1 <= eps || ny < 2) continue;
      const startIy = Math.max(0, lowerBound(ys, y1 + eps) - 1);
      const endIy = Math.min(ny - 2, lowerBound(ys, y2 - eps) - 1);
      if (endIy < startIy) continue;
      const iStart = lowerBound(xs, x - minParallel);
      for (let i = iStart; i < nx; i += 1) {
        const line = xs[i]!;
        if (line > x + minParallel) break;
        if (Math.abs(line - x) >= minParallel - 1e-6) continue;
        for (let iy = startIy; iy <= endIy; iy += 1) occupancy.vertical[iy * nx + i] = 1;
      }
    }
  }
}

export interface LaneRouteQuery {
  start: Point;
  end: Point;
  /** Richtung des Start-Stubs nach außen (= erste erwartete Fahrtrichtung). */
  startDir: RouteDir;
  /** Außennormale des Ziel-Stubs (Ankunftsrichtung ist die Gegenrichtung). */
  endNormal: RouteDir;
  occupancy?: LaneOccupancy;
  /** Mindestlänge jedes Segments zwischen zwei Knicken (inkl. Stubs). */
  minSegment?: number;
  /** `true`: belegte Spuren sind gesperrt; `false`: sie kosten `occupiedPenalty`. */
  hardOccupancy?: boolean;
  occupiedPenalty?: number;
  bendPenalty?: number;
}

export interface LaneRouter {
  route(query: LaneRouteQuery): Point[] | null;
}

export interface LaneRouterStats {
  routes: number;
  failures: number;
  /** Anzahl der Zustände, die im letzten Aufruf expandiert wurden. */
  lastExpanded: number;
  /** Gesamtkosten der zuletzt gefundenen Route (inkl. Biegezuschlägen). */
  lastCost: number;
}

function simplifyLane(points: Point[]): Point[] {
  const eps = 1e-6;
  const deduped: Point[] = [];
  for (const point of points) {
    const last = deduped[deduped.length - 1];
    if (!last || Math.abs(last.x - point.x) > eps || Math.abs(last.y - point.y) > eps) {
      deduped.push(point);
    }
  }
  const result: Point[] = [];
  for (const point of deduped) {
    while (result.length >= 2) {
      const a = result[result.length - 2]!;
      const b = result[result.length - 1]!;
      const collinearX = Math.abs(a.x - b.x) <= eps && Math.abs(b.x - point.x) <= eps;
      const collinearY = Math.abs(a.y - b.y) <= eps && Math.abs(b.y - point.y) <= eps;
      if (collinearX || collinearY) result.pop();
      else break;
    }
    result.push(point);
  }
  return result;
}

/**
 * Erzeugt einen wiederverwendbaren A*-Router auf einem Gassenraster.
 *
 * Jeder Zustand ist `(Zelle, Fahrtrichtung)` und bedeutet: seit dem letzten
 * Knick wurden mindestens `minSegment` Pixel geradeaus gefahren. Ein Knick ist
 * nur als Sprung zum ersten Rasterpunkt in der neuen Richtung zulässig, der
 * mindestens `minSegment` entfernt ist. Dadurch enthält jeder gefundene Pfad
 * keine Segmente unter `minSegment`, ohne die Lauflänge im Zustand zu führen.
 */
export function createLaneRouter(grid: LaneGrid): LaneRouter & { stats: LaneRouterStats } {
  const { nx, ny, xs, ys, blockedPoint, blockedHorizontal, blockedVertical, terminalMask } = grid;
  const cellCount = nx * ny;
  const stateCount = cellCount * 4;
  const dist = new Float64Array(stateCount);
  const prev = new Int32Array(stateCount);
  const seen = new Uint32Array(stateCount);
  let stampCounter = 0;

  const heapKey: number[] = [];
  const heapState: number[] = [];
  let heapSize = 0;
  let popKey = 0;
  let popState = 0;

  const stats: LaneRouterStats = { routes: 0, failures: 0, lastExpanded: 0, lastCost: Infinity };

  const less = (k1: number, s1: number, k2: number, s2: number): boolean =>
    k1 < k2 || (k1 === k2 && s1 < s2);

  const heapPush = (key: number, state: number): void => {
    let i = heapSize;
    heapSize += 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pk = heapKey[p]!;
      const ps = heapState[p]!;
      if (!less(key, state, pk, ps)) break;
      heapKey[i] = pk;
      heapState[i] = ps;
      i = p;
    }
    heapKey[i] = key;
    heapState[i] = state;
  };

  const heapPop = (): void => {
    popKey = heapKey[0]!;
    popState = heapState[0]!;
    heapSize -= 1;
    if (heapSize === 0) {
      heapKey.length = 0;
      heapState.length = 0;
      return;
    }
    const key = heapKey[heapSize]!;
    const state = heapState[heapSize]!;
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= heapSize) break;
      const right = child + 1;
      if (
        right < heapSize &&
        less(heapKey[right]!, heapState[right]!, heapKey[child]!, heapState[child]!)
      ) {
        child = right;
      }
      if (!less(heapKey[child]!, heapState[child]!, key, state)) break;
      heapKey[i] = heapKey[child]!;
      heapState[i] = heapState[child]!;
      i = child;
    }
    heapKey[i] = key;
    heapState[i] = state;
    heapKey.length = heapSize;
    heapState.length = heapSize;
  };

  const route = (query: LaneRouteQuery): Point[] | null => {
    stats.routes += 1;
    stats.lastExpanded = 0;
    stats.lastCost = Infinity;
    const si = findAxisIndex(xs, grid.xIndexOf, query.start.x);
    const sj = findAxisIndex(ys, grid.yIndexOf, query.start.y);
    const ei = findAxisIndex(xs, grid.xIndexOf, query.end.x);
    const ej = findAxisIndex(ys, grid.yIndexOf, query.end.y);
    if (si === undefined || sj === undefined || ei === undefined || ej === undefined) {
      stats.failures += 1;
      return null;
    }
    const startX = xs[si]!;
    const startY = ys[sj]!;
    const goalX = xs[ei]!;
    const goalY = ys[ej]!;
    if (si === ei && sj === ej) {
      stats.lastCost = 0;
      return [{ x: startX, y: startY }];
    }
    if (blockedPoint[sj * nx + si] || blockedPoint[ej * nx + ei]) {
      stats.failures += 1;
      return null;
    }

    const minSegment = query.minSegment ?? 10;
    const bendPenalty = query.bendPenalty ?? grid.bendPenalty;
    const hardOccupancy = query.hardOccupancy ?? true;
    const occupiedPenalty = query.occupiedPenalty ?? 8;
    const occupancy = query.occupancy;
    const arrivalDir = oppositeDir(query.endNormal);
    const goalCell = ej * nx + ei;

    stampCounter += 1;
    if (stampCounter >= 0xfffffff0) {
      seen.fill(0);
      stampCounter = 1;
    }
    const stamp = stampCounter;
    heapSize = 0;

    const startState = (sj * nx + si) * 4 + query.startDir;
    seen[startState] = stamp;
    dist[startState] = 0;
    prev[startState] = -1;
    heapPush(Math.abs(startX - goalX) + Math.abs(startY - goalY), startState);

    let bestGoalState = -1;
    let bestGoalTotal = Infinity;

    while (heapSize > 0) {
      heapPop();
      const state = popState;
      if (seen[state] !== stamp) continue;
      const dir = state & 3;
      const cell = state >> 2;
      const cx = cell % nx;
      const cy = (cell - cx) / nx;
      const g = dist[state]!;
      const h = Math.abs(xs[cx]! - goalX) + Math.abs(ys[cy]! - goalY);
      if (popKey > g + h + 1e-6) continue;
      if (bestGoalState >= 0 && popKey >= bestGoalTotal - 1e-6) break;
      stats.lastExpanded += 1;

      if (cell === goalCell) {
        const total = g + (dir === arrivalDir ? 0 : bendPenalty);
        if (total < bestGoalTotal - 1e-9) {
          bestGoalTotal = total;
          bestGoalState = state;
        }
        continue;
      }

      // 1. Geradeaus weiter (ein Rasterschritt).
      {
        const nix = cx + DIR_DX[dir]!;
        const niy = cy + DIR_DY[dir]!;
        if (nix >= 0 && nix < nx && niy >= 0 && niy < ny) {
          const ncell = niy * nx + nix;
          if (!blockedPoint[ncell] && (!terminalMask[ncell] || ncell === goalCell)) {
            let blocked = false;
            let occupied = false;
            let factor = 1;
            let stepLen = 0;
            if (dir < 2) {
              const seg = cy * (nx - 1) + Math.min(cx, nix);
              blocked = blockedHorizontal[seg] === 1;
              occupied = occupancy?.horizontal[seg] === 1;
              factor = grid.yFactor[cy]!;
              stepLen = Math.abs(xs[nix]! - xs[cx]!);
            } else {
              const seg = Math.min(cy, niy) * nx + cx;
              blocked = blockedVertical[seg] === 1;
              occupied = occupancy?.vertical[seg] === 1;
              factor = grid.xFactor[cx]!;
              stepLen = Math.abs(ys[niy]! - ys[cy]!);
            }
            if (!blocked && !(occupied && hardOccupancy)) {
              const cost = stepLen * factor * (occupied ? occupiedPenalty : 1);
              const nextState = ncell * 4 + dir;
              const newG = g + cost;
              if (seen[nextState] !== stamp || newG < dist[nextState]! - 1e-9) {
                seen[nextState] = stamp;
                dist[nextState] = newG;
                prev[nextState] = state;
                heapPush(newG + Math.abs(xs[nix]! - goalX) + Math.abs(ys[niy]! - goalY), nextState);
              }
            }
          }
        }
      }

      // 2. Knick: mindestens `minSegment` in die neue Richtung springen.
      for (let k = 0; k < 2; k += 1) {
        const p = (dir < 2 ? 2 + k : k) as RouteDir;
        let ix = cx;
        let iy = cy;
        let length = 0;
        let cost = 0;
        let ok = true;
        for (let guard = 0; guard < 100000; guard += 1) {
          const nix = ix + DIR_DX[p]!;
          const niy = iy + DIR_DY[p]!;
          if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) {
            ok = false;
            break;
          }
          const ncell = niy * nx + nix;
          if (blockedPoint[ncell] || (terminalMask[ncell] && ncell !== goalCell)) {
            ok = false;
            break;
          }
          let blocked = false;
          let occupied = false;
          let factor = 1;
          let stepLen = 0;
          if (p < 2) {
            const seg = iy * (nx - 1) + Math.min(ix, nix);
            blocked = blockedHorizontal[seg] === 1;
            occupied = occupancy?.horizontal[seg] === 1;
            factor = grid.yFactor[iy]!;
            stepLen = Math.abs(xs[nix]! - xs[ix]!);
          } else {
            const seg = Math.min(iy, niy) * nx + ix;
            blocked = blockedVertical[seg] === 1;
            occupied = occupancy?.vertical[seg] === 1;
            factor = grid.xFactor[ix]!;
            stepLen = Math.abs(ys[niy]! - ys[iy]!);
          }
          if (blocked || (occupied && hardOccupancy)) {
            ok = false;
            break;
          }
          length += stepLen;
          cost += stepLen * factor * (occupied ? occupiedPenalty : 1);
          ix = nix;
          iy = niy;
          // Eine Ankunft kollinear mit dem Ziel-Stub darf kürzer als
          // `minSegment` sein, weil der Stub selbst noch hinzukommt.
          if (length >= minSegment - 1e-9 || (ncell === goalCell && p === arrivalDir)) break;
        }
        if (!ok) continue;
        const ncell = iy * nx + ix;
        if (length < minSegment - 1e-9 && !(ncell === goalCell && p === arrivalDir)) continue;
        const nextState = ncell * 4 + p;
        const newG = g + cost + bendPenalty;
        if (seen[nextState] !== stamp || newG < dist[nextState]! - 1e-9) {
          seen[nextState] = stamp;
          dist[nextState] = newG;
          prev[nextState] = state;
          heapPush(newG + Math.abs(xs[ix]! - goalX) + Math.abs(ys[iy]! - goalY), nextState);
        }
      }
    }

    if (bestGoalState < 0) {
      stats.failures += 1;
      return null;
    }
    stats.lastCost = bestGoalTotal;

    const cells: number[] = [];
    let current = bestGoalState;
    let guard = 0;
    while (current >= 0 && guard < stateCount + 1) {
      guard += 1;
      cells.push(current >> 2);
      current = prev[current]!;
    }
    cells.reverse();
    const points: Point[] = [];
    for (const cell of cells) {
      const ix = cell % nx;
      const iy = (cell - ix) / nx;
      points.push({ x: xs[ix]!, y: ys[iy]! });
    }
    return simplifyLane(points);
  };

  return { route, stats };
}
