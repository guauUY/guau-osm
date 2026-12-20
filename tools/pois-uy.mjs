#!/usr/bin/env node
// EXTRACTOR POI de Uruguay v2 (ciclo 76) -> v3 (ciclo 82) -> v4/v5 (ciclo 85)
// -> v7 (ciclo 135): PBF de Geofabrik + capas oficiales + snapshot Overture
// Maps -> pois-uy.json. v7 suma Overture (Places release 2026-11-18.0, CDLA
// Permissive 2.0) con named-first (OSM solo aporta filas con nombre).
// department_store entra a supermercados (12 negocios reales medidos). v4:
// 3 secciones nuevas del usuario (Insumos/Deportes/Varios) con paridad 1:1.
// v5 (mismo ciclo 85): selectores de las 3 nuevas AMPLIADOS con tags medidos
// contra el PBF real (img/qa85/candidatos-tags.mjs): craft (aserraderos/
// herrerias/carpinterias/metalicas) en Insumos, dance/dojo/golf/water_park/
// horse_riding/escape_game en Deportes, y 24 shops de retail en Varios.
// SND (83 plazas de deportes, WFS IDE-Uy) medida y DESCARTADA: decision del
// usuario (queda documentada en docs/MEJORAS-CICLO-2026.md §33).
// Continúa el ciclo 45·B (patrón grafo: un artefacto
// compacto generado de antemano e incluido en la app) con dos novedades
// medidas contra Organic Maps (docs/MEJORAS-CICLO-2026.md §28.78):
//
//   1. Selectores AMPLIADOS, paridad 1:1 con POI_CATEGORIAS de src/data/pois.ts
//      (mismas 6 categorías del usuario, ni una más): cafeterías/comida
//      rápida/bares entran a restaurantes, shop=convenience (el almacén
//      uruguayo) a supermercados, guest_house/apartment a hoteles,
//      dentistas/veterinarias/healthcare=* a salud y parking de motos.
//      4.082 -> 7.119 POI OSM nacional.
//   2. Capas OFICIALES horneadas (patrón fuel/carga del ciclo 75, keyless):
//      ASSE "Unidades asistenciales" (GeoJSON, salud) y MinTur "Alojamientos
//      Turísticos" (CSV sin encabezado, hoteles). +751 y +410 nuevas.
//
//   node tools/pois-uy.mjs --in uruguay-latest.osm.pbf --out assets/pois-uy.json \
//     [--asse unidades_asistenciales.geojson] [--mintur datos/mintur-uy.json]
//
// ASSE: sin --asse baja del catálogo oficial (sin clave); con flag usa copia
// local (bake reproducible, regla 12 espíritu: red frágil no frena el horneo).
// MinTur: el endpoint oficial está caído (DNS muerto, verificado 20·dic·2026);
// por defecto usa `datos/mintur-uy.json` (snapshot oficial del 11·nov·2026,
// ver README). --mintur acepta el snapshot JSON o el CSV original.
//
// Dedupes (medidos, no ad-hoc):
//   · intra-OSM: mismo slug, mismo nombre norm <=5 m -> sale (duplicado
//     node/way del mismo local).
//   · intra-oficial: mismo origen, mismo nombre norm <=40 m -> sale.
//   · oficial manda: fila OSM de la MISMA categoría <=120 m de una oficial
//     con nombre compatible (o sin nombre) -> sale la OSM: el registro
//     oficial manda (nombre/dirección verificada por el Estado).
//
// Paridad con la consulta viva: node + way con centro del bounding box
// (igual al `out center` de Overpass); relations fuera, igual que el módulo.
// Índice espacial: geohash-4 del MISMO algoritmo B32 que lib/geohash.ts.
import fs from "node:fs";
import path from "node:path";
import parseOSM from "osm-pbf-parser";

const argVal = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const argIn = argVal("--in") ?? "uruguay-latest.osm.pbf";
const argOut = argVal("--out") ?? "assets/pois-uy.json";
const argAsse = argVal("--asse");   // copia local del GeoJSON de ASSE (opcional)
const argMintur = argVal("--mintur") ?? "datos/mintur-uy.json"; // snapshot local o CSV original
const argOverture = argVal("--overture") ?? "datos/overture-uy.json"; // snapshot Overture (obligatorio en v7)

