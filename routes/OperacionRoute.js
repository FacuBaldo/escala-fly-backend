const express = require("express");
const OperacionController = require("../controllers/OperacionController");
const permitirRoles = require("../middlewares/permitirRoles");
const verificarToken = require("../middlewares/verificarToken");

const router = express.Router();

// Registra el piloto; consultan también el encargado y el admin
const registrar = [verificarToken, permitirRoles("PILOTO")];
const consultar = [verificarToken, permitirRoles("ADMIN", "ENCARGADO", "PILOTO")];

router.post("/ordenes/:id/operaciones", registrar, OperacionController.iniciarOperacion);
router.get("/ordenes/:id/operaciones", consultar, OperacionController.getOperacionesDeOrden);
router.get("/ordenes/:id/cobertura", consultar, OperacionController.getCoberturaDeOrden);
router.get("/operaciones/:id", consultar, OperacionController.getOperacion);
router.post("/operaciones/:id/puntos", registrar, OperacionController.agregarPuntos);
router.get("/operaciones/:id/puntos", consultar, OperacionController.getPuntos);
router.get("/operaciones/:id/cobertura", consultar, OperacionController.getCobertura);
router.post("/operaciones/:id/finalizar", registrar, OperacionController.finalizarOperacion);

module.exports = router;
