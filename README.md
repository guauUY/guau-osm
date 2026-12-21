# guau-osm

Horneado diario de los artefactos de OpenStreetMap que usa la app **Guau**
(Uruguay). El teléfono **nunca baja el PBF**: este repositorio lo baja una vez
al día, hornea los JSON y los publica en GitHub Pages. La app solo consulta
`latest.json` y baja los blobs cuyo SHA-256 cambió.

## Artefactos

| nombre | contenido | fuente |
| --- | --- | --- |
| `pois-uy` | POI por celda geohash-4: restaurantes, supermercados, hoteles, farmacias, salud, parking, insumos, deportes y varios | OSM (nombrados) + ASSE + MinTur + Overture Maps |
| `estaciones-uy` | estaciones de combustible (`amenity=fuel`) y puntos de carga (`amenity=charging_station`) | OSM |
| `radares-osm-uy` | nodos `highway=speed_camera` con sus tags completos | OSM (capa comunidad, sin verificar) |
| `lugares-uy` | localidades, barrios y balnearios (`place=*` con nombre) | OSM |
| `parkings-techados` | `amenity=parking` con `parking=underground` o `multi-storey` | OSM |
| `ruteo-uy` | `[wayId, oneway, maxspeed]` de todas las vías drivables, con los mismos defaults OSM del grafo G3B1 | OSM |

## Estructura publicada

```
latest.json                 manifiesto de la generación activa
blobs/<sha256>.json         contenido inmutable, direccionado por SHA-256
.nojekyll                   GitHub Pages sirve los JSON tal cual
```

`latest.json` tiene esta forma (la app valida `v: 1` y los 6 nombres):

```json
{
  "v": 1,
  "generado": "2026-12-20T05:20:00.000Z",
  "pbf": {
    "fecha": "2026-12-19",
    "lastModified": "Sat, 19 Dec 2026 23:13:43 GMT",
    "etag": "\"365ad30-66304c69c4abc\"",
    "url": "https://download.geofabrik.de/south-america/uruguay/uruguay-261219.osm.pbf",
    "sha256": "55649457…",
    "bytes": 56995120
  },
  "artefactos": {
    "pois-uy": {
      "sha256": "…64 hex…",
      "bytes": 740000,
      "count": 17043,
      "url": "https://guauuy.github.io/guau-osm/blobs/….json"
    }
  }
}
```

`latest.json` se escribe **al final**, con rename atómico. Los blobs son
inmutables: si el contenido no cambió, su SHA-256 no cambia y la app no lo
vuelve a bajar. Se retienen **2 generaciones** (la nueva y la anterior).

## Cadencia y ahorro

GitHub Actions corre una vez al día (`05:17 UTC`) y también a mano
(`workflow_dispatch`). Antes de bajar nada hace un `HEAD` condicional al PBF de
Geofabrik y compara `Last-Modified` y `ETag` con `latest.json`:

- si no cambió, **no descarga, no hornea y no publica**;
- si cambió, baja el PBF (~57 MB) y el GeoJSON de ASSE, hornea los 6 artefactos
  y publica una generación nueva.

La app hace `GET` condicional de `latest.json` (`If-None-Match`): un `304` no
baja nada. Si hay generación nueva, baja solo los blobs con SHA distinto. El
peor caso de los 6 artefactos es ~3,0 MB raw / ~640 KB gzip (de los cuales
`ruteo-uy` es ~2,0 MB raw / ~330 KB gzip, y ni se baja si no cambió).

`ruteo-uy` es la capa diaria del grafo de ruteo: la app aplica `oneway` y
`maxspeed` sobre el G3B1 embebido (`assets/grafo-uy-v3.bin`) y reconstruye el
CSR dirigido al vuelo. Geometría, vías nuevas, nombres, restricciones y demás
atributos siguen viajando en el APK: para incorporarlos hay que rehornear el
grafo (`tools/extract-uy.mjs` → `tools/_grafo-v3.mjs` → `tools/_grafo-pack.mjs`
en el repo Guau).

## Fuentes y licencias

- **OpenStreetMap** — © OpenStreetMap contributors. Datos bajo
  [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  PBF nacional: [Geofabrik](https://download.geofabrik.de/south-america/uruguay.html).
- **ASSE** — “Unidades asistenciales”, catálogo oficial de datos abiertos de
  Uruguay. Se usa como capa oficial de salud; manda sobre OSM.
  `https://catalogodatos.gub.uy/.../unidades_asistenciales.geojson`
- **MinTur** — “Alojamientos turísticos habilitados”. El endpoint oficial
  (`apps.mintur.gub.uy`) está caído desde 2026 (DNS sin respuesta). Se usa el
  snapshot `datos/mintur-uy.json`: **606 filas** con nombre, latitud y longitud,
  captura **2026-11-11**, reconstruido desde el horno v5 y verificado contra
  OSM/ASSE el **2026-12-20**. No se inventa ningún alojamiento: si una fila no
  está en el snapshot, no se publica.
- **Overture Maps** — Places release **2026-11-18.0**, licencia
  [CDLA Permissive 2.0](https://cdla.dev/permissive-2-0/). Snapshot
  `datos/overture-uy.json` con 6.638 filas (las filas de `pois-uy` v7 que no
  venían de OSM/ASSE/MinTur). El horno re-aplica el dedup contra la base fresca:
  ≤30 m misma categoría o ≤150 m mismo nombre normalizado. Se atribuye a Meta,
  Microsoft, Foursquare y Uberall.

Las capas oficiales (ASSE, MinTur) **mandan** sobre OSM: una fila OSM de la
misma categoría a ≤120 m con nombre compatible se descarta. Las capas
comunitarias de OSM (radares, estaciones) nunca pisan una capa oficial de la
app; la política de convivencia vive en la app.

## Horneado local

Requiere Node.js 22+.

```bash
npm ci
node tools/bake.mjs \
  --pbf uruguay-261219.osm.pbf \
  --asse unidades_asistenciales.geojson \
  --pages pages \
  --pbf-last-modified "Sat, 19 Dec 2026 23:13:43 GMT" \
  --pbf-etag '"365ad30-66304c69c4abc"' \
  --pbf-fecha 2026-12-19
```

Sin `--asse`, `pois-uy.mjs` baja el GeoJSON oficial del catálogo. El snapshot de
MinTur y el de Overture se leen de `datos/` por defecto; no se baja nada de
esos dos orígenes en el horneado.

## Dedup de POI (medido, no ad-hoc)

- intra-OSM: mismo slug, mismo nombre normalizado, ≤5 m → sale el duplicado
  nodo/vía del mismo local;
- intra-oficial: mismo origen, mismo nombre, ≤40 m → sale;
- oficial manda: fila OSM de la misma categoría ≤120 m de una oficial con
  nombre compatible (o sin nombre) → sale la OSM;
- Overture: intra ≤80 m misma letra+nombre; contra la base ≤30 m misma
  categoría o ≤150 m mismo nombre normalizado → sale Overture.

El asset `pois-uy.json` de la app queda congelado como fallback de fábrica. La
generación diaria se aplica en runtime y solo si pasa las validaciones de
conteos (mínimos y caída máxima del 20% contra la generación anterior).
