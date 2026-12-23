const { calcularCobertura } = require("./cobertura");

/**
 * Resumen que se guarda en la operación al finalizar. La duración va del primer punto
 * al último (hora del vuelo), no por reloj: una simulación acelerada ×50 tiene que
 * informar lo que habría durado el vuelo.
 */
const calcularResumen = async (tx, operacionId) => {
  const { orden } = await tx.operacion.findUnique({
    where: { id: operacionId },
    select: { orden: { select: { loteId: true } } }
  });
  const { hectareasAplicadas, porcentajeLote, distanciaMetros } = await calcularCobertura(tx, orden.loteId, [operacionId]);
  const [{ duracionSegundos }] = await tx.$queryRaw`
    SELECT COALESCE(EXTRACT(EPOCH FROM MAX("hora") - MIN("hora")), 0)::float8 AS "duracionSegundos"
    FROM "PuntoOperacion" WHERE "operacionId" = ${operacionId};
  `;
  return { hectareasAplicadas, porcentajeLote, distanciaMetros, duracionSegundos };
};

module.exports = { calcularResumen };
