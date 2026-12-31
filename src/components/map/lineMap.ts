/**
 * The map without a Google Maps key: the same flat line drawing, made in the browser.
 *
 * It offers the small part of the Google Maps API that GoogleMapBackground.tsx and
 * stationMapMarker.ts use, so both work on it unchanged. Leaflet does the dragging and zooming.
 * Land, borders and names are Natural Earth data (public domain) and come from this site itself,
 * so nothing here needs an account, a key or another server.
 */
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { feature, mesh } from "topojson-client";
import type { MultiLineString, Polygon, Position } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import countriesUrl from "world-atlas/countries-50m.json?url";
import placeNamesUrl from "../../assets/place-names.json?url";
import { LAND, LINE, NAME, SEA } from "./googleMapStyle";
import type {
  GoogleLatLngLiteral,
  GoogleMapInstance,
  GoogleMapOptions,
  GoogleMapsApi,
} from "./googleMapsTypes";

/** The outlines hold up to about here. It is close enough to pull stations in one city apart. */
const MAX_ZOOM = 12;
const TILE = 256;
/** Tiles overlap by this much, or a part-zoom shows hairlines between them. */
const OVERLAP = 1;
const NAME_SIZE = 11;
const NAME_GAP = 6;

type WorldTopology = Topology<{ countries: GeometryCollection; land: GeometryCollection }>;
/** Name, longitude, latitude, the zoom it appears at and, for a country, the zoom it leaves at. */
type PlaceName = [name: string, lng: number, lat: number, from: number, to?: number];