// ── URLs oficiales (catálogo de datos abiertos del Estado, sin clave) ───────
const ASSE_URL =
  "https://catalogodatos.gub.uy/dataset/221eb86a-e895-4eec-8e88-b01e36ca7c13/resource/56ef20ed-7c9d-4df5-9210-18a3405b1361/download/unidades_asistenciales.geojson";
const MINTUR_URL = "http://apps.mintur.gub.uy/datosAbiertos/alojamientosTuristicosCSV.php";

// ── Categorías: paridad 1:1 con POI_CATEGORIAS de src/data/pois.ts (76) ─────
// Set membership sobre el valor COMPLETO del tag = mismo `^(...)$` de la
// regex Overpass. La letra es la clave corta de la celda del JSON.
const AMEN_R = new Set(["restaurant", "fast_food", "cafe", "food_court", "pub", "bar", "biergarten"]);
const SHOP_S = new Set(["supermarket", "convenience", "greengrocer", "hypermarket", "department_store"]);
const TUR_H = new Set(["hotel", "motel", "hostel", "guest_house", "apartment", "resort"]);
const AMEN_F = new Set(["pharmacy"]);
const AMEN_M = new Set(["hospital", "clinic", "doctors", "dentist", "veterinary"]);
const HC_M = new Set(["doctor", "dentist", "physiotherapist", "laboratory", "midwife", "psychotherapist", "optometrist", "nurse"]);
const AMEN_P = new Set(["parking", "motorcycle_parking", "parking_entrance"]);
// 85: 3 categorias nuevas (nombre del usuario) con el MISMO estatuto: paridad
// 1:1 con POI_CATEGORIAS. Insumos = ferreteria/barraca/corralon + maderas +
// pinturas + electricidad/plomeria ("todo lo relacionado a ellas"). Deportes =
// gimnasios/clubes/canchas/natatorios/estadios/estaciones al aire libre.
// Varios = bazares/viveros/floristerias/comercios varios que faltaban.
const SHOP_I = new Set(["hardware", "doityourself", "building_materials", "trade", "paint", "timber", "electrical", "plumber"]);
// v5: oficios medidos en el PBF (aserraderos 42, herrerias 20, carpinterias
// 18, metalicas 6 = +86 crudos). craft=* es clave propia, no shop=*.
const CRAFT_I = new Set(["carpenter", "sawmill", "blacksmith", "metal_construction"]);
// v5: bailes/dojo/golf/parques acuaticos/equitacion/escape (58 crudos);
// natatorios privados (swimming_pool 343) y canchas sport=* ya cubiertas
// por pitch quedan fuera (medido, no inventado).
const LEI_D = new Set(["fitness_centre", "sports_centre", "sports_hall", "stadium", "pitch", "fitness_station", "track", "dance", "golf_course", "water_park", "horse_riding", "escape_game"]);
const AMEN_D = new Set(["dojo"]);
const CLUB_D = new Set(["football", "soccer", "basketball", "tennis", "volleyball", "rugby", "sport", "yacht", "bowls"]);
// v5: retail general medido en el PBF (+1.460 crudos: ropa/calzado/opticas/
// electronica/librerias/celulares/mascotas/joyerias...), decision del
// usuario: "Varios" pasa a ser el comercio general estilo Google Maps.
const SHOP_V = new Set(["gift", "variety_store", "nursery", "garden_centre", "florist", "houseware", "furniture", "antiques", "second_hand", "appliance", "clothes", "shoes", "optician", "electronics", "stationery", "mobile_phone", "computer", "books", "pet", "jewelry", "baby_goods", "toys", "musical_instrument", "fishing", "party", "bed", "carpet", "curtain", "ticket", "coffee", "chocolate", "wool", "camera", "video_games"]);

