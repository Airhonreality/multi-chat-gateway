export { SourceConnectorError } from "./errors";
export { parseCsv, type CsvTable } from "./csv";
export {
  FileCatalogConnector,
  FileSourceConfigSchema,
  type FileIntrospection,
  type FileReader,
  type FileSourceConfig,
} from "./file-connector";
export {
  RestApiConnector,
  RestSourceConfigSchema,
  type HttpFetch,
  type RestConnectorDeps,
  type RestSourceConfig,
  type SecretReader,
} from "./rest-connector";
export { createSimulatedRestApi, type SimulatedRestApi, type SimulatedRestOptions } from "./rest-simulator";
export { HashingVectorIndex, embedText } from "./vector";
export * from "./fixtures";
