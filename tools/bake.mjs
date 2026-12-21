#!/usr/bin/env node
// Horneado diario de los 6 artefactos OSM de Uruguay y publicación
// content-addressed en GitHub Pages. El teléfono NUNCA baja el PBF: este
// script corre en el job (o a mano), deja `blobs/<sha256>.json` inmutables y
// escribe `latest.json` AL FINAL (rename atómico). Retención: 2 generaciones.
//
//   node tools/bake.mjs --pbf uruguay-261219.osm.pbf \
//     [--asse unidades_asistenciales.geojson] [--pages pages] [--out work/out] \
//     [--prev pages/latest.json] [--pbf-last-modified "..."] [--pbf-etag "..."] \
//     [--pbf-url "..."] [--pbf-fecha 2026-12-19]
//
// Fail-closed: si un horno falla, un JSON no parsea, un conteo cae >20% contra
// la generación previa o faltan ASSE/MinTur/Overture, no se publica nada.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argVal = (flag, def = null) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};

const PBF = path.resolve(argVal("--pbf", ""));
if (!PBF || !fs.existsSync(PBF)) {
  console.error("bake: falta --pbf <archivo.osm.pbf> (o no existe)");
  process.exit(1);
}
const ASSE = argVal("--asse") ? path.resolve(argVal("--asse")) : null;
if (ASSE && !fs.existsSync(ASSE)) {
  console.error(`bake: no existe --asse ${ASSE}`);
  process.exit(1);
}
const PAGES = path.resolve(argVal("--pages", "pages"));
const OUT = path.resolve(argVal("--out", "work/out"));
const PREV = path.resolve(argVal("--prev", path.join(PAGES, "latest.json")));
const BASE = argVal("--base-url", "https://guauuy.github.io/guau-osm").replace(/\/+$/, "");
const PBF_URL = argVal("--pbf-url");
const PBF_LM = argVal("--pbf-last-modified");
const PBF_ETAG = argVal("--pbf-etag");
const PBF_FECHA_ARG = argVal("--pbf-fecha");

function fechaDePbf() {
  if (PBF_FECHA_ARG) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(PBF_FECHA_ARG)) {
      throw new Error(`--pbf-fecha inválida: ${PBF_FECHA_ARG}`);
    }
    return PBF_FECHA_ARG;
  }
  const m = path.basename(PBF).match(/uruguay-(\d{2})(\d{2})(\d{2})\./);
  if (m) return `20${m[1]}-${m[2]}-${m[3]}`;
  return new Date(fs.statSync(PBF).mtimeMs).toISOString().slice(0, 10);
}

function sha256Archivo(archivo) {
  return createHash("sha256").update(fs.readFileSync(archivo)).digest("hex");
}

function correr(herramienta, args) {
  console.log(`\n▶ ${herramienta} ${args.join(" ")}`);
  execFileSync(process.execPath, [path.join(RAIZ, "tools", herramienta), ...args], {
    cwd: RAIZ,
    stdio: "inherit",
  });
}

function leerJson(archivo) {
  return JSON.parse(fs.readFileSync(archivo, "utf8"));
}

