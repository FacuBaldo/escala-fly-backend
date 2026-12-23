/**
 * Distancia y duración del vuelo a partir de sus puntos. La duración va del primer
 * punto al último (hora del vuelo), no por reloj: una simulación acelerada ×50 tiene
 * que informar lo que habría durado el vuelo.
 */
const calcularResumen = async (tx, operacionId) => {
  const [fila] = await tx.$queryRaw`
    SELECT
      COALESCE(ST_Length(ST_MakeLine(p."punto" ORDER BY p."hora")::geography), 0) AS "distanciaMetros",
      COALESCE(EXTRACT(EPOCH FROM MAX(p."hora") - MIN(p."hora")), 0)::float8 AS "duracionSegundos"
    FROM "PuntoOperacion" p
    WHERE p."operacionId" = ${operacionId};
  `;
  return { distanciaMetros: fila.distanciaMetros, duracionSegundos: fila.duracionSegundos };
};

module.exports = { calcularResumen };
