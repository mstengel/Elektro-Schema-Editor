export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrthogonalRouteOptions {
  /** Hindernis-Rechtecke (z. B. andere Knotenkarten). */
  obstacles: readonly Rect[];
  /** Abstand, den die Route zu Hindernissen einhält. */
  clearance?: number;
  /** Zuschlag pro Richtungswechsel, damit wenige Knicke entstehen. */
  bendPenalty?: number;
}

interface HeapEntry {
  key: number;
  state: number;
}

class MinHeap {
  private items: HeapEntry[] = [];

  get size(): number {
    return this.items.length;
  }

  push(key: number, state: number): void {
    const items = this.items;
    items.push({ key, state });
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent]!.key <= items[index]!.key) break;
      [items[parent], items[index]] = [items[index]!, items[parent]!];
      index = parent;
    }
  }

  pop(): HeapEntry | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < items.length && items[left]!.key < items[smallest]!.key) smallest = left;
        if (right < items.length && items[right]!.key < items[smallest]!.key) smallest = right;
        if (smallest === index) break;
        [items[smallest], items[index]] = [items[index]!, items[smallest]!];
        index = smallest;
      }
    }
    return top;
  }
}

function simplify(points: Point[]): Point[] {
  const deduped: Point[] = [];
  for (const point of points) {
    const last = deduped[deduped.length - 1];
    if (!last || Math.abs(last.x - point.x) > 0.01 || Math.abs(last.y - point.y) > 0.01) {
      deduped.push(point);
    }
  }
  const result: Point[] = [];
  for (const point of deduped) {
    while (result.length >= 2) {
      const a = result[result.length - 2]!;
      const b = result[result.length - 1]!;
      const collinearX =
        Math.abs(a.x - b.x) <= 0.01 && Math.abs(b.x - point.x) <= 0.01;
      const collinearY =
        Math.abs(a.y - b.y) <= 0.01 && Math.abs(b.y - point.y) <= 0.01;
      if (collinearX || collinearY) result.pop();
      else break;
    }
    result.push(point);
  }
  return result;
}

/**
 * Sucht eine möglichst kurze rechtwinklige Verbindung mit wenigen Knicken,
 * die alle übergebenen Hindernisrechtecke (mit Sicherheitsabstand) meidet.
 * Fällt bei sehr dichten Szenarien auf einen einfachen Manhattan-Verlauf
 * zurück, damit das Layout nie blockiert.
 */
