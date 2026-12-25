export {
  BaileysGatewayChannel,
  BAILEYS_GATEWAY_CAPABILITIES,
  type BaileysChannelOptions,
  type BaileysGatewaySecrets,
  type BaileysSendOutcome,
  type BaileysTarget,
} from "./channel";
export type { GatewayCommandRecord, GatewayCommandStatus, GatewayCommandStore, NewGatewayCommand } from "./command-store";
export { GATEWAY_DELIVERED_TIMEOUT_MS, DELIVERED_TIMEOUT_CODE, reapStaleDeliveredCommands } from "./command-store";
export { MemoryGatewayCommandStore } from "./memory-store";
export {
  GATEWAY_ID_HEADER,
  GATEWAY_MAX_SKEW_MS,
  GATEWAY_PATHS,
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_TIMESTAMP_HEADER,
  GatewayAckBody,
  GatewayCommand,
  GatewayCommandsResponse,
  GatewayEnvelope,
  GatewayHealthType,
  bodyDigest,
  canonicalString,
  gatewayIdFromHeaders,
  signGatewayRequest,
  verifyGatewayRequest,
  type GatewayAckResult,
  type GatewayVerifyFailure,
} from "./protocol";
export { CODIGO_LIMITE_ENVIO } from "./protocol";
