#!/usr/bin/env node
// ◆ Horno PRECIOS techados (ciclo 78, feature A4) ◆
// Extrae del PBF local de Geofabrik (regla 12: red frágil no frena el horneo)
// los predios con estacionamiento TECHADO de Uruguay: amenity=parking con
// parking=underground o multi-storey. Es el gatillo del auto-armado del modo
// indoor: a <150 m de uno de estos predios con el GPS muriendo, la app
// sugiere preparar el modo indoor (el sensor sugiere, el usuario confirma).
//
//   npm run techados -- --in img/qa76/pbf/uruguay-latest.osm.pbf \
//                       --out assets/parkings-techados.json
//
// Determinista como pois-uy.mjs: sort estable por (nombre, lat, lng),
// "generado" a día (dos corridas el mismo día dan bytes idénticos, regla 7),
// ways con centro del bounding box (igual al "out center" de Overpass).
import fs from "node:fs";
import path from "node:path";
import parseOSM from "osm-pbf-parser";

const argVal = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const argIn = argVal("--in") ?? "img/qa76/pbf/uruguay-latest.osm.pbf";
const argOut = argVal("--out") ?? "assets/parkings-techados.json";

const matchea = (t) =>
  t.amenity === "parking" && (t.parking === "underground" || t.parking === "multi-storey");

// ── Pase del PBF (mismo patrón del horno POI: coords de nodos + ways a bbox) ─
const coords = new Map(); // id nodo -> [lat, lon]
const ways = [];          // { tags, refs }
const puntos = [];        // { nombre, lat, lng, tipo }
let underground = 0, multiStorey = 0;

const t0 = Date.now();
fs.createReadStream(argIn)
  .pipe(parseOSM())
  .on("data", (items) => {
    for (const item of items) {
      if (item.type === "node") {
        coords.set(item.id, [item.lat, item.lon]);
        const t = item.tags ?? {};
        if (matchea(t)) {
          puntos.push({ nombre: String(t.name ?? "").trim(), lat: item.lat, lng: item.lon, tipo: t.parking });
          if (t.parking === "underground") underground++; else multiStorey++;
        }
      } else if (item.type === "way") {
        const t = item.tags ?? {};
        if (matchea(t)) {
          ways.push({ tags: t, refs: item.refs });
          if (t.parking === "underground") underground++; else multiStorey++;
        }
      }
    }
  })
  .on("finish", () => {
    let sinCoordenadas = 0;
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
        nombre: String(w.tags.name ?? "").trim(),
        lat: (latMin + latMax) / 2,
        lng: (lngMin + lngMax) / 2,
        tipo: w.tags.parking,
      });
    }

    // Orden estable (nombre, lat, lng) + redondeo a 6 decimales (~0,1 m):
    // JSON determinista y pequeño (75 predios).
    const predios = puntos
      .map((p) => [p.nombre, Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6)), p.tipo])
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2]);

    // ── Etiqueta de fuente honesta: fecha REAL del PBF (mtime si es "latest") ─
    const base = path.basename(argIn);
    const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
    let fechaDatos = null;
    const m = base.match(/uruguay-(\d{2})(\d{2})(\d{2})\./);
    if (m) {
      fechaDatos = `${m[3]}·${MESES[Number(m[2]) - 1]} 20${m[1]}`;
    } else {
      const mt = fs.statSync(argIn).mtime;
      fechaDatos = `${mt.getDate()}·${MESES[mt.getMonth()]} ${mt.getFullYear()}`;
    }

    const conNombre = predios.filter((p) => p[0]).length;
    const artefacto = {
      v: 1,
      generado: new Date().toISOString().slice(0, 10),
      datos: fechaDatos ?? "s/d",
      fuente: `OSM Uruguay (Geofabrik, datos ${fechaDatos ?? "s/d"}) — amenity=parking con parking=underground|multi-storey`,
      contadores: {
        underground: predios.filter((p) => p[3] === "underground").length,
        multiStorey: predios.filter((p) => p[3] === "multi-storey").length,
        conNombre,
        sinNombre: predios.length - conNombre,
      },
      predios,
    };
    fs.mkdirSync(path.dirname(argOut), { recursive: true });
    fs.writeFileSync(argOut, JSON.stringify(artefacto));

    const kb = (fs.statSync(argOut).size / 1024).toFixed(1);
    console.log(
      `parkings-techados.json v1: ${predios.length} predios (${kb} KB) · ` +
      `underground ${artefacto.contadores.underground} · multi-storey ${artefacto.contadores.multiStorey} · ` +
      `con nombre ${conNombre} · sin nombre ${artefacto.contadores.sinNombre} · ways sin nodos ${sinCoordenadas}`,
    );
    console.log(`PBF leído en ${Date.now() - t0} ms`);
    const muestras = predios.filter((p) => p[0]).slice(0, 8);
    for (const p of muestras) console.log(`  ${p[0]} · ${p[3]} · ${p[1]}, ${p[2]}`);
  });
