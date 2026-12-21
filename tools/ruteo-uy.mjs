#!/usr/bin/env node
// Capa diaria de atributos de ruteo desde el PBF de Geofabrik (OSM, ODbL).
// El grafo G3B1 va embebido en el APK; esta capa lo mantiene al día sin que
// el teléfono baje el PBF (regla 12): por cada vía drivable publica
// [wayId, oneway, maxspeed] con la MISMA normalización del horneado del grafo
// (tools/extract-uy.mjs + tools/_grafo-pack.mjs):
//   oneway: "yes" → 1, "-1" → -1, resto 0; defaults OSM rotonda/motorway.
//   maxspeed: tag plano (primer valor si hay ";"), 0 si falta o no es número.
// La app reconstruye el CSR dirigido y reaplica costos al cargar el grafo.
//
//   node tools/ruteo-uy.mjs --in uruguay-261220.osm.pbf --out work/out/ruteo-uy.json
import fs from "node:fs";
import path from "node:path";
import parseOSM from "osm-pbf-parser";

const argVal = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const argIn = argVal("--in") ?? "uruguay-latest.osm.pbf";
const argOut = argVal("--out") ?? "ruteo-uy.json";

// Mismas clases drivables que tools/extract-uy.mjs (DRIVABLE).
const DRIVABLE = new Set([
  "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link",
  "residential", "unclassified", "living_street", "service", "road", "track",
]);

const ways = [];
let waysSeen = 0;
const t0 = Date.now();
const parser = parseOSM();
fs.createReadStream(argIn)
  .pipe(parser)
  .on("data", (items) => {
    for (const item of items) {
      if (item.type !== "way") continue;
      waysSeen++;
      const t = item.tags ?? {};
      const clase = String(t.highway ?? "");
      if (!DRIVABLE.has(clase)) continue;
      let oneway = String(t.oneway ?? "");
      if (!oneway && String(t.junction ?? "") === "roundabout") oneway = "yes";
      if (!oneway && (clase === "motorway" || clase === "motorway_link")) oneway = "yes";
      const ow = oneway === "yes" ? 1 : oneway === "-1" ? -1 : 0;
      const v = Number(String(t.maxspeed ?? "").split(";")[0]);
      const ms = Number.isFinite(v) ? Math.min(65535, Math.max(0, Math.round(v))) : 0;
      ways.push([item.id, ow, ms]);
    }
  })
  .on("end", () => {
    // Sin timestamp: content-addressed, mismo PBF → mismo blob (la app solo
    // baja y reconstruye cuando cambian los atributos de verdad).
    const out = {
      v: 1,
      fuente: "OpenStreetMap ODbL · Geofabrik PBF",
      ways,
    };
    fs.mkdirSync(path.dirname(path.resolve(argOut)), { recursive: true });
    fs.writeFileSync(argOut, JSON.stringify(out));
    const bytes = fs.statSync(argOut).size;
    console.log(
      `${argOut}: ${ways.length} vías drivables de ${waysSeen} vías · ` +
      `${(bytes / 1e6).toFixed(1)} MB · ${((Date.now() - t0) / 1000).toFixed(0)} s`,
    );
  })
  .on("error", (e) => {
    console.error("error parseando:", e.message);
    process.exit(1);
  });