export function routeOrthogonal(
  start: Point,
  end: Point,
  options: OrthogonalRouteOptions,
): Point[] {
  if (Math.abs(start.x - end.x) <= 0.5 && Math.abs(start.y - end.y) <= 0.5) {
    return [start, end];
  }
  const clearance = options.clearance ?? 10;
  const bendPenalty = options.bendPenalty ?? 26;
  const obstacles: Rect[] = options.obstacles
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({
      x: rect.x - clearance,
      y: rect.y - clearance,
      width: rect.width + clearance * 2,
      height: rect.height + clearance * 2,
    }));

  const xsSet = new Set<number>([start.x, end.x]);
  const ysSet = new Set<number>([start.y, end.y]);
  for (const rect of obstacles) {
    xsSet.add(rect.x);
    xsSet.add(rect.x + rect.width);
    ysSet.add(rect.y);
    ysSet.add(rect.y + rect.height);
  }
  const xs = [...xsSet].sort((a, b) => a - b);
  const ys = [...ysSet].sort((a, b) => a - b);
  const nx = xs.length;
  const ny = ys.length;
  // Bei sehr großen Gittern (viele sichtbare Knoten) direkter Verlauf.
  if (nx * ny > 42000) return fallbackRoute(start, end);

  const xIndexOf = new Map<number, number>();
  xs.forEach((value, index) => xIndexOf.set(value, index));
  const yIndexOf = new Map<number, number>();
  ys.forEach((value, index) => yIndexOf.set(value, index));
  const si = xIndexOf.get(start.x)!;
  const sj = yIndexOf.get(start.y)!;
  const ei = xIndexOf.get(end.x)!;
  const ej = yIndexOf.get(end.y)!;

  // Raster einmalig aus den Hindernissen vorbelegen: Punkte und Segmente, die
  // in einem (um `clearance` erweiterten) Hindernis liegen, werden markiert.
  // Danach ist jede Nachbarprüfung in der A*-Suche O(1) statt O(#Hindernisse).
  const blockedPoint = new Uint8Array(nx * ny);
  const blockedHorizontal = new Uint8Array(Math.max(0, nx - 1) * ny);
  const blockedVertical = new Uint8Array(nx * Math.max(0, ny - 1));
  for (const rect of obstacles) {
    const xStart = xIndexOf.get(rect.x);
    const xEnd = xIndexOf.get(rect.x + rect.width);
    const yStart = yIndexOf.get(rect.y);
    const yEnd = yIndexOf.get(rect.y + rect.height);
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

  const stateIndex = (ix: number, iy: number, dir: 0 | 1 | 2): number =>
    ((iy * nx + ix) * 3 + dir) as number;
  const totalStates = nx * ny * 3;
  const dist = new Float64Array(totalStates).fill(Infinity);
  const prev = new Int32Array(totalStates).fill(-1);
  const heap = new MinHeap();
  const startState = stateIndex(si, sj, 0);
  dist[startState] = 0;
  heap.push(0, startState);
  let bestGoalState = -1;

  while (heap.size > 0) {
    const entry = heap.pop()!;
    const state = entry.state;
    if (entry.key > dist[state]! + 1e-6) continue;
    const dir = (state % 3) as 0 | 1 | 2;
    const cell = (state - dir) / 3;
    const ix = cell % nx;
    const iy = Math.floor(cell / nx);
    if (ix === ei && iy === ej) {
      bestGoalState = state;
      break;
    }
    const neighbors: Array<[number, number, 1 | 2]> = [
      [ix + 1, iy, 1],
      [ix - 1, iy, 1],
      [ix, iy + 1, 2],
      [ix, iy - 1, 2],
    ];
    for (const [nix, niy, moveDir] of neighbors) {
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
      if (blockedPoint[niy * nx + nix]) continue;
      if (moveDir === 1) {
        if (blockedHorizontal[iy * (nx - 1) + Math.min(ix, nix)]) continue;
      } else if (blockedVertical[Math.min(iy, niy) * nx + ix]) {
        continue;
      }
      const step =
        moveDir === 1 ? Math.abs(xs[nix]! - xs[ix]!) : Math.abs(ys[niy]! - ys[iy]!);
      const bend = dir !== 0 && dir !== moveDir ? bendPenalty : 0;
      const nextState = stateIndex(nix, niy, moveDir);
      const nextDistance = dist[state]! + step + bend;
      if (nextDistance + 1e-6 < dist[nextState]!) {
        dist[nextState] = nextDistance;
        prev[nextState] = state;
        heap.push(nextDistance, nextState);
      }
    }
  }

  if (bestGoalState < 0) return fallbackRoute(start, end);

  const chain: Point[] = [];
  let current = bestGoalState;
  while (current >= 0) {
    const dir = current % 3;
    const cell = (current - dir) / 3;
    const ix = cell % nx;
    const iy = Math.floor(cell / nx);
    chain.push({ x: xs[ix]!, y: ys[iy]! });
    current = prev[current]!;
  }
  chain.reverse();
  return simplify(chain);
}

function fallbackRoute(start: Point, end: Point): Point[] {
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  const points: Point[] =
    dx >= dy
      ? [start, { x: (start.x + end.x) / 2, y: start.y }, { x: (start.x + end.x) / 2, y: end.y }, end]
      : [start, { x: start.x, y: (start.y + end.y) / 2 }, { x: end.x, y: (start.y + end.y) / 2 }, end];
  return simplify(points);
}
