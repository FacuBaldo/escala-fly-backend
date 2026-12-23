const { Prisma } = require("@prisma/client");
const prisma = require("../configs/prisma");
const { puedeVerOrden } = require("../utils/autorizacion");
const { normalizarTanda, parsearHora } = require("../utils/puntosOperacion");
const { isUniqueConstraint } = require("../utils/validacion");
const { calcularCobertura } = require("../services/operaciones/cobertura");
const { calcularResumen } = require("../services/operaciones/resumen");

/**
 * Operaciones de vuelo (Sprint 5, HU-08): el piloto registra el vuelo de una orden y el
 * encargado lo sigue. El modo real y la simulación usan esta misma API.
 *
 * Todas las transacciones bloquean primero la orden y después la operación, en ese
 * orden, para que iniciar, finalizar y cancelar a la vez no se traben entre sí.
 */

const MODOS = ["REAL", "SIMULACION"];
const ESTADOS_PARA_INICIAR = ["PLANIFICADA", "EN_EJECUCION"];
const LIMITE_PUNTOS = 2000;
const OPCIONES_TRANSACCION = { maxWait: 15000, timeout: 60000 };

const seleccion = {
  id: true,
  ordenId: true,
  pilotoId: true,
  modo: true,
  estado: true,
  anchoAplicacionMetros: true,
  iniciadaEn: true,
  finalizadaEn: true,
  ultimaSenalEn: true,
  hectareasAplicadas: true,
  porcentajeLote: true,
  distanciaMetros: true,
  duracionSegundos: true,
  piloto: { select: { id: true, nombre: true, apellido: true } },
  _count: { select: { puntos: true } }
};

const formatear = ({ _count, pilotoId, ...operacion }) => ({ ...operacion, cantidadPuntos: _count.puntos });

const leerOperacion = async (id) => {
  const operacion = await prisma.operacion.findUnique({ where: { id }, select: seleccion });
  return operacion && formatear(operacion);
};

/** Error que deshace la transacción y se responde con el estado HTTP indicado. */
class ErrorOperacion extends Error {
  constructor(status, message, datos = {}) {
    super(message);
    this.status = status;
    this.datos = datos;
  }
}

const responderError = (res, error, contexto, mensaje) => {
  if (error instanceof ErrorOperacion) {
    return res.status(error.status).json({ message: error.message, ...error.datos });
  }
  console.error(`Error al ${contexto}:`, error);
  return res.status(500).json({ message: mensaje });
};

const noExiste = () => new ErrorOperacion(404, "La operación no existe");
const cancelada = () => new ErrorOperacion(409, "La operación fue cancelada", { codigo: "OPERACION_CANCELADA" });

/** Operación que el usuario puede consultar; si no, 404 para no revelar que existe. */
const buscarOperacionVisible = async (req) => {
  const operacion = await prisma.operacion.findUnique({
    where: { id: req.params.id },
    select: { ...seleccion, orden: { select: { id: true, empresaId: true, pilotoId: true, clienteId: true, loteId: true } } }
  });
  const esSuya = operacion && req.auth.rol === "PILOTO" && operacion.pilotoId === req.auth.usuarioId;
  if (!operacion || !(esSuya || puedeVerOrden(req, operacion.orden))) throw noExiste();
  return operacion;
};

const buscarOrdenVisible = async (req) => {
  const orden = await prisma.ordenTrabajo.findUnique({
    where: { id: req.params.id },
    select: { id: true, empresaId: true, pilotoId: true, clienteId: true, loteId: true }
  });
  if (!orden || !puedeVerOrden(req, orden)) throw new ErrorOperacion(404, "La orden de trabajo no existe");
  return orden;
};