const CATS = [
  { slug: "restaurantes", letra: "r", match: (t) => AMEN_R.has(t.amenity) },
  { slug: "supermercados", letra: "s", match: (t) => SHOP_S.has(t.shop) },
  { slug: "hoteles", letra: "h", match: (t) => TUR_H.has(t.tourism) },
  { slug: "farmacias", letra: "f", match: (t) => AMEN_F.has(t.amenity) },
  { slug: "salud", letra: "m", match: (t) => AMEN_M.has(t.amenity) || HC_M.has(t.healthcare) },
  { slug: "parking", letra: "p", match: (t) => AMEN_P.has(t.amenity) },
  { slug: "insumos", letra: "i", match: (t) => SHOP_I.has(t.shop) || CRAFT_I.has(t.craft) },
  { slug: "deportes", letra: "d", match: (t) => LEI_D.has(t.leisure) || CLUB_D.has(t.club) || AMEN_D.has(t.amenity) },
  { slug: "varios", letra: "v", match: (t) => SHOP_V.has(t.shop) },
];
const CAT_POR_SLUG = new Map(CATS.map((c) => [c.slug, c]));
const CAT_POR_LETRA = new Map(CATS.map((c) => [c.letra, c]));

// ── geohash-4 (mismo algoritmo B32 que src/lib/geohash.ts) ──────────────────
const B32 = "0123456789bcdefghjkmnpqrstuvwxyz";
function geohash4(lat, lng) {
  let latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  let hash = "", even = true, bit = 0, ch = 0;
  while (hash.length < 4) {
    if (even) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) { ch = (ch << 1) + 1; lngMin = mid; } else { ch = ch << 1; lngMax = mid; }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) { ch = (ch << 1) + 1; latMin = mid; } else { ch = ch << 1; latMax = mid; }
    }
    even = !even;
    if (++bit === 5) { hash += B32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}

// ── geod/geo helpers ────────────────────────────────────────────────────────
const K_TIERRA = 6371000;
function haversine(a, b) {
  const k = Math.PI / 180;
  const dLat = (b.lat - a.lat) * k, dLng = (b.lng - a.lng) * k;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * k) * Math.cos(b.lat * k) * Math.sin(dLng / 2) ** 2;
  return 2 * K_TIERRA * Math.asin(Math.sqrt(x));
}
/** Normal para comparar nombres: sin acentos, mayúsculas, solo letras y
 *  dígitos separados por un espacio ("Policlínica Juanicó" = "POLICLINICA
 *  JUANICO"). Nunca se usa para INVENTAR texto: solo para deduplicar. */
const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
/** Nombre compatible: igualdad normalizada o contención (corta >= 4). */
function nombreCompat(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [corta, larga] = a.length <= b.length ? [a, b] : [b, a];
  return corta.length >= 4 && larga.includes(corta);
}
/** CSV una línea con comillas (RFC4180 básico: comilla doble escapada). */
function parseCSVLine(linea) {
  const cols = [];
  let cur = "", enq = false;
  for (let i = 0; i < linea.length; i++) {
    const ch = linea[i];
    if (enq) {
      if (ch === '"') {
        if (linea[i + 1] === '"') { cur += '"'; i++; }
        else enq = false;
      } else cur += ch;
    } else if (ch === '"') enq = true;
    else if (ch === ",") { cols.push(cur); cur = ""; }
    else cur += ch;
  }
  cols.push(cur);
  return cols;
}
// Recorte de Uruguay (el CSV/GeoJSON oficiales pueden traer filas de afuera).
const EN_URUGUAY = (p) =>
  Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
  p.lat < -29.8 && p.lat > -36 && p.lng < -52.9 && p.lng > -58.7;

/** Capa oficial: copia local (--asse/--mintur) o baja de la URL (sin clave). */
async function cargarOficial(nombre, url, copiaLocal) {
  if (copiaLocal) {
    console.log(`${nombre}: copia local ${copiaLocal}`);
    return fs.readFileSync(copiaLocal, nombre === "ASSE" ? "utf8" : "latin1");
  }
  console.log(`${nombre}: bajando ${url}`);
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) {
    throw new Error(
      `${nombre} HTTP ${r.status} — bajar a mano y pasar --${nombre.toLowerCase()} <archivo>`,
    );
  }
  return nombre === "ASSE" ? await r.text() : Buffer.from(await r.arrayBuffer()).toString("latin1");
}

