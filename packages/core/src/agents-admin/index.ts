/*
 * Administración de agentes, flujos y herramientas (E14). Casos de uso puros: la CLI, la UI y el
 * runtime los llaman con puertos inyectados. Los puertos de persistencia los implementa packages/db.
 */
export {
  AGENTES_ADMIN_CODIGOS,
  AgentesAdminError,
  lanzarProblemas,
  type AgentesAdminCodigo,
  type ProblemaAgentes,
} from "./errors";
export type {
  AgentesAdminDeps,
  AgentRepositoryPort,
  AgenteRegistro,
  AgenteVersionRegistro,
  FlowRepositoryPort,
  FlujoRegistro,
  FlujoVersionRegistro,
  FuenteConHerramientas,
  FuenteRegistro,
  FuenteTipo,
  GuardarFuenteEntrada,
  HerramientaDescubierta,
  HerramientaFuenteRegistro,
  McpDiscoveryPort,
  OpcionesPublicacion,
  PublicacionEntrada,
  ToolSourceRepositoryPort,
} from "./ports";
export { crearAgente, publicarVersionAgente, parsearAgente, problemasDeHerramientas, type PublicacionAgente } from "./agentes";
export { crearFlujo, publicarVersionFlujo, parsearFlujo, problemasDeFlujo, type PublicacionFlujo } from "./flujos";
export {
  registrarFuente,
  descubrirHerramientas,
  habilitarHerramienta,
  deshabilitarHerramienta,
  cambiarHabilitacionHerramienta,
  normalizarEsquema,
  evaluarHerramienta,
  FuenteEntrada,
  NOMBRE_FUENTE,
  type FuenteGuardada,
  type HerramientaRechazada,
  type ResultadoDescubrimiento,
} from "./fuentes";
export {
  aplicarConfiguracion,
  planificarConfiguracion,
  type AccionConfiguracion,
  type AccionPlan,
  type ModoConfiguracion,
  type OpcionesAplicacion,
  type PlanConfiguracion,
  type TipoElementoConfiguracion,
} from "./configuracion";