/** Bloquea la operación (y la orden si se pide) y comprueba que sea del piloto que la inició. */
const bloquearOperacionPropia = async (tx, req, { conOrden = false } = {}) => {
  const { id } = req.params;
  if (conOrden) {
    await tx.$queryRaw`
      SELECT o."id" FROM "OrdenTrabajo" o JOIN "Operacion" op ON op."ordenId" = o."id"
      WHERE op."id" = ${id} FOR UPDATE OF o;`;
  }
  const [operacion] = await tx.$queryRaw`
    SELECT "id", "ordenId", "pilotoId", "estado"::text AS "estado" FROM "Operacion" WHERE "id" = ${id} FOR UPDATE;`;
  if (!operacion || operacion.pilotoId !== req.auth.usuarioId) throw noExiste();
  if (operacion.estado === "CANCELADA") throw cancelada();
  return operacion;
};

/**
 * El trabajo real empezó si hay algún vuelo real o si la orden está en ejecución sin
 * vuelos: en ese caso el piloto usó "Iniciar trabajo". Una simulación no lo puede cerrar.
 */
const tieneTrabajoReal = async (tx, orden) => {
  const vuelos = await tx.operacion.findMany({ where: { ordenId: orden.id }, select: { modo: true } });
  return vuelos.some(({ modo }) => modo === "REAL") || (orden.estado === "EN_EJECUCION" && !vuelos.length);
};

/** POST /api/ordenes/:id/operaciones — Body: { modo } */
const iniciarOperacion = async (req, res) => {
  const { id: ordenId } = req.params;
  try {
    const modo = req.body?.modo;
    if (!MODOS.includes(modo)) {
      return res.status(400).json({ message: `El modo debe ser uno de: ${MODOS.join(", ")}` });
    }

    const { id } = await prisma.$transaction(async (tx) => {
      const [orden] = await tx.$queryRaw`
        SELECT "id", "pilotoId", "estado"::text AS "estado", "anchoAplicacionMetros"
        FROM "OrdenTrabajo" WHERE "id" = ${ordenId} FOR UPDATE;`;
      if (!orden || orden.pilotoId !== req.auth.usuarioId) {
        throw new ErrorOperacion(404, "La orden de trabajo no existe");
      }

      const enCurso = await tx.operacion.findFirst({ where: { ordenId, estado: "EN_CURSO" }, select: seleccion });
      if (enCurso) {
        throw new ErrorOperacion(409, "La orden ya tiene una operación en curso", {
          codigo: "OPERACION_EN_CURSO",
          operacion: formatear(enCurso)
        });
      }
      if (!ESTADOS_PARA_INICIAR.includes(orden.estado)) {
        throw new ErrorOperacion(409, `La orden está ${orden.estado.toLowerCase()} y no se puede iniciar`, {
          codigo: "ESTADO_ORDEN"
        });
      }
      if (modo === "SIMULACION" && await tieneTrabajoReal(tx, orden)) {
        throw new ErrorOperacion(409, "El trabajo real de la orden ya empezó y no se puede simular", {
          codigo: "TRABAJO_REAL_INICIADO"
        });
      }

      await tx.ordenTrabajo.update({ where: { id: ordenId }, data: { estado: "EN_EJECUCION" } });
      return tx.operacion.create({
        data: {
          ordenId,
          pilotoId: req.auth.usuarioId,
          modo,
          anchoAplicacionMetros: orden.anchoAplicacionMetros,
          iniciadaEn: new Date()
        },
        select: { id: true }
      });
    }, OPCIONES_TRANSACCION);

    return res.status(201).json(await leerOperacion(id));
  } catch (error) {
    // Red de seguridad: el índice único de la base no deja dos en curso
    if (isUniqueConstraint(error)) {
      return res.status(409).json({ message: "La orden ya tiene una operación en curso", codigo: "OPERACION_EN_CURSO" });
    }
    return responderError(res, error, "iniciar la operación", "No se pudo iniciar la operación");
  }
};

/** GET /api/ordenes/:id/operaciones */
const getOperacionesDeOrden = async (req, res) => {
  try {
    const orden = await buscarOrdenVisible(req);
    const operaciones = await prisma.operacion.findMany({
      where: { ordenId: orden.id },
      select: seleccion,
      orderBy: { iniciadaEn: "desc" }
    });
    return res.json(operaciones.map(formatear));
  } catch (error) {
    return responderError(res, error, "listar las operaciones", "No se pudieron cargar las operaciones");
  }
};

