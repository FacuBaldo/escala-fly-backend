/**
 * Avance de la aplicación (EF-81): el recorrido con el producto abierto se ensancha
 * según el ancho de aplicación y se cruza con el lote.
 */

// Con más tiempo que este entre dos puntos no se sabe qué pasó en el medio: no cuenta
// como aplicado. El GPS manda un punto cada 2 a 5 s, así que tolera perder un par.
const HUECO_MAXIMO_SEGUNDOS = 15;

// Las rendijas de hasta 1 m entre dos franjas vecinas o contra el borde del lote son
// diferencia de proyección entre el plan y PostGIS o error del GPS, no zonas sin aplicar:
// entre franjas se rellenan y en el borde no se dibujan.
const RENDIJA_MAXIMA_METROS = 1;

/**
 * Cobertura sobre el lote de una o varias operaciones de la misma orden.
 * @param {Object} db - Cliente de Prisma o transacción
 * @param {string} loteId
 * @param {string[]} operacionIds
 */
const calcularCobertura = async (db, loteId, operacionIds) => {
  const [fila] = await db.$queryRaw`
    WITH lote AS (
      -- Zona UTM del lote, para medir en metros
      SELECT "geometria" AS geom,
        ((CASE WHEN ST_Y(ST_Centroid("geometria")) < 0 THEN 32700 ELSE 32600 END)
          + LEAST(60, FLOOR((ST_X(ST_Centroid("geometria")) + 180) / 6) + 1))::int AS srid
      FROM "Lote" WHERE "id" = ${loteId}
    ),
    puntos AS (
      SELECT p."operacionId", p."hora", p."punto", p."aplicando", op."anchoAplicacionMetros" AS ancho,
        ROW_NUMBER() OVER vuelo AS n,
        LEAD(p."punto") OVER vuelo AS siguiente,
        LEAD(p."hora") OVER vuelo - p."hora" AS espera
      FROM "PuntoOperacion" p JOIN "Operacion" op ON op."id" = p."operacionId"
      WHERE p."operacionId" = ANY(${operacionIds})
      WINDOW vuelo AS (PARTITION BY p."operacionId" ORDER BY p."hora")
    ),
    tramos AS (
      -- Tramos seguidos con el producto abierto comparten el mismo número de corrida
      SELECT *, n - ROW_NUMBER() OVER (PARTITION BY "operacionId" ORDER BY "hora") AS corrida
      FROM puntos
      WHERE "aplicando" AND siguiente IS NOT NULL AND espera <= make_interval(secs => ${HUECO_MAXIMO_SEGUNDOS})
    ),
    corridas AS (
      SELECT ancho, ST_MakeLine(array_agg("punto" ORDER BY "hora") || (array_agg(siguiente ORDER BY "hora" DESC))[1]) AS linea
      FROM tramos GROUP BY "operacionId", corrida, ancho
    ),
    franjas AS (
      SELECT ST_Union(ST_Buffer(ST_Transform(c.linea, l.srid), c.ancho / 2, 'endcap=flat join=round')) AS geom
      FROM corridas c CROSS JOIN lote l
    ),
    aplicado AS (
      SELECT ST_CollectionExtract(COALESCE(
        ST_Intersection(
          ST_Buffer(ST_Buffer(f.geom, ${RENDIJA_MAXIMA_METROS / 2}::float8), ${-RENDIJA_MAXIMA_METROS / 2}::float8),
          ST_Transform(l.geom, l.srid)
        ),
        ST_GeomFromText('POLYGON EMPTY', l.srid)
      ), 3) AS geom
      FROM franjas f CROSS JOIN lote l
    ),
    sin_aplicar AS (
      -- Achicar y volver a agrandar borra todo lo que mide menos que la rendija
      SELECT ST_CollectionExtract(ST_Intersection(
        resto.geom,
        ST_Buffer(ST_Buffer(resto.geom, ${-RENDIJA_MAXIMA_METROS / 2}::float8), ${RENDIJA_MAXIMA_METROS / 2}::float8, 'join=mitre')
      ), 3) AS geom
      FROM aplicado a CROSS JOIN lote l
        CROSS JOIN LATERAL (SELECT ST_Difference(ST_Transform(l.geom, l.srid), a.geom) AS geom) AS resto
    ),
    zonas AS (
      SELECT ST_Transform(a.geom, 4326) AS aplicado,
        ST_Transform(s.geom, 4326) AS sin_aplicar,
        ST_Area(l.geom::geography) AS metros_lote,
        ST_Area(a.geom) / NULLIF(ST_Area(ST_Transform(l.geom, l.srid)), 0) AS fraccion
      FROM aplicado a CROSS JOIN lote l CROSS JOIN sin_aplicar s
    )
    SELECT
      metros_lote / 10000 AS "hectareasLote",
      metros_lote * fraccion / 10000 AS "hectareasAplicadas",
      fraccion * 100 AS "porcentajeLote",
      (SELECT COALESCE(SUM(ST_Distance("punto"::geography, siguiente::geography)), 0) FROM puntos) AS "distanciaMetros",
      ST_AsGeoJSON(ST_Multi(aplicado), 7) AS "aplicado",
      ST_AsGeoJSON(ST_Multi(sin_aplicar), 7) AS "sinAplicar"
    FROM zonas;
  `;

  return { ...fila, aplicado: JSON.parse(fila.aplicado), sinAplicar: JSON.parse(fila.sinAplicar) };
};

module.exports = { HUECO_MAXIMO_SEGUNDOS, calcularCobertura };
