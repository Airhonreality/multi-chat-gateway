/**
 * Reglas de arquitectura por capas (docs/01-arquitectura.md, sección 2).
 * Cualquier violación es severidad "error" y hace fallar `pnpm depcruise` (y el job de CI).
 * Las excepciones existentes están marcadas con "EXCEPCIÓN" y documentadas en
 * docs/decisions/e1-capas-dependency-cruiser.md. Cada excepción tiene que tener fecha de revisión.
 */
/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-ciclos",
      severity: "error",
      comment: "Las dependencias circulares rompen la separación de capas y el orden de inicialización.",
      from: { path: "^packages/" },
      to: { circular: true },
    },
    {
      // EXCEPCIÓN E1-03: ciclos de solo tipos (import type) entre componentes de apps/web/src/components/inbox.
      // Se toleran hasta E3, cuando los tipos se muevan a un archivo propio. Cualquier otro ciclo en apps/web falla.
      name: "web-no-ciclos",
      severity: "error",
      comment: "En apps/web no se admiten ciclos salvo los de tipos documentados en E1-03.",
      from: {
        path: "^apps/web/",
        pathNot: "^apps/web/src/components/inbox/(three-column-inbox|conversation-view|conversation-list|context-panel|command-palette)\\.tsx$",
      },
      to: { circular: true },
    },
    {
      name: "no-modulos-sin-resolver",
      severity: "error",
      comment: "Un import que no resuelve indica un paquete no instalado o una ruta rota.",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "contracts-solo-depende-de-zod",
      severity: "error",
      comment: "Contratos (Zod) no importa de core, mock, db, web ni de ningún otro paquete o app del monorepo; solo zod externo.",
      from: { path: "^packages/contracts/" },
      to: {
        path: "^(packages/(?!contracts/)|apps/)",
      },
    },
    {
      name: "contracts-solo-zod-externo",
      severity: "error",
      comment: "Contratos solo puede usar zod como dependencia externa.",
      from: { path: "^packages/contracts/src/" },
      to: {
        path: "(^|/)node_modules/",
        pathNot: "(^|/)node_modules/zod/",
      },
    },
    {
      name: "core-no-importa-adaptadores",
      severity: "error",
      comment: "Core (dominio, aplicación y puertos) no importa de mock, db ni web, ni de apps.",
      from: { path: "^packages/core/" },
      to: { path: "^(packages/(mock|db|channel-|realtime-|jobs-|ai/|connectors/|secrets/|observability/|ui/)|apps/)" },
    },
    {
      name: "core-no-sdks-de-infraestructura",
      severity: "error",
      comment: "Core no importa SDKs de base de datos, jobs, realtime ni de framework.",
      from: { path: "^packages/core/" },
      to: {
        path: "(^|/)node_modules/(drizzle-orm|@electric-sql/pglite|@neondatabase/serverless|pg|inngest|ably|next|react|react-dom)/",
      },
    },
    {
      name: "dominio-no-importa-aplicacion",
      severity: "error",
      comment: "El dominio es puro: no depende de los casos de uso.",
      from: { path: "^packages/core/src/domain\\.ts$" },
      to: { path: "^packages/core/src/application\\.ts$" },
    },
    {
      // EXCEPCIÓN E1-01: domain.ts usa contracts (tipos) y EXCEPCIÓN E1-04: domain.ts importa el tipo Result de ports.ts.
      // Ambas están en docs/decisions/e1-capas-dependency-cruiser.md.
      name: "dominio-solo-contracts-zod-y-result",
      severity: "error",
      comment: "El dominio solo puede importar zod, contratos y el tipo Result de ports.ts (E1-01, E1-04).",
      from: { path: "^packages/core/src/domain\\.ts$" },
      to: {
        path: "^(packages/(?!contracts/)|apps/)",
        pathNot: "^packages/core/src/ports\\.ts$",
      },
    },
    {
      name: "puertos-no-importan-aplicacion",
      severity: "error",
      comment: "Los puertos son interfaces; no dependen de los casos de uso.",
      from: { path: "^packages/core/src/ports\\.ts$" },
      to: { path: "^packages/core/src/application\\.ts$" },
    },
    {
      name: "mock-y-db-no-importan-web",
      severity: "error",
      comment: "Adaptadores y repositorios no dependen de la capa de presentación.",
      from: { path: "^packages/(mock|db)/" },
      to: { path: "^apps/web/" },
    },
    {
      name: "paquetes-no-importan-apps",
      severity: "error",
      comment: "Los paquetes no dependen de ninguna aplicación; la composición vive en apps/*.",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "apps-no-importan-otra-app",
      severity: "error",
      comment: "Ninguna app importa de apps/web salvo la propia app.",
      from: { path: "^apps/(?!web/)" },
      to: { path: "^apps/web/" },
    },
    {
      name: "web-no-drivers-de-base-de-datos",
      severity: "error",
      comment: "La presentación no usa Drizzle ni drivers de base de datos directamente (ver docs/01-arquitectura.md, sección 2).",
      from: { path: "^apps/web/" },
      to: {
        path: "(^|/)node_modules/(drizzle-orm|drizzle-kit|@electric-sql/pglite|@neondatabase/serverless|pg)/",
      },
    },
    {
      name: "web-no-sdk-de-proveedor",
      severity: "error",
      comment: "La presentación no importa SDKs de proveedor (realtime, jobs) directamente; deben ir en adaptadores de packages/*.",
      from: {
        path: "^apps/web/",
        // EXCEPCIÓN E1-02: Inngest vive todavía en apps/web (route.ts y functions.ts). Migrar a packages/jobs-inngest en E6.
        pathNot: "^apps/web/src/(app/api/inngest/route\\.ts|lib/inngest/functions\\.ts)$",
      },
      to: {
        path: "(^|/)node_modules/(inngest|ably)/",
      },
    },
  ],
  options: {
    doNotFollow: { path: "(^|/)node_modules/" },
    // node_modules se incluye como hoja (doNotFollow) para que las reglas de SDKs externos y de imports sin resolver funcionen.
    exclude: {
      path: "(^|/)(\\.next|dist|coverage|\\.turbo|test-results|storybook-static)/",
    },
    moduleSystems: ["es6", "cjs"],
    tsPreCompilationDeps: true,
    // El tsconfig de apps/web define los alias @/* y los @agency/* hacia su fuente. Así un import de @agency/mock
    // desde packages/core se resuelve a su código fuente aunque core no declare esa dependencia (y la regla dispara).
    tsConfig: { fileName: "apps/web/tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["main", "types", "typings"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".d.ts"],
    },
    reporterOptions: {
      dot: { collapsePattern: "node_modules/(@[^/]+/[^/]+|[^/]+)" },
    },
  },
};
