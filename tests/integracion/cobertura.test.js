// Cobertura de la aplicación (EF-81) con un lote y un recorrido conocidos: rectángulo de
// 200 × 500 m (10 ha) y 10 pasadas de 20 m de ancho, una por cada 10 % del lote.
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { aGrados, omitir, prepararEntorno } = require("./ayuda");

const ANCHO = 20;
const PASADAS = 10;
const LARGO = 500;

/**
 * Vuelo de ida y vuelta, un punto cada 2 s. Cada pasada abre en un borde del lote y
 * cierra en el otro; las salteadas se vuelan con el producto cerrado.
 */
const volar = (pasadas, { saltear = [], inicio = "2026-12-23T13:00:00Z" } = {}) => {
  let hora = Date.parse(inicio);
  return pasadas.flatMap((pasada) => {
    const x = (pasada + 0.5) * ANCHO;
    const ys = Array.from({ length: 6 }, (_, i) => i * 100);
    if (pasada % 2) ys.reverse();
    return ys.map((y, i) => {
      const [lng, lat] = aGrados([x, y]);
      hora += 2000;
      return { lat, lng, hora: new Date(hora).toISOString(), aplicando: i < 5 && !saltear.includes(pasada) };
    });
  });
};
const TODAS = Array.from({ length: PASADAS }, (_, i) => i);

const cerca = (valor, esperado, margen, detalle) =>
  assert.ok(Math.abs(valor - esperado) <= margen, `${detalle ?? "valor"}: ${valor}, se esperaba ${esperado} ± ${margen}`);