/** One outline, in pixels of the world at zoom 0, and the box it fills. */
interface Shape {
  path: Path2D;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface World {
  land: Shape[];
  borders: Shape[];
  names: PlaceName[];
}

/**
 * An outline that crosses the date line jumps from 180 to -180 there. This lets it run on past 180
 * instead. Antarctica goes all the way around, so it gets its bottom edge here.
 */
function unwrap(line: Position[]): Position[] {
  let turn = 0;
  const run = line.map(([lng, lat], i): Position => {
    const step = i === 0 ? 0 : lng - line[i - 1][0];
    if (step > 180) turn -= 360;
    else if (step < -180) turn += 360;
    return [lng + turn, lat];
  });
  const first = run[0][0];
  const last = run[run.length - 1][0];
  if (Math.abs(last - first) > 180) run.push([last, -90], [first, -90]);

  let west = Infinity;
  let east = -Infinity;
  for (const [lng] of run) {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  const shift = -360 * Math.round((west + east) / 720);
  return run.map(([lng, lat]) => [lng + shift, lat]);
}

/** The outline, and a copy on the other side of the world for the part that runs past the date line. */
function toShapes(lines: Position[][], close: boolean): Shape[] {
  const runs = lines.map(unwrap);
  const shape = toShape(runs, close);
  const shapes = [shape];
  for (const [isOver, turn] of [
    [shape.maxX > TILE, -360],
    [shape.minX < 0, 360],
  ] as const) {
    if (isOver) shapes.push(toShape(runs.map((run) => run.map(([lng, lat]) => [lng + turn, lat])), close));
  }
  return shapes;
}

function toShape(lines: Position[][], close: boolean): Shape {
  const shape = { path: new Path2D(), minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const line of lines) {
    line.forEach(([lng, lat], i) => {
      const { x, y } = L.CRS.EPSG3857.latLngToPoint(L.latLng(lat, lng), 0);
      if (i === 0) shape.path.moveTo(x, y);
      else shape.path.lineTo(x, y);
      shape.minX = Math.min(shape.minX, x);
      shape.minY = Math.min(shape.minY, y);
      shape.maxX = Math.max(shape.maxX, x);
      shape.maxY = Math.max(shape.maxY, y);
    });
    if (close) shape.path.closePath();
  }
  return shape;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Map data: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function loadWorld(): Promise<World> {
  const [topology, names] = await Promise.all([
    fetchJson<WorldTopology>(countriesUrl),
    fetchJson<PlaceName[]>(placeNamesUrl),
  ]);
  const land = feature(topology, topology.objects.land).features.flatMap(({ geometry }) => {
    if (geometry.type === "Polygon") return [(geometry as Polygon).coordinates];
    return geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  });
  // Only lines between two countries: like the Google drawing, the land tint draws the coast.
  const borders: MultiLineString = mesh(topology, topology.objects.countries, (a, b) => a !== b);
  return {
    land: land.flatMap((rings) => toShapes(rings, true)),
    borders: borders.coordinates.flatMap((line) => toShapes([line], false)),
    names,
  };
}

class LandLayer extends L.GridLayer {
  private readonly world: World;

  constructor(world: World) {
    super({ tileSize: TILE, maxZoom: MAX_ZOOM, keepBuffer: 3 });
    this.world = world;
  }

  protected createTile(coords: L.Coords): HTMLElement {
    const size = TILE + OVERLAP;
    const density = Math.min(3, Math.ceil(window.devicePixelRatio || 1) + 1);
    const canvas = document.createElement("canvas");
    canvas.width = size * density;
    canvas.height = size * density;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;

    const ctx = canvas.getContext("2d");
    if (ctx) {
      const scale = 2 ** coords.z;
      const left = (coords.x * TILE) / scale;
      const top = (coords.y * TILE) / scale;
      const span = size / scale;
      const inTile = (s: Shape) =>
        s.maxX >= left && s.minX <= left + span && s.maxY >= top && s.minY <= top + span;

      ctx.scale(scale * density, scale * density);
      ctx.translate(-left, -top);
      ctx.fillStyle = LAND;
      for (const shape of this.world.land) if (inTile(shape)) ctx.fill(shape.path, "evenodd");
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 0.6 / scale;
      ctx.lineJoin = "round";
      for (const shape of this.world.borders) if (inTile(shape)) ctx.stroke(shape.path);
    }

    // Leaflet sets the size of what it gets to 256 px, so the wider canvas sits in a box of its own.
    const tile = document.createElement("div");
    tile.append(canvas);
    return tile;
  }
}

class LineMap implements GoogleMapInstance {
  readonly overlays = new Set<LineOverlay>();
  private readonly map: L.Map;
  private readonly world: World;
  private readonly namePane: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly measure = document.createElement("canvas").getContext("2d");
  private shownNames: Array<{ el: HTMLElement; at: GoogleLatLngLiteral }> = [];
  /** Where a running zoom ends, so squares and names travel there with the land. */
  private zoomingTo: { center: L.LatLng; zoom: number } | null = null;
  /** Where a running pan ends: Google zooms in on that place, not on where the pan happens to be. */
  private panningTo: L.LatLng | null = null;

  constructor(world: World, el: HTMLElement, options: GoogleMapOptions) {
    this.world = world;
    el.style.background = options.backgroundColor ?? SEA;
    this.map = L.map(el, {
      center: options.center,
      zoom: options.zoom,
      minZoom: options.minZoom,
      maxZoom: Math.min(options.maxZoom ?? MAX_ZOOM, MAX_ZOOM),
      zoomSnap: 0,
      zoomControl: false,
      attributionControl: false,
      keyboard: false,
      worldCopyJump: true,
      // Around the world without end, but not past the poles.
      maxBounds: [
        [-85, -100_000],
        [85, 100_000],
      ],
      maxBoundsViscosity: 1,
    });
    this.namePane = this.map.createPane("names");
    this.namePane.style.zIndex = "300";
    this.namePane.style.pointerEvents = "none";
    this.map.addLayer(new LandLayer(world));

    this.map.on("zoomanim", (e: L.ZoomAnimEvent) => {
      this.zoomingTo = { center: e.center, zoom: e.zoom };
      this.redraw();
    });
    this.map.on("zoom", () => {
      this.zoomingTo = null;
      this.redraw();
    });
    this.map.on("moveend", () => {
      this.panningTo = null;
      this.chooseNames();
      this.redraw();
    });
    this.resizeObserver = new ResizeObserver(() => this.map.invalidateSize({ animate: false }));
    this.resizeObserver.observe(el);
    this.chooseNames();
  }

  getZoom() {
    return this.map.getZoom();
  }

  panTo(latLng: GoogleLatLngLiteral) {
    this.map.panTo(latLng);
    this.panningTo = L.latLng(latLng);
  }

  setZoom(zoom: number) {
    this.map.setView(this.panningTo ?? this.map.getCenter(), zoom);
  }

  setOptions({ minZoom, maxZoom }: Partial<GoogleMapOptions>) {
    if (minZoom !== undefined) this.map.setMinZoom(Math.min(minZoom, MAX_ZOOM));
    if (maxZoom !== undefined) this.map.setMaxZoom(Math.min(maxZoom, MAX_ZOOM));
  }

  remove() {
    this.resizeObserver.disconnect();
    this.map.remove();
  }

  get markerPane(): HTMLElement | undefined {
    return this.map.getPane("markerPane");
  }

  /** A place in pixels of the map pane, on the copy of the world nearest to the middle of the view. */
  toPixel({ lat, lng }: GoogleLatLngLiteral): L.Point {
    const { center, zoom } = this.zoomingTo ?? {
      center: this.map.getCenter(),
      zoom: this.map.getZoom(),
    };
    const near = L.latLng(lat, lng + 360 * Math.round((center.lng - lng) / 360));
    if (!this.zoomingTo) return this.map.latLngToLayerPoint(near);
    const pane = this.map.getPane("mapPane");
    const origin = this.map
      .project(center, zoom)
      .subtract(this.map.getSize().divideBy(2))
      .add(pane ? L.DomUtil.getPosition(pane) : L.point(0, 0))
      .round();
    return this.map.project(near, zoom).subtract(origin);
  }

  private redraw() {
    for (const overlay of this.overlays) overlay.draw();
    for (const { el, at } of this.shownNames) {
      const { x, y } = this.toPixel(at);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    }
  }

  /** The names that fit in and just around the view, the most important first. */
  private chooseNames() {
    const zoom = this.map.getZoom();
    const size = this.map.getSize();
    const view = L.bounds([-size.x / 2, -size.y / 2], [size.x * 1.5, size.y * 1.5]);
    const taken: L.Bounds[] = [];
    this.shownNames = [];

    for (const [name, lng, lat, from, to] of this.world.names) {
      if (from > zoom + 1 || (to !== undefined && to < zoom)) continue;
      const isCountry = to !== undefined;
      const at = { lat, lng };
      const middle = this.map.layerPointToContainerPoint(this.toPixel(at));
      if (!view.contains(middle)) continue;

      const half = L.point(this.widthOf(name, isCountry) / 2 + NAME_GAP, NAME_SIZE);
      const box = L.bounds(middle.subtract(half), middle.add(half));
      if (taken.some((other) => other.overlaps(box))) continue;
      taken.push(box);

      const el = document.createElement("span");
      el.className = isCountry ? "map-name map-name--country" : "map-name";
      el.style.color = NAME;
      el.textContent = name;
      this.shownNames.push({ el, at });
    }
    this.namePane.replaceChildren(...this.shownNames.map(({ el }) => el));
    this.redraw();
  }

  private widthOf(text: string, bold: boolean): number {
    if (!this.measure) return text.length * NAME_SIZE * 0.6;
    this.measure.font = `${bold ? 700 : 400} ${NAME_SIZE}px "Schibsted Grotesk", sans-serif`;
    return this.measure.measureText(text).width;
  }
}

/** Stands in for `google.maps.OverlayView`: stationMapMarker.ts puts its own three methods on it. */
class LineOverlay {
  private host: LineMap | null = null;

  onAdd() {}
  draw() {}
  onRemove() {}

  getPanes() {
    return { overlayMouseTarget: this.host?.markerPane };
  }

  getProjection() {
    const host = this.host;
    return host && { fromLatLngToDivPixel: (latLng: GoogleLatLngLiteral) => host.toPixel(latLng) };
  }

  setMap(map: LineMap | null) {
    if (this.host) {
      this.host.overlays.delete(this);
      this.onRemove();
    }
    this.host = map;
    if (map) {
      map.overlays.add(this);
      this.onAdd();
      this.draw();
    }
  }
}

export async function loadLineMap(): Promise<GoogleMapsApi> {
  const world = await loadWorld();
  return {
    maps: {
      event: {
        clearInstanceListeners: (instance) => {
          if (instance instanceof LineMap) instance.remove();
        },
      },
      Map: class extends LineMap {
        constructor(element: HTMLElement, options: GoogleMapOptions) {
          super(world, element, options);
        }
      },
      OverlayView: LineOverlay,
    },
  };
}
