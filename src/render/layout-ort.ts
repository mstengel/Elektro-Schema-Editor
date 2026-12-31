import { resolveProjectDefinitions } from '../domain/definitions';
import { buildSpaceIndex, spaceDisplayName, spaceLocationLabel } from '../domain/spaces';
import type { Project, ProjectNode, Space } from '../domain/types';
import { routeOrthogonal, type Point, type Rect } from './router';
import {
  computeBounds,
  type DiagramLayout,
  type DiagramLayoutOptions,
  type LayoutContainer,
  type LayoutEdge,
  type LayoutNode,
} from './layout-types';

const DEVICE_W = 164;
const DEVICE_H = 56;
const DEVICE_GAP = 10;
const ROOM_HEADER = 28;
const ROOM_PAD = 12;
const ROOM_MIN_W = 196;
const ROOM_GAP_X = 18;
const ROOM_GAP_Y = 18;
const FLOOR_HEADER = 34;
const FLOOR_PAD = 14;
const FLOOR_GAP = 20;
const BUILDING_HEADER = 42;
const BUILDING_PAD = 16;
const BUILDING_GAP_X = 32;

interface RoomBox {
  space: Space;
  devices: ProjectNode[];
  cols: number;
  width: number;
  height: number;
  relX: number;
  relY: number;
}

interface FloorBox {
  key: string;
  floor: Space | null;
  label: string;
  sublabelBase: string;
  rooms: RoomBox[];
  width: number;
  height: number;
  relX: number;
  relY: number;
  deviceCount: number;
}

interface BuildingBox {
  key: string;
  building: Space | null;
  label: string;
  floors: FloorBox[];
  width: number;
  height: number;
  x: number;
  y: number;
  deviceCount: number;
}

function ancestorOfKind(
  space: Space,
  kind: Space['kind'],
  byId: ReadonlyMap<string, Space>,
): Space | null {
  const seen = new Set<string>([space.id]);
  let current: Space | undefined = space;
  while (current) {
    if (current.kind === kind) return current;
    const parentId: string | undefined = current.parent_id;
    if (!parentId || seen.has(parentId)) break;
    seen.add(parentId);
    current = byId.get(parentId);
  }
  return null;
}

/**
 * Ortsansicht: Gebäude → Geschoss → Raum als kompaktes Raster. Geräte stehen
 * nach Raum gruppiert (ohne technische Container), farblich nach Gewerk; Kabel
 * werden nur auf Wunsch als orthogonale Leitungen eingezeichnet.
 */