/** GET /api/operaciones/:id */
const getOperacion = async (req, res) => {
  try {
    const { orden, ...operacion } = await buscarOperacionVisible(req);
    return res.json(formatear(operacion));
  } catch (error) {
    return responderError(res, error, "obtener la operación", "No se pudo cargar la operación");
  }
};

/**
 * POST /api/operaciones/:id/puntos — Body: { puntos: [...] }
 * Acepta tandas repetidas (no duplica) y tardías: si la operación ya estaba finalizada,
 * guarda los puntos y recalcula el resumen.
 */
const agregarPuntos = async (req, res) => {
  try {
    const { puntos, error } = normalizarTanda(req.body?.puntos);
    if (error) return res.status(400).json({ message: error });

    const nuevos = await prisma.$transaction(async (tx) => {
      // El bloqueo también ordena las tandas simultáneas: el cursor del monitoreo depende
      // de que los puntos se confirmen en el mismo orden en que se numeran.
      const operacion = await bloquearOperacionPropia(tx, req);
      const ahora = new Date();

      const columna = (campo) => puntos.map((punto) => punto[campo]);
      const insertados = await tx.$executeRaw`
        INSERT INTO "PuntoOperacion" ("operacionId", "hora", "punto", "precisionMetros", "velocidadMs", "aplicando", "recibidoEn")
        SELECT ${operacion.id}, t.hora AT TIME ZONE 'UTC', ST_SetSRID(ST_MakePoint(t.lng, t.lat), 4326), t.prec, t.vel, t.aplicando,
          ${ahora.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        FROM unnest(
          ${puntos.map((punto) => punto.hora.toISOString())}::timestamptz[], ${columna("lng")}::float8[], ${columna("lat")}::float8[],
          ${columna("precisionMetros")}::float8[], ${columna("velocidadMs")}::float8[], ${columna("aplicando")}::boolean[]
        ) WITH ORDINALITY AS t(hora, lng, lat, prec, vel, aplicando, n)
        ORDER BY t.n
        ON CONFLICT ("operacionId", "hora") DO NOTHING;`;

      const resumen = operacion.estado === "FINALIZADA" && insertados > 0 ? await calcularResumen(tx, operacion.id) : {};
      await tx.operacion.update({ where: { id: operacion.id }, data: { ultimaSenalEn: ahora, ...resumen } });
      return insertados;
    }, OPCIONES_TRANSACCION);

    return res.json({
      recibidos: puntos.length,
      nuevos,
      repetidos: puntos.length - nuevos,
      operacion: await leerOperacion(req.params.id)
    });
  } catch (error) {
    return responderError(res, error, "guardar los puntos", "No se pudieron guardar los puntos");
  }
};

const enteroOpcional = (valor, porDefecto, maximo) => {
  if (valor === undefined) return porDefecto;
  if (typeof valor !== "string" || !/^\d{1,15}$/.test(valor)) return null;
  return Number(valor) > maximo ? null : Number(valor);
};

/**
 * GET /api/operaciones/:id/puntos?cursor=&desde=&limite=
 * Los puntos salen por orden de llegada para que el monitoreo no se pierda los que
 * llegan tarde (celular sin señal); `desde` filtra además por la hora del punto.
 */
