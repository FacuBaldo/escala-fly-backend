-- Sprint 5 (EF-77, HU-08): operaciones de vuelo y sus puntos.
--
-- Solo agrega dos enums y dos tablas nuevas: no modifica ni borra datos.

BEGIN;

-- CreateEnum
CREATE TYPE "ModoOperacion" AS ENUM ('REAL', 'SIMULACION');

-- CreateEnum
CREATE TYPE "EstadoOperacion" AS ENUM ('EN_CURSO', 'FINALIZADA', 'CANCELADA');

-- CreateTable
CREATE TABLE "Operacion" (
    "id" TEXT NOT NULL,
    "ordenId" TEXT NOT NULL,
    "pilotoId" TEXT NOT NULL,
    "modo" "ModoOperacion" NOT NULL,
    "estado" "EstadoOperacion" NOT NULL DEFAULT 'EN_CURSO',
    "anchoAplicacionMetros" DOUBLE PRECISION NOT NULL,
    "iniciadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalizadaEn" TIMESTAMP(3),
    "ultimaSenalEn" TIMESTAMP(3),
    "hectareasAplicadas" DOUBLE PRECISION,
    "porcentajeLote" DOUBLE PRECISION,
    "distanciaMetros" DOUBLE PRECISION,
    "duracionSegundos" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Operacion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PuntoOperacion" (
    "id" BIGSERIAL NOT NULL,
    "operacionId" TEXT NOT NULL,
    "hora" TIMESTAMP(3) NOT NULL,
    "punto" geometry(Point, 4326) NOT NULL,
    "precisionMetros" DOUBLE PRECISION,
    "velocidadMs" DOUBLE PRECISION,
    "aplicando" BOOLEAN NOT NULL,
    "recibidoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PuntoOperacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Operacion_ordenId_idx" ON "Operacion"("ordenId");

-- CreateIndex
CREATE INDEX "Operacion_pilotoId_idx" ON "Operacion"("pilotoId");

-- CreateIndex
CREATE INDEX "PuntoOperacion_operacionId_id_idx" ON "PuntoOperacion"("operacionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PuntoOperacion_operacionId_hora_key" ON "PuntoOperacion"("operacionId", "hora");

-- AddForeignKey
ALTER TABLE "Operacion" ADD CONSTRAINT "Operacion_ordenId_fkey" FOREIGN KEY ("ordenId") REFERENCES "OrdenTrabajo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Operacion" ADD CONSTRAINT "Operacion_pilotoId_fkey" FOREIGN KEY ("pilotoId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PuntoOperacion" ADD CONSTRAINT "PuntoOperacion_operacionId_fkey" FOREIGN KEY ("operacionId") REFERENCES "Operacion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Una orden puede tener varias operaciones, pero una sola en curso.
-- Es un índice parcial: Prisma no lo puede expresar en el esquema.
CREATE UNIQUE INDEX "Operacion_una_en_curso_por_orden" ON "Operacion"("ordenId") WHERE "estado" = 'EN_CURSO';

COMMIT;