describe("cobertura de la aplicacion", { skip: omitir }, () => {
  let t;
  before(async () => { t = await prepararEntorno({ ancho: PASADAS * ANCHO, alto: LARGO }); });
  after(() => t?.cerrar());

  const volarOperacion = async (ordenId, puntos, { modo = "REAL", ...cierre } = {}) => {
    const { body: operacion } = await t.pedir(t.piloto, "POST", `/ordenes/${ordenId}/operaciones`, { modo });
    await t.pedir(t.piloto, "POST", `/operaciones/${operacion.id}/puntos`, { puntos });
    const { body: cobertura } = await t.pedir(t.encargado, "GET", `/operaciones/${operacion.id}/cobertura`);
    const { body: final } = await t.pedir(t.piloto, "POST", `/operaciones/${operacion.id}/finalizar`, cierre);
    return { cobertura, final };
  };

  test("aplicar todo el lote da 100 % y guarda el resumen al finalizar", async () => {
    const orden = await t.crearOrden();
    const { cobertura, final } = await volarOperacion(orden.id, volar(TODAS));
    cerca(cobertura.hectareasLote, 10, 0.05, "ha del lote");
    cerca(cobertura.porcentajeLote, 100, 0.5, "porcentaje");
    assert.deepEqual(cobertura.sinAplicar.coordinates, []);
    // 10 pasadas de 500 m y 9 cambios de franja de 20 m
    cerca(cobertura.distanciaMetros, 5180, 20, "distancia");
    for (const campo of ["hectareasAplicadas", "porcentajeLote", "distanciaMetros"]) {
      assert.equal(final[campo], cobertura[campo], campo);
    }
    assert.equal(final.duracionSegundos, 118);
  });

  test("saltear una pasada la muestra como zona sin aplicar", async () => {
    const orden = await t.crearOrden();
    const { cobertura } = await volarOperacion(orden.id, volar(TODAS, { saltear: [4] }));
    cerca(cobertura.porcentajeLote, 90, 0.5, "porcentaje");
    assert.equal(cobertura.sinAplicar.type, "MultiPolygon");

    // La única zona sin aplicar es la franja 4: de x = 80 a x = 100, todo el largo
    const [oeste, sur] = aGrados([80, 0]);
    const [este, norte] = aGrados([100, LARGO]);
    const zonas = cobertura.sinAplicar.coordinates.map(([anillo]) => ({
      lngs: anillo.map((p) => p[0]), lats: anillo.map((p) => p[1])
    }));
    assert.equal(zonas.length, 1);
    const metro = 1 / 95000;
    cerca(Math.min(...zonas[0].lngs), oeste, metro, "oeste");
    cerca(Math.max(...zonas[0].lngs), este, metro, "este");
    cerca(Math.min(...zonas[0].lats), sur, metro, "sur");
    cerca(Math.max(...zonas[0].lats), norte, metro, "norte");
  });

  test("lo aplicado fuera del lote y lo repetido no suman", async () => {
    const orden = await t.crearOrden();
    const { cobertura } = await volarOperacion(orden.id, volar([0, 0, 1, -3, -4]));
    cerca(cobertura.porcentajeLote, 20, 0.5, "porcentaje");
  });

  test("un hueco largo entre puntos no cuenta como aplicado", async () => {
    const orden = await t.crearOrden();
    const puntos = volar([0]);
    // Se pierde la señal a mitad de la pasada: 20 s entre el tercer punto y el cuarto
    const conHueco = puntos.map((p, i) => (i < 3 ? p : { ...p, hora: new Date(Date.parse(p.hora) + 18000).toISOString() }));
    const { cobertura } = await volarOperacion(orden.id, conHueco);
    cerca(cobertura.porcentajeLote, 8, 0.3, "porcentaje");
  });

  test("sin puntos la cobertura es cero y el lote entero queda sin aplicar", async () => {
    const orden = await t.crearOrden();
    const { body: sinVuelos } = await t.pedir(t.encargado, "GET", `/ordenes/${orden.id}/cobertura`);
    assert.deepEqual([sinVuelos.modo, sinVuelos.operaciones, sinVuelos.porcentajeLote], [null, 0, 0]);
    assert.deepEqual(sinVuelos.aplicado.coordinates, []);
    assert.equal(sinVuelos.sinAplicar.coordinates.length, 1);

    const { body: operacion } = await t.pedir(t.piloto, "POST", `/ordenes/${orden.id}/operaciones`, { modo: "REAL" });
    const { status, body } = await t.pedir(t.piloto, "POST", `/operaciones/${operacion.id}/finalizar`);
    assert.deepEqual([status, body.hectareasAplicadas, body.porcentajeLote, body.distanciaMetros], [200, 0, 0, 0]);
  });

  test("la orden suma sus vuelos del mismo modo", async () => {
    const orden = await t.crearOrden();
    const mitad = PASADAS / 2;
    // La simulación va antes: con un vuelo real registrado ya no se puede simular
    await volarOperacion(orden.id, volar([9]), { modo: "SIMULACION", completaOrden: false });
    await volarOperacion(orden.id, volar(TODAS.slice(0, mitad)), { completaOrden: false });
    const segunda = await volarOperacion(orden.id, volar(TODAS.slice(mitad - 1)), { completaOrden: false });
    cerca(segunda.cobertura.porcentajeLote, 60, 0.5, "segunda operación");

    const real = (await t.pedir(t.encargado, "GET", `/ordenes/${orden.id}/cobertura`)).body;
    assert.deepEqual([real.modo, real.operaciones], ["REAL", 2]);
    cerca(real.porcentajeLote, 100, 0.5, "orden, modo real");
    const simulada = (await t.pedir(t.encargado, "GET", `/ordenes/${orden.id}/cobertura?modo=SIMULACION`)).body;
    assert.equal(simulada.operaciones, 1);
    cerca(simulada.porcentajeLote, 10, 0.5, "orden, modo simulación");

    assert.equal((await t.pedir(t.encargado, "GET", `/ordenes/${orden.id}/cobertura?modo=OTRO`)).status, 400);
    assert.equal((await t.pedir(t.otroPiloto, "GET", `/ordenes/${orden.id}/cobertura`)).status, 404);
    assert.equal((await t.pedir(t.encargadoAjeno, "GET", `/ordenes/${orden.id}/cobertura`)).status, 404);
  });
});
