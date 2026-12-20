#!/usr/bin/env node
// ─── Ciclo 53 · Sub-B: ESTACIONES de Uruguay — PBF Geofabrik → asset ─────────
// Estaciones de combustible (amenity=fuel) y puntos de carga eléctrica
// (amenity=charging_station) del Uruguay entero desde el PBF nacional de
// Geofabrik (OSM, ODbL — fuente citada en docs/FUENTES-OFICIALES.md). 100%
// offline, sin claves, mismo patrón de la casa: un artefacto compacto
// generado de antemano (tools/pois-uy.mjs → assets/pois-uy.json, ciclo 45·B)
// que la app sembrá en la tabla `stations` al boot con source=osm-pbf y
// verified=0 — la capa "comunidad" de estaciones, igual que los radares OSM.
//
//   npm run estaciones -- --in img/qa53/pbf/uruguay-261031.osm.pbf --out assets/estaciones-uy.json
//
// Sin índice geohash (los POI del corto plazo lo necesitan; las estaciones
// van ARRIBA a SQLite): tuplas planas y estables
//
//   [id, nombre, brand, letra("f" fuel | "c" carga), lat, lng, powerKw, conectores]
//
// El dedupe (≤45 m mismo tipo, semillas/UTE de arriba primero) NO vive acá:
// lo hace la siembra src/data/sync.ts — el asset queda "lo que la fuente
// publica", la política de convivencia es del app. Streaming nodos → vías
// en UN pase con osm-pbf-parser, igual que extract-uy/pois-uy (osmium no
// publica binarios win64).
import fs from "node:fs";
import path from "node:path";
import parseOSM from "osm-pbf-parser";

const argVal = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const argIn = argVal("--in") ?? "uruguay-latest.osm.pbf";
const argOut = argVal("--out") ?? "assets/estaciones-uy.json";

// ── Categorías: amenity del tag OSM ──────────────────────────────────────────
const CATS = [
  { slug: "combustible", letra: "f", match: (t) => t.amenity === "fuel" },
  { slug: "carga", letra: "c", match: (t) => t.amenity === "charging_station" },
];

// ── Etiquetas de conectores: socket:* de OSM → nomenclatura de la app ───────
// (la misma de las semillas UTE/ANCAP: "CCS2,CHAdeMO,AC"). Lo que la comunidad
// no etiqueta sigue asi: el socket no publicado NO se adivina.
const CONECTOR = {
  type1: "AC",
  type1_cable: "AC",
  type2: "AC",
  type2_cable: "AC",
  type2_combo: "CCS2",
  tesla_supercharger_ccs: "CCS2",
  schuko: "AC",
  cee: "AC",
  cee_blue: "AC",
  cee_red: "AC",
  chademo: "CHAdeMO",
  nacs: "NACS",
  tesla_destination: "Tesla",
  tesla_supercharger: "Tesla",
};

function conectores(tags = {}) {
  const out = [];
  for (const key of Object.keys(tags)) {
    if (!key.startsWith("socket:")) continue;
    const sufijo = key.slice(7);
    // Sólo `socket:<tipo>` es el tipo de enchufe; `socket:X:output/current/...`
    // son atributos del enchufe (los kw los toma powerKw aparte).
    if (!sufijo || sufijo.includes(":")) continue;
    const nombre = CONECTOR[sufijo] ?? sufijo;
    if (!out.includes(nombre)) out.push(nombre);
  }
  return out.slice(0, 4).join(",");
}

// Potencia kW: tag `power` (kW) o la salida máxima declarada por enchufe.
// Lista separada "1;22;50" → primer valor; si no hay nada declarado → null
// (el UI muestra s/d, no inventa).
function powerKw(tags = {}) {
  let max = null;
  const toma = (raw) => {
    const v = Number(String(raw).replace(",", ".").trim().split(/[; ]/)[0]);
    if (Number.isFinite(v) && v > 0 && (max === null || v > max)) max = v;
  };
  if (tags.power) toma(tags.power);
  for (const key of Object.keys(tags)) {
    if (key.startsWith("socket:") && key.endsWith(":output")) toma(tags[key]);
  }
  return max;
}

// ── Pase del PBF ─────────────────────────────────────────────────────────────
const coords = new Map(); // id de nodo -> [lat, lon] (delta ya resuelto por el parser)
const ways = [];          // vías estación: { id, nombre, brand, letra, kw, con, refs }
const nodos = [];         // nodos estación (>= vías: cargadores son nodos casi siempre)
let nodesSeen = 0;
let waysSeen = 0;
let porCat = Object.fromEntries(CATS.map((c) => [c.slug, 0]));

