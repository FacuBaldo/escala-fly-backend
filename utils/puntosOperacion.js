// Validación de los puntos que manda el piloto (GPS real o simulación).

const MAXIMO_PUNTOS_POR_TANDA = 500;
// Con zona horaria obligatoria: sin ella, la hora dependería de la zona del servidor
const FECHA_ISO_CON_ZONA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Convierte una hora ISO 8601 con zona. Devuelve la fecha o null si no es válida. */
const parsearHora = (valor) => {
  if (typeof valor !== "string" || !FECHA_ISO_CON_ZONA.test(valor)) return null;
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
};

const enRango = (valor, minimo, maximo) => Number.isFinite(valor) && valor >= minimo && valor <= maximo;
const esMedidaOpcional = (valor) => valor === undefined || valor === null || (Number.isFinite(valor) && valor >= 0);

const validarPunto = (punto) => {
  if (!punto || typeof punto !== "object") return "tiene que ser un objeto";
  if (!enRango(punto.lat, -90, 90)) return "lat debe ser un número entre -90 y 90";
  if (!enRango(punto.lng, -180, 180)) return "lng debe ser un número entre -180 y 180";
  if (!parsearHora(punto.hora)) return "hora debe ser una fecha ISO 8601 con zona horaria";
  if (typeof punto.aplicando !== "boolean") return "aplicando debe ser true o false";
  if (!esMedidaOpcional(punto.precisionMetros)) return "precisionMetros debe ser un número mayor o igual a 0";
  if (!esMedidaOpcional(punto.velocidadMs)) return "velocidadMs debe ser un número mayor o igual a 0";
  return null;
};

/**
 * Valida una tanda completa. Devuelve { puntos } listos para guardar o { error }.
 * Si un punto está mal no se acepta ninguno: así el celular sabe que no se guardó nada.
 */
const normalizarTanda = (puntos) => {
  if (!Array.isArray(puntos) || puntos.length === 0) {
    return { error: "Enviá al menos un punto" };
  }
  if (puntos.length > MAXIMO_PUNTOS_POR_TANDA) {
    return { error: `Cada tanda admite hasta ${MAXIMO_PUNTOS_POR_TANDA} puntos` };
  }

  for (const [indice, punto] of puntos.entries()) {
    const error = validarPunto(punto);
    if (error) return { error: `Punto ${indice + 1}: ${error}` };
  }

  return {
    puntos: puntos.map((punto) => ({
      lat: punto.lat,
      lng: punto.lng,
      hora: parsearHora(punto.hora),
      aplicando: punto.aplicando,
      precisionMetros: punto.precisionMetros ?? null,
      velocidadMs: punto.velocidadMs ?? null
    }))
  };
};

module.exports = { MAXIMO_PUNTOS_POR_TANDA, normalizarTanda, parsearHora };