export function computeOrtLayout(project: Project, options: DiagramLayoutOptions): DiagramLayout {
  const spaceIndex = buildSpaceIndex(project.spaces);
  const spaceById = spaceIndex.byId;
  const aspect =
    Number.isFinite(options.canvasAspect) && options.canvasAspect > 0
      ? Math.min(2.4, Math.max(0.55, options.canvasAspect))
      : 1.6;

  // 1) Sichtbare Geräte je Raum (erste Knoten-ID gewinnt).
  const firstNodes = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!firstNodes.has(node.id)) firstNodes.set(node.id, node);
  }
  const devicesByRoom = new Map<string, ProjectNode[]>();
  for (const node of firstNodes.values()) {
    if (options.filters.systems[node.system] === false) continue;
    if (options.filters.types[node.type] === false) continue;
    const room = spaceById.get(node.location_id);
    if (!room || room.kind !== 'room') continue;
    const list = devicesByRoom.get(room.id) ?? [];
    list.push(node);
    devicesByRoom.set(room.id, list);
  }

  // 2) Raumgruppen nach Geschoss/Gebäude aufbauen (nur Räume mit Geräten).
  const defs = resolveProjectDefinitions(project);
  const rankOf = (system: string): number => {
    const index = defs.systems.findIndex((entry) => entry.id === system);
    return index >= 0 ? index : defs.systems.length;
  };
  const floorGroups = new Map<
    string,
    { floor: Space | null; building: Space | null; buildingKey: string; floorsKey: string; rooms: RoomBox[] }
  >();
  for (const room of project.spaces) {
    if (room.kind !== 'room') continue;
    const devices = devicesByRoom.get(room.id);
    if (!devices || devices.length === 0) continue;
    const building = ancestorOfKind(room, 'building', spaceById);
    const floor = ancestorOfKind(room, 'floor', spaceById) ?? (building ? ancestorOfKind(building, 'floor', spaceById) : null);
    // Geschossfilter: ausgeblendetes Geschoss verbirgt seine Räume und Geräte.
    if (floor && options.filters.floors[floor.id] === false) continue;

    const buildingKey = building?.id ?? '__no_building__';
    const floorKey = `${buildingKey}::${floor?.id ?? '__no_floor__'}`;
    let group = floorGroups.get(floorKey);
    if (!group) {
      group = {
        floor,
        building,
        buildingKey,
        floorsKey: floorKey,
        rooms: [],
      };
      floorGroups.set(floorKey, group);
    }
    const sorted = [...devices].sort(
      (a, b) => rankOf(a.system) - rankOf(b.system) || a.id.localeCompare(b.id),
    );
    const count = sorted.length;
    // 1–3 Geräte einreihig, 4 Geräte 2×2, 5–9 Geräte dreispaltig: hält die
    // Raumkarten flach, damit die Ortsansicht nicht unnötig in die Höhe wächst.
    const cols = count <= 3 ? count : count <= 4 ? 2 : count <= 9 ? 3 : 4;
    const rows = Math.ceil(count / cols);
    const width = Math.max(
      ROOM_MIN_W,
      cols * DEVICE_W + (cols - 1) * DEVICE_GAP + ROOM_PAD * 2,
    );
    const height = ROOM_HEADER + rows * DEVICE_H + (rows - 1) * DEVICE_GAP + ROOM_PAD;
    group.rooms.push({ space: room, devices: sorted, cols, width, height, relX: 0, relY: 0 });
  }

  // 3) Räume je Geschoss als Shelf-Packing anordnen.
  interface FloorInfo {
    key: string;
    buildingKey: string;
    floor: Space | null;
    rooms: RoomBox[];
    width: number;
    height: number;
    deviceCount: number;
  }
  const floorInfos: FloorInfo[] = [];
  for (const [key, group] of floorGroups) {
    const rooms = group.rooms;
    const area = rooms.reduce((sum, room) => sum + room.width * room.height, 0);
    const maxRoomW = Math.max(...rooms.map((room) => room.width));
    // Breitere Zeilen anstreben als hoch (Faktor 4.4 ≈ 2:1-Zielverhältnis):
    // nutzt die Querformat-Leinwand besser aus, statt Räume untereinander zu stapeln.
    const targetWidth = Math.max(maxRoomW, Math.sqrt(area * aspect * 4.4));
    let cursorX = 0;
    let cursorY = 0;
    let rowWidth = 0;
    let rowHeight = 0;
    let maxRowWidth = 0;
    for (const room of rooms) {
      if (rowWidth > 0 && rowWidth + ROOM_GAP_X + room.width > targetWidth + 0.5) {
        maxRowWidth = Math.max(maxRowWidth, rowWidth);
        cursorX = 0;
        cursorY += rowHeight + ROOM_GAP_Y;
        rowWidth = 0;
        rowHeight = 0;
      }
      room.relX = FLOOR_PAD + cursorX;
      room.relY = FLOOR_HEADER + cursorY;
      cursorX += room.width + ROOM_GAP_X;
      rowWidth = cursorX - ROOM_GAP_X;
      rowHeight = Math.max(rowHeight, room.height);
    }
    maxRowWidth = Math.max(maxRowWidth, rowWidth);
    const label = group.floor ? spaceDisplayName(group.floor) : 'Ohne Geschoss';
    const labelWidth = Math.max(220, label.length * 8 + 140);
    const width = Math.max(FLOOR_PAD * 2 + maxRowWidth, labelWidth);
    const height = FLOOR_HEADER + cursorY + rowHeight + FLOOR_PAD;
    const deviceCount = rooms.reduce((sum, room) => sum + room.devices.length, 0);
    floorInfos.push({
      key,
      buildingKey: group.buildingKey,
      floor: group.floor,
      rooms,
      width,
      height,
      deviceCount,
    });
  }

  // 4) Geschosse je Gebäude untereinander anordnen.
  const buildingMap = new Map<string, BuildingBox>();
  for (const floor of floorInfos) {
    let box = buildingMap.get(floor.buildingKey);
    if (!box) {
      const sample = [...floorGroups.values()].find((group) => group.buildingKey === floor.buildingKey);
      const building = sample?.building ?? null;
      box = {
        key: floor.buildingKey,
        building,
        label: building ? spaceDisplayName(building) : 'Ohne Gebäude',
        floors: [],
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        deviceCount: 0,
      };
      buildingMap.set(floor.buildingKey, box);
    }
    box.floors.push({
      key: floor.key,
      floor: floor.floor,
      label: floor.floor ? spaceDisplayName(floor.floor) : 'Ohne Geschoss',
      sublabelBase: floor.floor?.code?.trim() ?? '',
      rooms: floor.rooms,
      width: floor.width,
      height: floor.height,
      relX: 0,
      relY: 0,
      deviceCount: floor.deviceCount,
    });
  }

  const containers: LayoutContainer[] = [];
  const nodes: LayoutNode[] = [];
  const nodeLayoutById = new Map<string, LayoutNode>();
  const roomRects = new Map<string, LayoutContainer>();
  const headerObstacles: Rect[] = [];
  let cursorBuildingX = 0;

  const buildings = [...buildingMap.values()];
  for (const box of buildings) {
    const maxFloorW = Math.max(...box.floors.map((floor) => floor.width));
    const innerWidth = Math.max(maxFloorW, box.label.length * 8 + 80);
    let floorY = BUILDING_HEADER;
    let deviceTotal = 0;
    const floorContainers: LayoutContainer[] = [];
    for (const floor of box.floors) {
      const floorWidth = Math.max(floor.width, innerWidth);
      const fx = BUILDING_PAD;
      const fy = floorY;
      const floorSpace: Space = floor.floor ?? {
        id: `${box.key}::${floor.key}`,
        kind: 'floor',
        name: floor.label,
      };
      const codePart = floor.sublabelBase ? `${floor.sublabelBase} · ` : '';
      const floorContainer: LayoutContainer = {
        id: floorSpace.id,
        space: floorSpace,
        kind: 'floor',
        label: floor.label,
        sublabel: `${codePart}${floor.rooms.length} ${
          floor.rooms.length === 1 ? 'Raum' : 'Räume'
        } · ${floor.deviceCount} ${floor.deviceCount === 1 ? 'Gerät' : 'Geräte'}`,
        x: box.x + fx,
        y: box.y + fy,
        width: floorWidth,
        height: floor.height,
        depth: 1,
        deviceCount: floor.deviceCount,
      };
      floorContainers.push(floorContainer);
      headerObstacles.push({
        x: floorContainer.x,
        y: floorContainer.y,
        width: floorContainer.width,
        height: FLOOR_HEADER,
      });

      for (const room of floor.rooms) {
        const rx = floorContainer.x + room.relX;
        const ry = floorContainer.y + room.relY;
        const code = spaceLocationLabel(room.space);
        const roomContainer: LayoutContainer = {
          id: room.space.id,
          space: room.space,
          kind: 'room',
          label: spaceDisplayName(room.space),
          sublabel: `${code} · ${room.devices.length} ${
            room.devices.length === 1 ? 'Gerät' : 'Geräte'
          }`,
          x: rx,
          y: ry,
          width: room.width,
          height: room.height,
          depth: 2,
          deviceCount: room.devices.length,
        };
        containers.push(roomContainer);
        roomRects.set(room.space.id, roomContainer);
        headerObstacles.push({
          x: rx,
          y: ry,
          width: room.width,
          height: ROOM_HEADER,
        });

        room.devices.forEach((node, index) => {
          const col = index % room.cols;
          const row = Math.floor(index / room.cols);
          const layoutNode: LayoutNode = {
            id: node.id,
            node,
            x: rx + ROOM_PAD + col * (DEVICE_W + DEVICE_GAP),
            y: ry + ROOM_HEADER + row * (DEVICE_H + DEVICE_GAP),
            width: DEVICE_W,
            height: DEVICE_H,
            depth: 3,
            parentId: null,
            collapsed: false,
            collapsedHiddenCount: 0,
            childIds: [],
            descendantCount: 0,
            ports: [],
            roomId: room.space.id,
            roomLabel: code || spaceDisplayName(room.space),
            roomName: spaceDisplayName(room.space),
            interfaces: [],
            ghost: false,
          };
          nodes.push(layoutNode);
          nodeLayoutById.set(node.id, layoutNode);
        });
      }
      floorY += floor.height + FLOOR_GAP;
      deviceTotal += floor.deviceCount;
    }

    const buildingWidth = innerWidth + BUILDING_PAD * 2;
    const buildingHeight = floorY - FLOOR_GAP + BUILDING_PAD;
    box.x = cursorBuildingX;
    box.y = 0;
    box.width = buildingWidth;
    box.height = buildingHeight;
    box.deviceCount = deviceTotal;

    const buildingSpace: Space = box.building ?? {
      id: '__no_building__',
      kind: 'building',
      name: box.label,
    };
    containers.unshift({
      id: buildingSpace.id,
      space: buildingSpace,
      kind: 'building',
      label: box.label,
      sublabel: `${box.floors.length} ${
        box.floors.length === 1 ? 'Geschoss' : 'Geschosse'
      } · ${deviceTotal} ${deviceTotal === 1 ? 'Gerät' : 'Geräte'}`,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      depth: 0,
      deviceCount: deviceTotal,
    });
    headerObstacles.push({
      x: box.x,
      y: box.y,
      width: box.width,
      height: BUILDING_HEADER,
    });
    containers.push(...floorContainers);
    cursorBuildingX += buildingWidth + BUILDING_GAP_X;
  }

  // 5) Kabel nur auf Wunsch (orthogonal um Geräte und Kopfzeilen herum).
  const edges: LayoutEdge[] = [];
  const visibleEdgeIds = new Set<string>();
  const visibleNodeIds = new Set(nodeLayoutById.keys());
  if (options.showCables && nodes.length > 0) {
    const deviceRects: Rect[] = nodes.map((node) => ({
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    }));
    const allObstacles: Rect[] = [...deviceRects, ...headerObstacles];
    const seenEdgeIds = new Set<string>();
    for (const edge of project.edges) {
      if (seenEdgeIds.has(edge.id)) continue;
      const fromLayout = nodeLayoutById.get(edge.from);
      const toLayout = nodeLayoutById.get(edge.to);
      if (!fromLayout || !toLayout || fromLayout.id === toLayout.id) continue;
      seenEdgeIds.add(edge.id);
      const fromRect: Rect = {
        x: fromLayout.x,
        y: fromLayout.y,
        width: fromLayout.width,
        height: fromLayout.height,
      };
      const toRect: Rect = {
        x: toLayout.x,
        y: toLayout.y,
        width: toLayout.width,
        height: toLayout.height,
      };
      const start = anchorToward(fromRect, toRect);
      const end = anchorToward(toRect, fromRect);
      const sameRect = (a: Rect, b: Rect) =>
        a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
      const obstacles = allObstacles.filter(
        (rect) => !sameRect(rect, fromRect) && !sameRect(rect, toRect),
      );
      let points: Point[];
      try {
        points = routeOrthogonal(start, end, { obstacles, clearance: 8, bendPenalty: 26 });
      } catch {
        points = [start, end];
      }
      const fromNode = fromLayout.node;
      const toNode = toLayout.node;
      const isInterface = fromNode.system !== toNode.system;
      edges.push({
        id: edge.id,
        edge,
        kind: isInterface ? 'cable-interface' : 'cable',
        points,
        fromPort: null,
        toPort: null,
        ringId: edge.ring_id,
        fromSystem: isInterface ? fromNode.system : undefined,
        toSystem: isInterface ? toNode.system : undefined,
        label: edge.ring_id ? `Ring ${edge.ring_id}` : undefined,
      });
      visibleEdgeIds.add(edge.id);
    }
    edges.sort((a, b) => a.id.localeCompare(b.id));
  }

  // Container-Reihenfolge: Gebäude, Geschosse, Räume (jeweils stabil).
  containers.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.id.localeCompare(b.id);
  });

  const bounds = computeBounds(nodes, containers, edges);
  return {
    viewMode: 'ort',
    nodes,
    edges,
    containers,
    rings: [],
    bounds,
    visibleNodeIds,
    visibleEdgeIds,
    ports: new Map(),
    ghostNodeIds: new Set(),
    totalNodes: project.nodes.length,
    totalEdges: project.edges.length,
    hiddenNodeCount: project.nodes.length - visibleNodeIds.size,
    hiddenEdgeCount: project.edges.length - visibleEdgeIds.size,
    collapsedHiddenCount: 0,
  };
}

/** Randpunkt eines Rechtecks in Richtung eines anderen Rechtecks. */
function anchorToward(from: Rect, toward: Rect): Point {
  const fromCx = from.x + from.width / 2;
  const fromCy = from.y + from.height / 2;
  const toCx = toward.x + toward.width / 2;
  const toCy = toward.y + toward.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) return { x: from.x + from.width, y: fromCy };
    return { x: from.x, y: fromCy };
  }
  if (dy >= 0) return { x: fromCx, y: from.y + from.height };
  return { x: fromCx, y: from.y };
}
