/**
 * Entorno de las pruebas de integración: la API real contra una base local.
 * Solo corren si DATABASE_URL_TEST está definida y apunta a esta máquina, para que
 * `npm test` nunca toque la base de producción.
 */
require("dotenv").config({ quiet: true });

const HOSTS_LOCALES = ["localhost", "127.0.0.1", "[::1]"];

const urlDePrueba = process.env.DATABASE_URL_TEST;
if (urlDePrueba && !HOSTS_LOCALES.includes(new URL(urlDePrueba).hostname)) {
  throw new Error("DATABASE_URL_TEST tiene que apuntar a una base local");
}
const omitir = urlDePrueba ? false : "falta DATABASE_URL_TEST (base local)";

/** Lote rectangular de `ancho` × `alto` metros con la esquina sudoeste en `origen`. */
const ORIGEN = [-62.08, -31.42];
const METROS_POR_GRADO = 111195;
const aGrados = ([x, y]) => [
  ORIGEN[0] + x / (METROS_POR_GRADO * Math.cos((ORIGEN[1] * Math.PI) / 180)),
  ORIGEN[1] + y / METROS_POR_GRADO
];

/** Levanta la API y crea una empresa con dos pilotos, un encargado, un lote y sus pistas. */
const prepararEntorno = async ({ ancho = 800, alto = 1000 } = {}) => {
  process.env.DATABASE_URL = urlDePrueba;
  process.env.JWT_SECRET = "secreto-de-prueba";
  const crypto = require("node:crypto");
  const jwt = require("jsonwebtoken");
  const prisma = require("../../configs/prisma");
  const app = require("../../index");

  const servidor = await new Promise((resolver) => {
    const s = app.listen(0, "127.0.0.1", () => resolver(s));
  });
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const sufijo = crypto.randomUUID().slice(0, 8);

  const crearEmpresa = (nombre) => prisma.empresa.create({ data: { nombre: `${nombre} ${sufijo}` } });
  const empresa = await crearEmpresa("Prueba");
  const otraEmpresa = await crearEmpresa("Otra");
  const crearUsuario = async (nombre, rol, empresaId) => {
    const usuario = await prisma.usuario.create({
      data: { nombre, apellido: "Prueba", email: `${nombre}.${sufijo}@prueba.local`, contrasena: "x", rol, empresaId }
    });
    return { ...usuario, token: jwt.sign({ sub: usuario.id }, process.env.JWT_SECRET) };
  };
  const usuarios = {
    piloto: await crearUsuario("piloto", "PILOTO", empresa.id),
    otroPiloto: await crearUsuario("otropiloto", "PILOTO", empresa.id),
    encargado: await crearUsuario("encargado", "ENCARGADO", empresa.id),
    encargadoAjeno: await crearUsuario("ajeno", "ENCARGADO", otraEmpresa.id),
    cliente: await crearUsuario("cliente", "CLIENTE", empresa.id)
  };

  const campo = await prisma.campo.create({ data: { nombre: "Campo", empresaId: empresa.id } });
  const crearPista = async (nombre, punto) => {
    const id = crypto.randomUUID();
    await prisma.$executeRaw`INSERT INTO "Pista" ("id", "nombre", "ubicacion", "empresaId", "updatedAt")
      VALUES (${id}, ${nombre}, ST_SetSRID(ST_MakePoint(${punto[0]}, ${punto[1]}), 4326), ${empresa.id}, NOW() AT TIME ZONE 'UTC')`;
    return id;
  };
  const pistaPrincipalId = await crearPista("Principal", aGrados([-1500, 0]));
  const pistaCargaId = await crearPista("Carga", aGrados([-1000, 500]));
  const loteId = crypto.randomUUID();
  const anillo = [[0, 0], [ancho, 0], [ancho, alto], [0, alto], [0, 0]].map(aGrados);
  await prisma.$executeRaw`INSERT INTO "Lote" ("id", "nombre", "superficie", "geometria", "campoId", "pistaPrincipalId", "pistaCargaId", "updatedAt")
    VALUES (${loteId}, 'Lote', ${(ancho * alto) / 10000}, ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: "Polygon", coordinates: [anillo] })}), 4326),
      ${campo.id}, ${pistaPrincipalId}, ${pistaCargaId}, NOW() AT TIME ZONE 'UTC')`;
  const aeronave = await prisma.aeronave.create({ data: { matricula: `LV-${sufijo}`, modelo: "AT-502", empresaId: empresa.id } });

  const pedir = async (usuario, metodo, ruta, cuerpo) => {
    const respuesta = await fetch(base + ruta, {
      method: metodo,
      headers: { Authorization: `Bearer ${usuario.token}`, "Content-Type": "application/json" },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo)
    });
    return { status: respuesta.status, body: await respuesta.json() };
  };

  const crearOrden = async (datos = {}) => {
    const { status, body } = await pedir(usuarios.encargado, "POST", "/ordenes", {
      loteId,
      aeronaveId: aeronave.id,
      pilotoId: usuarios.piloto.id,
      clienteId: usuarios.cliente.id,
      anchoAplicacionMetros: 20,
      litrosPorHectarea: 10,
      capacidadUtilLitros: 500,
      patron: "IDA_Y_VUELTA",
      ...datos
    });
    if (status !== 201) throw new Error(`No se pudo crear la orden: ${body.message}`);
    return body;
  };

  const cerrar = async () => {
    await prisma.ordenTrabajo.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.$executeRaw`DELETE FROM "Lote" WHERE "campoId" = ${campo.id}`;
    await prisma.campo.delete({ where: { id: campo.id } });
    await prisma.aeronave.delete({ where: { id: aeronave.id } });
    await prisma.$executeRaw`DELETE FROM "Pista" WHERE "empresaId" = ${empresa.id}`;
    await prisma.usuario.deleteMany({ where: { empresaId: { in: [empresa.id, otraEmpresa.id] } } });
    await prisma.empresa.deleteMany({ where: { id: { in: [empresa.id, otraEmpresa.id] } } });
    await prisma.$disconnect();
    servidor.closeAllConnections();
    await new Promise((resolver) => servidor.close(resolver));
  };

  return { ...usuarios, prisma, pedir, crearOrden, cerrar };
};

module.exports = { aGrados, omitir, prepararEntorno };