// ── Pase del PBF ────────────────────────────────────────────────────────────
const coords = new Map(); // id de nodo -> [lat, lon] (delta ya resuelto por el parser)
const ways = [];          // vías con etiqueta de POI: { slug, tags, refs }
let puntos = [];          // nodos POI: { slug, nombre, lat, lng }
let nodesSeen = 0;
let waysSeen = 0;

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
            puntos.push({
              slug: cat.slug,
              nombre: String(tags.name ?? "").trim(),
              lat: item.lat,
              lng: item.lon,
            });
            break; // un SELECTOR por elemento: la primera categoría que matchea
          }
        }
      } else if (item.type === "way") {
        waysSeen++;
        const tags = item.tags ?? {};
        for (const cat of CATS) {
          if (cat.match(tags)) {
            ways.push({ slug: cat.slug, tags, refs: item.refs });
            break;
          }
        }
        // relations: igual que la consulta viva del módulo (node + way), fuera
      }
    }
  })
  .on("finish", async () => {
    try {
      // Ways POI → centro del bounding box (igual al "out center" de Overpass:
      // estacionamientos y predios de hoteles quedan en su punto medio).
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
          slug: w.slug,
          nombre: String(w.tags.name ?? "").trim(),
          lat: (latMin + latMax) / 2,
          lng: (lngMin + lngMax) / 2,
        });
      }
      // Named-first (v7): OSM solo aporta filas con nombre.
      puntos = puntos.filter((p) => p.nombre !== "");
      const crudos = puntos.length;

      // ── Capas oficiales ──────────────────────────────────────────────────
      // ASSE (GeoJSON Point [lng,lat], props Nombre/Categoria/Depto/Localidad/
      // Direccion/Telefono) -> salud ("m"). MinTur (CSV sin encabezado,
      // lat col 17 / lng col 18) -> hoteles ("h").
      const textoAsse = await cargarOficial("ASSE", ASSE_URL, argAsse);
      const asse = [];
      for (const f of JSON.parse(textoAsse).features ?? []) {
        const p = {
          slug: "salud",
          nombre: String(f.properties?.Nombre ?? "").trim(),
          lat: f.geometry?.coordinates?.[1],
          lng: f.geometry?.coordinates?.[0],
        };
        if (EN_URUGUAY(p)) asse.push(p);
      }
      const textoMin = fs.readFileSync(argMintur, "utf8");
      const mintur = [];
      if (argMintur.toLowerCase().endsWith(".json")) {
        const snap = JSON.parse(textoMin);
        if (!Array.isArray(snap.filas)) throw new Error(`snapshot MinTur sin filas: ${argMintur}`);
        console.log(`MinTur: snapshot local ${argMintur} (captura ${snap.captura ?? "s/d"}, ${snap.filas.length} filas)`);
        for (const [nombre, lat, lng] of snap.filas) {
          const p = { slug: "hoteles", nombre: String(nombre ?? "").trim(), lat, lng };
          if (EN_URUGUAY(p)) mintur.push(p);
        }
      } else {
        console.log(`MinTur: CSV local ${argMintur}`);
        for (const linea of textoMin.split(/\r?\n/)) {
          if (!linea.trim()) continue;
          const c = parseCSVLine(linea);
          const p = {
            slug: "hoteles",
            nombre: String(c[1] ?? "").trim(),
            lat: Number(c[17]),
            lng: Number(c[18]),
          };
          if (EN_URUGUAY(p)) mintur.push(p);
        }
      }

      // ── Dedup 1: intra-OSM (mismo slug, mismo nombre norm, <=5 m) ───────
      // Orden determinista: dentro de cada slug, los de igual nombre norm
      // quedan contiguos y el dedup es estable.
      const porSlugOrden = (a, b) =>
        a.slug.localeCompare(b.slug) ||
        a.norm.localeCompare(b.norm) ||
        a.lat - b.lat || a.lng - b.lng;
      for (const p of puntos) p.norm = norm(p.nombre);
      puntos.sort(porSlugOrden);
      const osmDedup = [];
      for (const p of puntos) {
        const prev = osmDedup[osmDedup.length - 1];
        if (prev && prev.slug === p.slug && prev.norm === p.norm && haversine(prev, p) <= 5) continue;
        osmDedup.push(p);
      }

      // ── Dedup 2: intra-oficial (mismo origen, mismo nombre, <=40 m) ─────
      const dedupOficial = (lista) => {
        for (const p of lista) p.norm = norm(p.nombre);
        lista.sort((a, b) => a.norm.localeCompare(b.norm) || a.lat - b.lat || a.lng - b.lng);
        const out = [];
        for (const p of lista) {
          const prev = out[out.length - 1];
          if (prev && prev.norm === p.norm && haversine(prev, p) <= 40) continue;
          out.push(p);
        }
        return out;
      };
      const asseDedup = dedupOficial(asse);
      const minturDedup = dedupOficial(mintur);
      const oficiales = asseDedup.concat(minturDedup);

      // ── Dedup 3: oficial manda (OSM misma categoría <=120 m, nombre
      //    compatible o sin nombre) ────────────────────────────────────────
      const oficialesPorSlug = new Map();
      for (const p of oficiales) {
        const lista = oficialesPorSlug.get(p.slug) ?? [];
        lista.push(p);
        oficialesPorSlug.set(p.slug, lista);
      }
      const osmFinal = [];
      let absorbidos = 0;
      for (const p of osmDedup) {
        const ofi = oficialesPorSlug.get(p.slug) ?? [];
        let choca = false;
        for (const q of ofi) {
          if (haversine(p, q) > 120) continue;
          if (p.norm === "" || nombreCompat(p.norm, q.norm)) { choca = true; break; }
        }
        if (choca) absorbidos++;
        else osmFinal.push(p);
      }

      // ── Capa Overture Maps (snapshot local, v7) ─────────────────────────
      // Dedup medido: Overture se descarta a ≤30 m de una fila base de la
      // misma letra o a ≤150 m con el mismo nombre normalizado; intra-
      // Overture ≤80 m misma letra+nombre. El snapshot ya viene depurado y
      // sin confianza: el orden estable conserva la primera fila.
      const ov = JSON.parse(fs.readFileSync(argOverture, "utf8"));
      const ovRelease = ov.release ?? "s/d";
      if (!Array.isArray(ov.filas)) throw new Error(`snapshot Overture sin filas: ${argOverture}`);
      const overture = [];
      for (const [letra, nombre, lat, lng] of ov.filas) {
        const cat = CAT_POR_LETRA.get(letra);
        const nom = String(nombre ?? "").trim();
        const p = { slug: cat?.slug, nombre: nom, lat, lng, norm: norm(nom) };
        if (!cat || !nom || !EN_URUGUAY(p)) continue;
        overture.push(p);
      }
      overture.sort((a, b) =>
        a.slug.localeCompare(b.slug) || a.norm.localeCompare(b.norm) ||
        a.lat - b.lat || a.lng - b.lng || a.nombre.localeCompare(b.nombre));
      const ovDedup = [];
      for (const p of overture) {
        const prev = ovDedup[ovDedup.length - 1];
        if (prev && prev.slug === p.slug && prev.norm === p.norm && haversine(prev, p) <= 80) continue;
        ovDedup.push(p);
      }
      const baseFilas = osmFinal.concat(oficiales);
      const ovFinal = [];
      for (const p of ovDedup) {
        let choca = false;
        for (const q of baseFilas) {
          // pre-filtro de caja (~150 m) antes del haversine
          if (Math.abs(q.lat - p.lat) > 0.0016 || Math.abs(q.lng - p.lng) > 0.002) continue;
          if (q.slug === p.slug && haversine(p, q) <= 30) { choca = true; break; }
          if (q.norm === p.norm && haversine(p, q) <= 150) { choca = true; break; }
        }
        if (!choca) ovFinal.push(p);
      }
      console.log(
        `overture: snapshot ${overture.length} filas · intra -${overture.length - ovDedup.length} · ` +
        `contra base -${ovDedup.length - ovFinal.length} = ${ovFinal.length} (release ${ovRelease})`,
      );

      // ── Índice por celda geohash-4 ──────────────────────────────────────
      // Tuple mínimo por POI: [nombre, lat, lng] (6 decimales ≈ 11 cm). El
      // nombre vacío = "sin nombre" y el rotulo honesto lo agrega la app.
      const final = baseFilas.concat(ovFinal);
      const contadores = Object.fromEntries(CATS.map((c) => [c.slug, 0]));
      const celdas = {};
      for (const p of final) {
        contadores[p.slug]++;
        const cat = CAT_POR_SLUG.get(p.slug);
        const k = geohash4(p.lat, p.lng);
        const celda = (celdas[k] ??= {});
        const lista = (celda[cat.letra] ??= []);
        lista.push([p.nombre, Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))]);
      }
      // Orden estable dentro de cada lista (nombre, luego posición): el JSON
      // queda determinista y el diff del repo limpio entre corridas.
      for (const celda of Object.values(celdas)) {
        for (const lista of Object.values(celda)) {
          lista.sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2]);
        }
      }

      // ── Etiqueta de fuente honesta: fecha REAL del PBF de Geofabrik ─────
      // "uruguay-261028.osm.pbf" -> "28·oct 2026". Con "latest" (la descarga
      // de QA), la fecha honesta es la de la COPIA local: mtime del archivo.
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

      const artefacto = {
        // v7 (ciclo 135): híbrido OSM (solo con nombre) + ASSE + MinTur +
        // Overture Maps Places. Mismos selectores y dedupe oficiales v5.
        v: 7,
        generado: new Date().toISOString().slice(0, 10),
        datos: fechaDatos ?? "s/d",
        // El loader lo muestra tal cual en la hoja de POI: honestidad ante todo.
        fuente:
          `OSM Uruguay (Geofabrik, datos ${fechaDatos ?? "s/d"})` +
          " + ASSE (unidades asistenciales, oficial)" +
          " + MinTur (alojamientos turísticos habilitados, oficial)" +
          ` + Overture Maps (Places release ${ovRelease}, CDLA Permissive 2.0: Meta, Microsoft, Foursquare, Uberall)`,
        contadores,
        celdas,
      };
      fs.mkdirSync(path.dirname(argOut), { recursive: true });
      fs.writeFileSync(argOut, JSON.stringify(artefacto));

      const mb = (fs.statSync(argOut).size / 1e6).toFixed(2);
      const porCat = Object.entries(contadores).map(([k, v]) => `${k} ${v}`).join(", ");
      console.log(
        `pois-uy.json v7: ${final.length} POI (${porCat})\n` +
        `  OSM crudos ${crudos} -> intra <=5 m -${crudos - osmDedup.length} -> oficial manda -${absorbidos} = ${osmFinal.length}\n` +
        `  ASSE ${asse.length} con geo -> intra -${asse.length - asseDedup.length} = ${asseDedup.length} | ` +
        `MinTur ${mintur.length} con geo -> intra -${mintur.length - minturDedup.length} = ${minturDedup.length}\n` +
        `  ${Object.keys(celdas).length} celdas g4 · ${mb} MB · ` +
        `${(nodesSeen / 1e6).toFixed(1)} M nodos vistos · ${waysSeen} vías · sin coordenadas ${sinCoordenadas} · ` +
        `${((Date.now() - t0) / 1000).toFixed(0)} s · datos ${fechaDatos ?? "s/d"}`,
      );
    } catch (e) {
      console.error("error en el horneo:", e.message);
      process.exit(1);
    }
  })
  .on("error", (e) => {
    console.error("error parseando:", e.message);
    process.exit(1);
  });