function validar(nombre, json, archivo) {
  if (nombre === "pois-uy") {
    if (json.v !== 7) throw new Error(`${archivo}: se esperaba v7, vino v${json.v}`);
    if (!json.celdas || typeof json.celdas !== "object") throw new Error(`${archivo}: sin celdas`);
    if (!json.contadores || typeof json.contadores !== "object") throw new Error(`${archivo}: sin contadores`);
    if (json.datos === "s/d") throw new Error(`${archivo}: fecha de datos s/d`);
    for (const k of ["restaurantes", "supermercados", "hoteles", "farmacias", "salud", "parking", "insumos", "deportes", "varios"]) {
      if (!(k in json.contadores)) throw new Error(`${archivo}: falta contador ${k}`);
    }
    if (!/ASSE/.test(json.fuente ?? "")) throw new Error(`${archivo}: fuente sin ASSE`);
    if (!/MinTur/.test(json.fuente ?? "")) throw new Error(`${archivo}: fuente sin MinTur`);
    if (!/Overture/.test(json.fuente ?? "")) throw new Error(`${archivo}: fuente sin Overture`);
    let n = 0;
    for (const celda of Object.values(json.celdas)) {
      for (const lista of Object.values(celda)) {
        if (!Array.isArray(lista)) throw new Error(`${archivo}: celda con lista inválida`);
        n += lista.length;
      }
    }
    if (n < 15000) throw new Error(`${archivo}: solo ${n} POI (mínimo 15000)`);
    if ((json.contadores.hoteles ?? 0) < 1500) throw new Error(`${archivo}: hoteles ${json.contadores.hoteles} (mínimo 1500)`);
    if ((json.contadores.salud ?? 0) < 2000) throw new Error(`${archivo}: salud ${json.contadores.salud} (mínimo 2000)`);
    return n;
  }
  if (nombre === "estaciones-uy") {
    if (!Array.isArray(json.est) || json.est.length < 400) throw new Error(`${archivo}: estaciones ${json.est?.length ?? 0} (mínimo 400)`);
    return json.est.length;
  }
  if (nombre === "radares-osm-uy") {
    if (!Array.isArray(json.elements) || json.elements.length < 150) throw new Error(`${archivo}: radares ${json.elements?.length ?? 0} (mínimo 150)`);
    if (json.elements.some((e) => e?.tags?.highway !== "speed_camera")) throw new Error(`${archivo}: elemento que no es speed_camera`);
    return json.elements.length;
  }
  if (nombre === "lugares-uy") {
    if (!Array.isArray(json.items) || json.items.length < 1500) throw new Error(`${archivo}: lugares ${json.items?.length ?? 0} (mínimo 1500)`);
    return json.items.length;
  }
  if (nombre === "parkings-techados") {
    if (!Array.isArray(json.predios) || json.predios.length < 20) throw new Error(`${archivo}: parkings ${json.predios?.length ?? 0} (mínimo 20)`);
    return json.predios.length;
  }
  if (nombre === "ruteo-uy") {
    if (json.v !== 1) throw new Error(`${archivo}: se esperaba v1, vino v${json.v}`);
    if (!Array.isArray(json.ways) || json.ways.length < 80000) throw new Error(`${archivo}: vías ${json.ways?.length ?? 0} (mínimo 80000)`);
    for (const w of json.ways) {
      if (
        !Array.isArray(w) || w.length !== 3 ||
        !Number.isInteger(w[0]) || w[0] <= 0 ||
        (w[1] !== -1 && w[1] !== 0 && w[1] !== 1) ||
        !Number.isInteger(w[2]) || w[2] < 0 || w[2] > 65535
      ) throw new Error(`${archivo}: vía inválida ${JSON.stringify(w)}`);
    }
    return json.ways.length;
  }
  throw new Error(`bake: artefacto desconocido ${nombre}`);
}

const fecha = fechaDePbf();
const DEFS = [
  {
    nombre: "pois-uy",
    herramienta: "pois-uy.mjs",
    archivo: "pois-uy.json",
    args: ["--in", PBF, "--out", path.join(OUT, "pois-uy.json"), ...(ASSE ? ["--asse", ASSE] : [])],
  },
  {
    nombre: "estaciones-uy",
    herramienta: "estaciones-uy.mjs",
    archivo: "estaciones-uy.json",
    args: ["--in", PBF, "--out", path.join(OUT, "estaciones-uy.json")],
  },
  {
    nombre: "radares-osm-uy",
    herramienta: "radares-osm-uy.mjs",
    archivo: "radares-osm-uy.json",
    args: ["--in", PBF, "--out", path.join(OUT, "radares-osm-uy.json"), "--cosecha", fecha],
  },
  {
    nombre: "lugares-uy",
    herramienta: "lugares-uy.mjs",
    archivo: "lugares-uy.json",
    args: ["--in", PBF, "--out", path.join(OUT, "lugares-uy.json")],
  },
  {
    nombre: "parkings-techados",
    herramienta: "parkings-techados.mjs",
    archivo: "parkings-techados.json",
    args: ["--in", PBF, "--out", path.join(OUT, "parkings-techados.json")],
  },
  {
    nombre: "ruteo-uy",
    herramienta: "ruteo-uy.mjs",
    archivo: "ruteo-uy.json",
    args: ["--in", PBF, "--out", path.join(OUT, "ruteo-uy.json")],
  },
];