const getPuntos = async (req, res) => {
  try {
    const cursor = enteroOpcional(req.query.cursor, 0, Number.MAX_SAFE_INTEGER);
    const limite = enteroOpcional(req.query.limite, LIMITE_PUNTOS, LIMITE_PUNTOS);
    const desde = req.query.desde === undefined ? undefined : parsearHora(req.query.desde);
    if (cursor === null || !limite || desde === null) {
      return res.status(400).json({
        message: `Parámetros inválidos: cursor es un entero, limite va de 1 a ${LIMITE_PUNTOS} y desde es una hora ISO 8601 con zona`
      });
    }

    const { orden, ...operacion } = await buscarOperacionVisible(req);
    const filtroDesde = desde
      ? Prisma.sql`AND "hora" > ${desde.toISOString()}::timestamptz AT TIME ZONE 'UTC'`
      : Prisma.empty;
    const filas = await prisma.$queryRaw`
      SELECT "id"::float8 AS "secuencia", ST_Y("punto") AS "lat", ST_X("punto") AS "lng", "hora", "aplicando", "precisionMetros", "velocidadMs"
      FROM "PuntoOperacion"
      WHERE "operacionId" = ${operacion.id} AND "id" > ${cursor} ${filtroDesde}
      ORDER BY "id"
      LIMIT ${limite + 1};`;

    const puntos = filas.slice(0, limite);
    return res.json({
      operacion: formatear(operacion),
      puntos,
      cursor: puntos.at(-1)?.secuencia ?? cursor,
      hayMas: filas.length > limite,
      horaServidor: new Date()
    });
  } catch (error) {
    return responderError(res, error, "obtener los puntos", "No se pudieron cargar los puntos");
  }
};

/**
 * POST /api/operaciones/:id/finalizar — Body opcional: { completaOrden }
 * Por defecto la orden queda FINALIZADA. Con completaOrden = false sigue EN_EJECUCION,
 * para continuar el trabajo otro día con una operación nueva. Repetirlo no da error.
 */
const finalizarOperacion = async (req, res) => {
  try {
    const completaOrden = req.body?.completaOrden ?? true;
    if (typeof completaOrden !== "boolean") {
      return res.status(400).json({ message: "completaOrden debe ser true o false" });
    }

    await prisma.$transaction(async (tx) => {
      const operacion = await bloquearOperacionPropia(tx, req, { conOrden: true });
      if (operacion.estado === "FINALIZADA") return;

      await tx.operacion.update({
        where: { id: operacion.id },
        data: { estado: "FINALIZADA", finalizadaEn: new Date(), ...await calcularResumen(tx, operacion.id) }
      });
      if (completaOrden) {
        await tx.ordenTrabajo.update({ where: { id: operacion.ordenId }, data: { estado: "FINALIZADA" } });
      }
    }, OPCIONES_TRANSACCION);

    return res.json(await leerOperacion(req.params.id));
  } catch (error) {
    return responderError(res, error, "finalizar la operación", "No se pudo finalizar la operación");
  }
};

/** GET /api/operaciones/:id/cobertura */
const getCobertura = async (req, res) => {
  try {
    const { id, orden } = await buscarOperacionVisible(req);
    return res.json(await calcularCobertura(prisma, orden.loteId, [id]));
  } catch (error) {
    return responderError(res, error, "calcular la cobertura", "No se pudo calcular la cobertura");
  }
};

/**
 * GET /api/ordenes/:id/cobertura?modo=
 * Suma las operaciones no canceladas de un mismo modo: un vuelo simulado no cuenta
 * como avance del real. Sin `modo` se usa el de la última operación.
 */
const getCoberturaDeOrden = async (req, res) => {
  try {
    if (req.query.modo !== undefined && !MODOS.includes(req.query.modo)) {
      return res.status(400).json({ message: `El modo debe ser uno de: ${MODOS.join(", ")}` });
    }
    const orden = await buscarOrdenVisible(req);
    const operaciones = await prisma.operacion.findMany({
      where: { ordenId: orden.id, estado: { not: "CANCELADA" } },
      select: { id: true, modo: true },
      orderBy: { iniciadaEn: "desc" }
    });
    const modo = req.query.modo ?? operaciones[0]?.modo ?? null;
    const ids = operaciones.filter((operacion) => operacion.modo === modo).map((operacion) => operacion.id);
    return res.json({ modo, operaciones: ids.length, ...await calcularCobertura(prisma, orden.loteId, ids) });
  } catch (error) {
    return responderError(res, error, "calcular la cobertura de la orden", "No se pudo calcular la cobertura");
  }
};

module.exports = {
  agregarPuntos,
  finalizarOperacion,
  getCobertura,
  getCoberturaDeOrden,
  getOperacion,
  getOperacionesDeOrden,
  getPuntos,
  iniciarOperacion
};
