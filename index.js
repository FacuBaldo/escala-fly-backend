require("dotenv").config();

const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const autenticacionRoutes = require("./routes/AutenticacionRoute");
const usuarioRoutes = require("./routes/UsuarioRoute");
const empresaRoutes = require("./routes/EmpresaRoute");
const campoRoutes = require("./routes/CampoRoute");
const productoRoutes = require("./routes/ProductoRoute");
const aeronaveRoutes = require("./routes/AeronaveRoute");
const loteRoutes = require("./routes/LoteRoute");
const pistaRoutes = require("./routes/PistaRoute");
const obstaculoRoutes = require("./routes/ObstaculoRoute");
const ordenTrabajoRoutes = require("./routes/OrdenTrabajoRoute");
const catalogoRoutes = require("./routes/CatalogoRoute");
const cargaRoutes = require("./routes/CargaRoute");
const operacionRoutes = require("./routes/OperacionRoute");
const manejarErrores = require("./middlewares/manejarErrores");

const app = express();
const PORT = process.env.PORT || 3000;
const ORIGEN_FRONTEND =
  process.env.FRONTEND_ORIGIN?.trim() ||
  "https://escala-fly-frontend-production.up.railway.app";

app.use(cors({ origin: ORIGEN_FRONTEND }));
app.use(express.json());
app.use(morgan("dev"));

app.use("/api/autenticacion", autenticacionRoutes);
app.use("/api", usuarioRoutes);
app.use("/api", empresaRoutes);
app.use("/api", campoRoutes);
app.use("/api", productoRoutes);
app.use("/api", aeronaveRoutes);
app.use("/api", loteRoutes);
app.use("/api", pistaRoutes);
app.use("/api", obstaculoRoutes);
app.use("/api", ordenTrabajoRoutes);
app.use("/api", catalogoRoutes);
app.use("/api", cargaRoutes);
app.use("/api", operacionRoutes);

app.get("/", (req, res) => {
  res.json({
    message: "Server running successfully"
  });
});

app.use((req, res) => {
  res.status(404).json({ message: "Recurso no encontrado" });
});

app.use(manejarErrores);

// Las pruebas importan la app sin abrir el puerto
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