const t0 = Date.now();
fs.createReadStream(argIn)
  .pipe(parseOSM())
  .on("data", (items) => {
    for (const item of items) {
      if (item.type === "node") {
        nodesSeen++;
        coords.set(item.id, [item.lat, item.lon]);
        const tags = item.tags ?? {};
        for (const cat of CATS) {
          if (cat.match(tags)) {
            nodos.push({
              id: `osm-node-${item.id}`,
              nombre: String(tags.name ?? "").trim(),
              brand: String(tags.brand ?? tags.operator ?? "").trim(),
              letra: cat.letra,
              kw: cat.letra === "c" ? powerKw(tags) : null,
              con: cat.letra === "c" ? conectores(tags) : "",
              lat: item.lat,
              lng: item.lon,
            });
            porCat[cat.slug]++;
            break; // un SELECTOR por elemento: la primera categoría que matchea
          }
        }
      } else if (item.type === "way") {
        waysSeen++;
        const tags = item.tags ?? {};
        for (const cat of CATS) {
          if (cat.match(tags)) {
            ways.push({
              id: `osm-way-${item.id}`,
              nombre: String(tags.name ?? "").trim(),
              brand: String(tags.brand ?? tags.operator ?? "").trim(),
              letra: cat.letra,
              kw: cat.letra === "c" ? powerKw(tags) : null,
              con: cat.letra === "c" ? conectores(tags) : "",
              refs: item.refs,
            });
            porCat[cat.slug]++;
            break;
          }
        }
        // relations: igual que la consulta viva del módulo de POI, fuera
      }
    }
  })
  .on("finish", () => {
    // Ways estación → centro del bounding box (igual al "out center" de
    // Overpass: el predio pierde su forma, queda su punto medio).
    let sinCoordenadas = 0;
    const puntos = [...nodos];
    for (const w of ways) {
      let latMin = Infinity, latMax = -Infinity, lngMin = Infinity, lngMax = -Infinity;
      let vale = false;
      for (const ref of w.refs) {
        const c = coords.get(ref);
        if (!c) continue;
        vale = true;
        if (c[0] < latMin) latMin = c[0];
        if (c[0] > latMax) latMax = c[0];
        if (c[1] < lngMin) lngMin = c[1];
        if (c[1] > lngMax) lngMax = c[1];
      }
      if (!vale) { sinCoordenadas++; continue; }
      puntos.push({
        id: w.id, nombre: w.nombre, brand: w.brand, letra: w.letra, kw: w.kw, con: w.con,
        lat: (latMin + latMax) / 2,
        lng: (lngMin + lngMax) / 2,
      });
    }

    // ── Tuple plana: [id, nombre, brand, letra, lat(6dec), lng(6dec), kw, con] ─
    const est = puntos.map((p) => [
      p.id,
      p.nombre,
      p.brand,
      p.letra,
      Number(p.lat.toFixed(6)),
      Number(p.lng.toFixed(6)),
      p.kw === null ? null : Math.round(p.kw * 10) / 10,
      p.con,
    ]);

    // Orden estable por id: el JSON queda determinista entre corridas.
    est.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    // ── Etiqueta de fuente honesta: fecha REAL del PBF de Geofabrik ─────────
    // El nombre del archivo la trae: uruguay-261031.osm.pbf → "31·oct 2026".
    const base = path.basename(argIn);
    const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
    let fechaDatos = null;
    const m = base.match(/uruguay-(\d{2})(\d{2})(\d{2})\./);
    if (m) {
      const dia = m[3];           // YYMMDD: 26=2026 · 10=oct · 31=día
      const mes = MESES[Number(m[2]) - 1];
      fechaDatos = `${dia}·${mes} 20${m[1]}`;
    }

    const artefacto = {
      v: 1,
      generado: new Date().toISOString().slice(0, 10),
      datos: fechaDatos ?? "s/d",
      fuente: `OSM Uruguay (Geofabrik, datos ${fechaDatos ?? "s/d"}) · ODbL`,
      contadores: porCat,
      est,
    };
    fs.mkdirSync(path.dirname(argOut), { recursive: true });
    fs.writeFileSync(argOut, JSON.stringify(artefacto));

    const mb = (fs.statSync(argOut).size / 1e6).toFixed(2);
    const conNombre = est.filter((t) => t[1] !== "").length;
    console.log(
      `estaciones-uy.json: ${est.length} estaciones (${Object.entries(porCat).map(([k, v]) => `${k} ${v}`).join(", ")}) · con nombre ${conNombre} · ${mb} MB · ` +
      `${(nodesSeen / 1e6).toFixed(1)} M nodos vistos · ${waysSeen} vías · sin coordenadas ${sinCoordenadas} · ` +
      `${((Date.now() - t0) / 1000).toFixed(0)} s · datos ${fechaDatos ?? "s/d"}`,
    );
  })
  .on("error", (e) => {
    console.error("error parseando:", e.message);
    process.exit(1);
  });
