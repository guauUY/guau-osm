#!/usr/bin/env node
// ─── Sub-ciclo 56·T2: indice "Ir a..." nacional de lugares (place=*, OSM) ────
//     Pedido del usuario: que cada localidad, zona o balneario de la costa
//     sea buscable POR SU NOMBRE desde "Ir a..." al marcar un viaje. Con
//     red Nominatim ya los resuelve (medido: Solymar / Shangrila / El Pinar
//     salen como boundary/administrative con countrycodes=uy) pero SIN red
//     el indice offline solo traia Montevideo (mvd-index: calles/barrios/
//     POIs) + los 19 departamentos. Este tool bakea el corpus place=* de
//     nodos con nombre del PBF nacional de Geofabrik (fuente B de la casa,
//     ODbL): cero APIs con clave, 100% offline, determinista.
//
//     Decisiones MEDIDAS (probe img/qa56/probe-lugares-pbf.mjs sobre el
//     mismo PBF): nodos place+name = 2.532. Se incluyen los tipos de
//     destino (city/town/village/hamlet/suburb/neighbourhood/
//     municipality/locality) = 2.215; quedan FUERA con motivo: isolated_
//     dwelling 264 y farm 28 (casas/paradas de granja, no destinos),
//     state 19 y county 6 (los cubre el asset departamentos-uy.json) y
//     los islet/island/square/plot de ways 421 y rels 208 (no son
//     balnearios ni localidades; los homónimos de la costa ya existen
//     como nodos: los 3 objetivos SALTAN como nodo suburb).
//     kind del resultado = "place/<valor OsM>" → mergeSearch lo rankea
//     prio (place|boundary) por encima de calles homónimas (ciclo 25).
//
//     Uso: node tools/lugares-uy.mjs [--in img/qa53/pbf/uruguay-261031.osm.pbf]
//                                     [--out assets/lugares-uy.json]

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import parseOSM from "osm-pbf-parser";

const argVal = (f) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : null;
};
const argIn = argVal("--in") ?? "img/qa53/pbf/uruguay-261031.osm.pbf";
const argOut = argVal("--out") ?? "assets/lugares-uy.json";

const KINDS = new Set([
  "city", "town", "village", "hamlet", "suburb",
  "neighbourhood", "municipality", "locality",
]);
// Los 3 objetivos del pedido del usuario: SI no estan, el asset esta roto
// (salida de auditoria dura: el tool falla, no avisa y sigue).
const OBJETIVOS = new Set(["solymar", "shangrila", "el pinar"]);
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
// fecha de datos desde el nombre del archivo (patron pois-uy: nunca inventar)
const fechaDeDatos = (nom) => {
  const m = nom.match(/(\d{6})\.osm\.pbf$/);
  if (!m) return null;
  const d = m[1];
  return `20${d[0]}${d[1]}-${d[2]}${d[3]}-${d[4]}${d[5]}`;
};

const puntos = new Map(); // norm(nombre) -> entrada (sin dedupe geo: OSM manda)
const objetivoVistos = new Set();
let nodesTotal = 0;

const t0 = Date.now();
fs.createReadStream(argIn)
  .pipe(parseOSM())
  .on("data", (items) => {
    for (const it of items) {
      if (it.type !== "node") continue;
      nodesTotal++;
      const tags = it.tags ?? {};
      if (!tags.place || !tags.name || !KINDS.has(tags.place)) continue;
      const n = tags.name;
      const nn = norm(n);
      if (OBJETIVOS.has(nn)) objetivoVistos.add(nn);
      puntos.set(`${nn}|${it.lat.toFixed(5)}|${it.lon.toFixed(5)}`, {
        n, p: tags.place, lat: Math.round(it.lat * 1e5) / 1e5, lon: Math.round(it.lon * 1e5) / 1e5,
      });
    }
  })
  .on("end", () => {
    const data = fechaDeDatos(path.basename(argIn));
    const items = [...puntos.values()].sort(
      (a, b) => a.n.localeCompare(b.n, "es") || a.lat - b.lat || a.lon - b.lon,
    );
    const artefacto = {
      v: 1,
      depto: "UY",
      src: `OpenStreetMap via PBF nacional de Geofabrik (datos ${data ?? "s/d"}) — tools/lugares-uy.mjs`,
      builtAt: new Date().toISOString().slice(0, 10),
      items,
    };
    const cuerpo = JSON.stringify(artefacto);
    fs.mkdirSync(path.dirname(argOut), { recursive: true });
    // Doble escritura sha (regla de oro 7): dos pasadas byte a byte.
    fs.writeFileSync(argOut, cuerpo);
    const h1 = createHash("sha256").update(fs.readFileSync(argOut)).digest("hex");
    fs.writeFileSync(argOut, cuerpo);
    const h2 = createHash("sha256").update(fs.readFileSync(argOut)).digest("hex");
    if (h1 !== h2) { console.error("DETERMINISMO FALLIDO (sha distinto entre escrituras)"); process.exit(1); }

    const porTipo = {};
    for (const it of items) porTipo[it.p] = (porTipo[it.p] ?? 0) + 1;
    console.log(`lugares-uy.json: ${items.length} lugares de ${Object.keys(porTipo).length} tipos ` +
      `(${Object.entries(porTipo).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")})`);
    console.log(`asset: bytes=${fs.statSync(argOut).size} sha256=${h1.slice(0, 16)}… datos=${data ?? "s/d"} ` +
      `${(Date.now() - t0) / 1000 | 0}s ${nodesTotal} nodos vistos`);
    if (objetivoVistos.size !== OBJETIVOS.size) {
      console.error(`AUDITORIA FALLIDA: objetivos faltantes ${[...OBJETIVOS].filter((o) => !objetivoVistos.has(o)).join(", ")}`);
      process.exit(1);
    }
    console.log("objetivos presentes como nodo:", [...objetivoVistos].join(", "));
  })
  .on("error", (e) => {
    console.error("error parseando:", e.message);
    process.exit(1);
  });
