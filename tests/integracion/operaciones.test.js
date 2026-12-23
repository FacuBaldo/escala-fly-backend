// API de operaciones de vuelo (EF-77) contra una base PostGIS local.
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { aGrados, omitir, prepararEntorno } = require("./ayuda");

describe("operaciones de vuelo", { skip: omitir }, () => {
  let t;
  before(async () => { t = await prepararEntorno(); });
  after(() => t?.cerrar());

  const INICIO = Date.parse("2026-12-23T13:00:00Z");
  /** `cantidad` puntos hacia el norte, uno cada 2 s y 100 m */
  const tanda = (desde, cantidad, aplicando = true) => Array.from({ length: cantidad }, (_, i) => {
    const [lng, lat] = aGrados([10, (desde + i) * 100]);
    return { lat, lng, hora: new Date(INICIO + (desde + i) * 2000).toISOString(), aplicando, precisionMetros: 5, velocidadMs: 50 };
  });
  const iniciar = async (modo = "REAL", datosOrden) => {
    const orden = await t.crearOrden(datosOrden);
    const { status, body } = await t.pedir(t.piloto, "POST", `/ordenes/${orden.id}/operaciones`, { modo });
    assert.equal(status, 201);
    return { orden, operacion: body };
  };
  const iniciarOtra = (ordenId, modo) => t.pedir(t.piloto, "POST", `/ordenes/${ordenId}/operaciones`, { modo });
  const finalizar = (operacionId, cierre) => t.pedir(t.piloto, "POST", `/operaciones/${operacionId}/finalizar`, cierre);
  const estadoOrden = async (id) => (await t.pedir(t.encargado, "GET", `/ordenes/${id}`)).body;

  test("ejemplo de terminado de EF-77", async () => {
    const { orden, operacion } = await iniciar();
    assert.equal(operacion.estado, "EN_CURSO");
    assert.equal((await estadoOrden(orden.id)).estado, "EN_EJECUCION");

    const ruta = `/operaciones/${operacion.id}`;
    const envios = [];
    for (const puntos of [tanda(0, 10), tanda(10, 10), tanda(0, 10)]) {
      envios.push((await t.pedir(t.piloto, "POST", `${ruta}/puntos`, { puntos })).body);
    }
    assert.deepEqual(envios.map((e) => [e.recibidos, e.nuevos, e.repetidos]), [[10, 10, 0], [10, 10, 0], [10, 0, 10]]);

    const final = await t.pedir(t.piloto, "POST", `${ruta}/finalizar`);
    assert.equal(final.status, 200);
    assert.equal(final.body.estado, "FINALIZADA");
    assert.equal(final.body.cantidadPuntos, 20);
    assert.equal(final.body.duracionSegundos, 38);
    assert.ok(Math.abs(final.body.distanciaMetros - 1900) < 10, `distancia ${final.body.distanciaMetros}`);
    assert.equal((await estadoOrden(orden.id)).estado, "FINALIZADA");

    for (const [metodo, subruta, cuerpo] of [["GET", ""], ["GET", "/puntos"], ["POST", "/puntos", { puntos: tanda(30, 1) }], ["POST", "/finalizar"]]) {
      assert.equal((await t.pedir(t.otroPiloto, metodo, ruta + subruta, cuerpo)).status, 404, metodo + subruta);
    }
  });

  test("permisos: consulta el encargado de la empresa y nadie de afuera", async () => {
    const { orden, operacion } = await iniciar();
    assert.equal((await t.pedir(t.encargado, "GET", `/operaciones/${operacion.id}`)).status, 200);
    assert.equal((await t.pedir(t.encargado, "GET", `/ordenes/${orden.id}/operaciones`)).body.length, 1);
    assert.equal((await t.pedir(t.encargadoAjeno, "GET", `/operaciones/${operacion.id}`)).status, 404);
    assert.equal((await t.pedir(t.encargadoAjeno, "GET", `/ordenes/${orden.id}/operaciones`)).status, 404);
    assert.equal((await t.pedir(t.cliente, "GET", `/operaciones/${operacion.id}`)).status, 403);
    assert.equal((await t.pedir(t.encargado, "POST", `/operaciones/${operacion.id}/puntos`, { puntos: tanda(0, 1) })).status, 403);
    const ajena = await t.crearOrden({ pilotoId: t.otroPiloto.id });
    assert.equal((await t.pedir(t.piloto, "POST", `/ordenes/${ajena.id}/operaciones`, { modo: "REAL" })).status, 404);
  });

  test("una sola operacion en curso, incluso con pedidos simultaneos", async () => {
    const orden = await t.crearOrden();
    const respuestas = await Promise.all(Array.from({ length: 5 }, () =>
      t.pedir(t.piloto, "POST", `/ordenes/${orden.id}/operaciones`, { modo: "SIMULACION" })));
    const creada = respuestas.filter((r) => r.status === 201);
    const rechazadas = respuestas.filter((r) => r.status === 409);
    assert.deepEqual([creada.length, rechazadas.length], [1, 4]);
    // El 409 devuelve la que está en curso, para poder retomarla
    assert.ok(rechazadas.every((r) => r.body.codigo === "OPERACION_EN_CURSO" && r.body.operacion.id === creada[0].body.id));

    // El índice de la base lo impide aunque se saltee la API
    await assert.rejects(t.prisma.operacion.create({
      data: { ordenId: orden.id, pilotoId: t.piloto.id, modo: "REAL", anchoAplicacionMetros: 20 }
    }), { code: "P2002" });
  });

  test("varias operaciones en la misma orden si el trabajo sigue otro dia", async () => {
    const { orden, operacion } = await iniciar();
    const cierre = await t.pedir(t.piloto, "POST", `/operaciones/${operacion.id}/finalizar`, { completaOrden: false });
    assert.equal(cierre.body.estado, "FINALIZADA");
    assert.equal((await estadoOrden(orden.id)).estado, "EN_EJECUCION");

    const segunda = await t.pedir(t.piloto, "POST", `/ordenes/${orden.id}/operaciones`, { modo: "REAL" });
    assert.equal(segunda.status, 201);
    assert.deepEqual((await estadoOrden(orden.id)).ultimaOperacion, { id: segunda.body.id, modo: "REAL", estado: "EN_CURSO" });

    await t.pedir(t.piloto, "POST", `/operaciones/${segunda.body.id}/finalizar`);
    assert.equal((await estadoOrden(orden.id)).estado, "FINALIZADA");
    assert.equal((await t.pedir(t.piloto, "GET", `/ordenes/${orden.id}/operaciones`)).body.length, 2);
    const tercera = await t.pedir(t.piloto, "POST", `/ordenes/${orden.id}/operaciones`, { modo: "REAL" });
    assert.deepEqual([tercera.status, tercera.body.codigo], [409, "ESTADO_ORDEN"]);
  });

  test("no se puede simular si la orden ya tiene un vuelo real", async () => {
    const { orden, operacion } = await iniciar("REAL");
    // Con el vuelo en curso se sigue avisando eso, que es lo que permite retomarlo
    const enCurso = await iniciarOtra(orden.id, "SIMULACION");
    assert.deepEqual([enCurso.status, enCurso.body.codigo, enCurso.body.operacion.id], [409, "OPERACION_EN_CURSO", operacion.id]);

    await finalizar(operacion.id, { completaOrden: false });
    const { status, body } = await iniciarOtra(orden.id, "SIMULACION");
    assert.deepEqual([status, body.codigo], [409, "TRABAJO_REAL_INICIADO"]);
    const despues = await estadoOrden(orden.id);
    assert.deepEqual([despues.estado, despues.tieneVueloReal, despues.ultimaOperacion.id], ["EN_EJECUCION", true, operacion.id]);
    assert.equal((await iniciarOtra(orden.id, "REAL")).status, 201);
  });

  test("no se puede simular si el trabajo se inicio sin operaciones", async () => {
    const orden = await t.crearOrden();
    await t.pedir(t.piloto, "PATCH", `/ordenes/${orden.id}/estado`, { estado: "EN_EJECUCION" });
    const { status, body } = await iniciarOtra(orden.id, "SIMULACION");
    assert.deepEqual([status, body.codigo], [409, "TRABAJO_REAL_INICIADO"]);
    const despues = await estadoOrden(orden.id);
    assert.deepEqual([despues.estado, despues.tieneVueloReal, despues.ultimaOperacion], ["EN_EJECUCION", false, null]);
    assert.equal((await iniciarOtra(orden.id, "REAL")).status, 201);
  });

  test("despues de una simulacion se puede simular otra vez o volar en real", async () => {
    const { orden, operacion } = await iniciar("SIMULACION");
    await finalizar(operacion.id, { completaOrden: false });
    const segunda = await iniciarOtra(orden.id, "SIMULACION");
    assert.equal(segunda.status, 201);
    await finalizar(segunda.body.id, { completaOrden: false });
    assert.equal((await estadoOrden(orden.id)).tieneVueloReal, false);

    const real = await iniciarOtra(orden.id, "REAL");
    assert.equal(real.status, 201);
    await finalizar(real.body.id, { completaOrden: false });
    // Las simulaciones anteriores no habilitan a simular de nuevo
    assert.equal((await iniciarOtra(orden.id, "SIMULACION")).body.codigo, "TRABAJO_REAL_INICIADO");
    const listado = (await t.pedir(t.piloto, "GET", "/ordenes?page=1&limit=100")).body.data;
    assert.equal(listado.find(({ id }) => id === orden.id).tieneVueloReal, true);
    assert.ok(listado.every((o) => typeof o.tieneVueloReal === "boolean" && !("_count" in o)));
  });

  test("finalizar dos veces no falla y una tanda tardia recalcula el resumen", async () => {
    const { operacion } = await iniciar();
    const ruta = `/operaciones/${operacion.id}`;
    await t.pedir(t.piloto, "POST", `${ruta}/puntos`, { puntos: tanda(0, 5) });
    const primera = (await t.pedir(t.piloto, "POST", `${ruta}/finalizar`)).body;
    const repetida = await t.pedir(t.piloto, "POST", `${ruta}/finalizar`);
    assert.equal(repetida.status, 200);
    assert.equal(repetida.body.finalizadaEn, primera.finalizadaEn);

    const tardia = await t.pedir(t.piloto, "POST", `${ruta}/puntos`, { puntos: tanda(5, 5) });
    assert.equal(tardia.status, 200);
    assert.deepEqual([primera.duracionSegundos, tardia.body.operacion.duracionSegundos], [8, 18]);
  });

  test("el cursor no pierde una tanda vieja que llega tarde", async () => {
    const { operacion } = await iniciar();
    const ruta = `/operaciones/${operacion.id}/puntos`;
    await t.pedir(t.piloto, "POST", ruta, { puntos: tanda(10, 10) });
    const primera = (await t.pedir(t.encargado, "GET", ruta)).body;
    assert.equal(primera.puntos.length, 10);
    assert.equal(primera.puntos[0].hora, tanda(10, 1)[0].hora);

    await t.pedir(t.piloto, "POST", ruta, { puntos: tanda(0, 10) });
    const segunda = (await t.pedir(t.encargado, "GET", `${ruta}?cursor=${primera.cursor}`)).body;
    assert.deepEqual(segunda.puntos.map((p) => p.hora), tanda(0, 10).map((p) => p.hora));
    const vacia = (await t.pedir(t.encargado, "GET", `${ruta}?cursor=${segunda.cursor}`)).body;
    assert.deepEqual([vacia.puntos.length, vacia.cursor, vacia.hayMas], [0, segunda.cursor, false]);
  });

  test("consulta desde una hora y por paginas", async () => {
    const { operacion } = await iniciar();
    const ruta = `/operaciones/${operacion.id}/puntos`;
    await t.pedir(t.piloto, "POST", ruta, { puntos: tanda(0, 20) });
    const desde = (await t.pedir(t.encargado, "GET", `${ruta}?desde=${tanda(14, 1)[0].hora}`)).body;
    assert.deepEqual(desde.puntos.map((p) => p.hora), tanda(15, 5).map((p) => p.hora));

    const horas = [];
    let pagina = { cursor: 0, hayMas: true };
    while (pagina.hayMas) {
      pagina = (await t.pedir(t.encargado, "GET", `${ruta}?limite=8&cursor=${pagina.cursor}`)).body;
      horas.push(...pagina.puntos.map((p) => p.hora));
    }
    assert.deepEqual(horas, tanda(0, 20).map((p) => p.hora));
    for (const consulta of ["cursor=x", "limite=0", "limite=5000", "desde=ayer"]) {
      assert.equal((await t.pedir(t.encargado, "GET", `${ruta}?${consulta}`)).status, 400, consulta);
    }
  });

  test("un punto invalido rechaza la tanda sin guardar nada", async () => {
    const { operacion } = await iniciar();
    const ruta = `/operaciones/${operacion.id}/puntos`;
    const { status, body } = await t.pedir(t.piloto, "POST", ruta, { puntos: [...tanda(0, 3), { lat: 200 }] });
    assert.equal(status, 400);
    assert.match(body.message, /^Punto 4/);
    assert.equal((await t.pedir(t.piloto, "GET", ruta)).body.puntos.length, 0);
    const maxima = await t.pedir(t.piloto, "POST", ruta, { puntos: tanda(0, 500) });
    assert.deepEqual([maxima.status, maxima.body.nuevos], [200, 500]);
  });

  test("con un vuelo en curso la orden no se edita; cancelarla corta el vuelo", async () => {
    const { orden, operacion } = await iniciar();
    const bloqueados = [
      [t.encargado, "PUT", `/ordenes/${orden.id}`, { observaciones: "x" }],
      [t.encargado, "POST", `/ordenes/${orden.id}/plan/regenerar`],
      [t.encargado, "PATCH", `/ordenes/${orden.id}/piloto`, { pilotoId: t.otroPiloto.id }],
      [t.piloto, "PATCH", `/ordenes/${orden.id}/estado`, { estado: "FINALIZADA" }]
    ];
    for (const [usuario, metodo, ruta, cuerpo] of bloqueados) {
      const { status, body } = await t.pedir(usuario, metodo, ruta, cuerpo);
      assert.deepEqual([status, body.codigo], [409, "OPERACION_EN_CURSO"], `${metodo} ${ruta}`);
    }

    assert.equal((await t.pedir(t.encargado, "PATCH", `/ordenes/${orden.id}/estado`, { estado: "CANCELADA" })).status, 200);
    for (const [ruta, cuerpo] of [["puntos", { puntos: tanda(0, 1) }], ["finalizar"]]) {
      const { status, body } = await t.pedir(t.piloto, "POST", `/operaciones/${operacion.id}/${ruta}`, cuerpo);
      assert.deepEqual([status, body.codigo], [409, "OPERACION_CANCELADA"], ruta);
    }
    // El vuelo queda para el historial
    assert.equal((await t.pedir(t.encargado, "DELETE", `/ordenes/${orden.id}`)).status, 409);
  });

  test("el flujo anterior sin operaciones sigue funcionando", async () => {
    const orden = await t.crearOrden();
    for (const estado of ["EN_EJECUCION", "FINALIZADA"]) {
      assert.equal((await t.pedir(t.piloto, "PATCH", `/ordenes/${orden.id}/estado`, { estado })).status, 200);
    }
    assert.equal((await estadoOrden(orden.id)).ultimaOperacion, null);
  });
});
