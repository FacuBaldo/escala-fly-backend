// Validación de los puntos de una operación (sin base de datos).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MAXIMO_PUNTOS_POR_TANDA, normalizarTanda, parsearHora } = require("../utils/puntosOperacion");

const punto = (cambios = {}) => ({ lat: -31.42, lng: -62.08, hora: "2026-12-23T13:05:02.250Z", aplicando: true, ...cambios });

test("acepta un punto minimo y completa los opcionales con null", () => {
  assert.deepEqual(normalizarTanda([punto()]).puntos, [{
    lat: -31.42, lng: -62.08, hora: new Date("2026-12-23T13:05:02.250Z"), aplicando: true, precisionMetros: null, velocidadMs: null
  }]);
  // El GPS informa velocidad nula cuando el equipo está quieto
  assert.equal(normalizarTanda([punto({ velocidadMs: null, precisionMetros: 6.5 })]).error, undefined);
});

test("la hora tiene que traer zona horaria", () => {
  assert.equal(parsearHora("2026-12-23T10:05:02-03:00").toISOString(), "2026-12-23T13:05:02.000Z");
  for (const hora of ["2026-12-23T10:05:02", "2026-12-23", "ayer", 1766495102250, null, "2026-13-45T10:05:02Z"]) {
    assert.equal(parsearHora(hora), null, String(hora));
  }
});

test("rechaza la tanda entera e indica cual punto esta mal", () => {
  const casos = [{ lat: 91 }, { lat: "-31" }, { lng: undefined }, { hora: "x" }, { aplicando: "si" }, { precisionMetros: -1 }, { velocidadMs: NaN }];
  for (const cambios of casos) {
    assert.match(normalizarTanda([punto(), punto(cambios)]).error, /^Punto 2: /, JSON.stringify(cambios));
  }
  assert.match(normalizarTanda([null]).error, /^Punto 1: /);
});

test("limita el tamano de la tanda", () => {
  assert.ok(normalizarTanda([]).error);
  assert.ok(normalizarTanda("puntos").error);
  assert.equal(normalizarTanda(Array(MAXIMO_PUNTOS_POR_TANDA).fill(punto())).error, undefined);
  assert.ok(normalizarTanda(Array(MAXIMO_PUNTOS_POR_TANDA + 1).fill(punto())).error);
});
