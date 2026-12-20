// Horno de la capa comunidad OSM nacional (ciclo 90, regla 26: la fuente nace
// en assets/) — nodos highway=speed_camera del PBF nacional de Geofabrik
// (ODbL, © OpenStreetMap contributors; fuente B de la casa mientras Overpass
// está caído). El asset es OVERPASS-SHAPED (elements[]): el parser canónico de
// la app (parseOsmSpeedCameras en src/data/osm.ts) lo lee SIN CAMBIOS y su
// canon de digest es el MISMO que syncOsmRadarsNow usa para `osm_sha` — semilla
// y sync diario convergen a la MISMA fila (mismo id osm_<node>), sin doble
// escritura divergente. Todas las filas entran verified=0 ("Sin verificar");
// nunca pisan una fila oficial (dedupe ≤ 45 m en app, regla del sync).
// Fail-fast: si el PBF no trae nodos, el horno NO escribe el asset.
//   node tools/radares-osm-uy.mjs [ruta/pbf] [cosecha]
//   node tools/radares-osm-uy.mjs --in <pbf> --out <json> [--cosecha YYYY-MM-DD]
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import parseOSM from "osm-pbf-parser";

const argVal = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const conFlags = process.argv.slice(2).some((a) => a.startsWith("--"));
const PBF =
  argVal("--in") ?? (conFlags ? "uruguay-latest.osm.pbf" : process.argv[2] ?? "img/qa90/pbf/uruguay-latest.osm.pbf");
const DESTINO = argVal("--out") ?? "assets/radares-osm-uy.json";

const parser = parseOSM();
const elements = [];
fs.createReadStream(PBF).pipe(parser).on("data", (items) => {
  for (const item of items) {
    if (item.type !== "node") continue;
    const t = item.tags ?? {};
    if (t.highway !== "speed_camera") continue;
    if (typeof item.lat !== "number" || typeof item.lon !== "number") continue;
    // tag COMPLETO: maxspeed, name/description/ref, direction, operator... el
    // parser de la app elige; el asset es la cosecha pura, no una opinión.
    elements.push({ type: "node", id: item.id, lat: item.lat, lon: item.lon, tags: t });
  }
});
await finished(parser);
if (elements.length === 0) throw new Error(`PBF sin nodos speed_camera: ${PBF} (horno abortado, asset no escrito)`);
elements.sort((a, b) => a.id - b.id); // orden estable por id: byte-estable entre corridas del mismo PBF

// fecha de la IMAGEN (no del reloj de la corrida): --cosecha, posicional 2 o mtime del PBF
const cosecha =
  argVal("--cosecha") ??
  (conFlags ? null : process.argv[3]) ??
  new Date(fs.statSync(PBF).mtimeMs).toISOString().slice(0, 10);
const asset = {
  fuente: "OpenStreetMap (ODbL) via Geofabrik uruguay-latest — capa comunidad, sin verificar",
  cosecha,
  elements,
};
fs.mkdirSync(path.dirname(DESTINO), { recursive: true });
fs.writeFileSync(DESTINO, JSON.stringify(asset, null, 1) + "\n");

const conLim = elements.filter((e) => isFinite(parseFloat(e.tags.maxspeed ?? "")));
console.log(`radares-osm-uy: ${elements.length} nodos speed_camera (cosecha ${cosecha}) -> ${DESTINO}`);
console.log(`  con maxspeed: ${conLim.length} · sin limite publicado: ${elements.length - conLim.length}`);