fs.mkdirSync(OUT, { recursive: true });
for (const d of DEFS) correr(d.herramienta, d.args);

const previo = (() => {
  try {
    return leerJson(PREV);
  } catch {
    return null;
  }
})();

const nuevos = {};
for (const d of DEFS) {
  const archivo = path.join(OUT, d.archivo);
  const json = leerJson(archivo);
  const count = validar(d.nombre, json, archivo);
  d.json = json;
  d.count = count;
  nuevos[d.nombre] = d;

  const antes = previo?.artefactos?.[d.nombre]?.count;
  if (Number.isFinite(antes) && antes > 0 && count < antes * 0.8) {
    throw new Error(`${d.nombre}: ${count} vs ${antes} previos (>20% de caída)`);
  }
}

// Guardia extra de capas oficiales: compara los contadores del POI previo.
const prevSha = previo?.artefactos?.["pois-uy"]?.sha256;
if (prevSha) {
  const blobPrevio = path.join(PAGES, "blobs", `${prevSha}.json`);
  if (fs.existsSync(blobPrevio)) {
    const viejo = leerJson(blobPrevio);
    for (const [k, v] of Object.entries(viejo.contadores ?? {})) {
      const ahora = nuevos["pois-uy"].json.contadores[k] ?? 0;
      if (Number.isFinite(v) && v > 0 && ahora < v * 0.8) {
        throw new Error(`pois-uy: ${k} ${ahora} vs ${v} previos (>20% de caída)`);
      }
    }
  }
}

fs.mkdirSync(path.join(PAGES, "blobs"), { recursive: true });
const artefactos = {};
for (const d of DEFS) {
  const bytes = fs.readFileSync(path.join(OUT, d.archivo));
  const sha = createHash("sha256").update(bytes).digest("hex");
  const blob = path.join(PAGES, "blobs", `${sha}.json`);
  if (!fs.existsSync(blob)) fs.writeFileSync(blob, bytes);
  artefactos[d.nombre] = {
    sha256: sha,
    bytes: bytes.length,
    count: d.count,
    url: `${BASE}/blobs/${sha}.json`,
  };
}

const manifiesto = {
  v: 1,
  generado: new Date().toISOString(),
  pbf: {
    fecha,
    lastModified: PBF_LM || null,
    etag: PBF_ETAG || null,
    url: PBF_URL || null,
    sha256: sha256Archivo(PBF),
    bytes: fs.statSync(PBF).size,
  },
  artefactos,
};

fs.writeFileSync(path.join(PAGES, ".nojekyll"), "");
const tmp = path.join(PAGES, "latest.tmp.json");
const destino = path.join(PAGES, "latest.json");
fs.writeFileSync(tmp, JSON.stringify(manifiesto));
try {
  fs.renameSync(tmp, destino);
} catch {
  // Windows: rename sobre un archivo existente puede dar EPERM.
  fs.rmSync(destino, { force: true });
  fs.renameSync(tmp, destino);
}

// Retención: generación nueva + la anterior. Un cliente con el manifiesto
// anterior todavía puede bajar sus blobs; el resto se borra.
const vivos = new Set(Object.values(artefactos).map((a) => a.sha256));
for (const a of Object.values(previo?.artefactos ?? {})) {
  if (a?.sha256) vivos.add(a.sha256);
}
const blobsDir = path.join(PAGES, "blobs");
for (const f of fs.readdirSync(blobsDir)) {
  if (!f.endsWith(".json")) continue;
  const sha = f.slice(0, -5);
  if (!vivos.has(sha)) fs.rmSync(path.join(blobsDir, f), { force: true });
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`\nbake OK · PBF ${fecha} · ${manifiesto.pbf.bytes} B · ${manifiesto.pbf.sha256.slice(0, 16)}…`);
for (const d of DEFS) {
  const a = artefactos[d.nombre];
  console.log(`  ${d.nombre.padEnd(20)} ${String(a.count).padStart(6)} · ${kb(a.bytes).padStart(10)} · ${a.sha256.slice(0, 16)}…`);
}
console.log(`  latest.json -> ${destino}`);
