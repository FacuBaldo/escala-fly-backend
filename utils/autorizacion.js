const ROLES = {
  ADMIN: "ADMIN",
  ENCARGADO: "ENCARGADO",
  PILOTO: "PILOTO",
  CLIENTE: "CLIENTE"
};

const isAdmin = (req) => req.auth?.rol === ROLES.ADMIN;

const getEmpresaIdParaLectura = (req) => {
  return isAdmin(req) ? req.query.empresaId : req.auth.empresaId;
};

const getEmpresaIdParaEscritura = (req) => {
  return isAdmin(req) ? req.body.empresaId : req.auth.empresaId;
};

const getWhereEmpresa = (req, extraWhere = {}) => {
  const empresaId = getEmpresaIdParaLectura(req);
  return {
    ...extraWhere,
    ...(empresaId ? { empresaId } : {})
  };
};

const getWhereRecursoPorId = (req) => {
  return {
    id: req.params.id,
    ...(isAdmin(req) ? {} : { empresaId: req.auth.empresaId })
  };
};

/** El piloto y el cliente solo ven sus órdenes; el encargado, las de su empresa; el admin, todas. */
const puedeVerOrden = (req, orden) => isAdmin(req) || (
  orden.empresaId === req.auth.empresaId &&
  (req.auth.rol !== ROLES.PILOTO || orden.pilotoId === req.auth.usuarioId) &&
  (req.auth.rol !== ROLES.CLIENTE || orden.clienteId === req.auth.usuarioId)
);

module.exports = {
  ROLES,
  getEmpresaIdParaEscritura,
  getEmpresaIdParaLectura,
  getWhereEmpresa,
  getWhereRecursoPorId,
  isAdmin,
  puedeVerOrden
};
