// Ráfaga de mensajes entrantes simulados (F6, punto 1; criterio E6: menos de 1 s). Solo mock local.
// Requiere que la ruta exista: DATA_MODE=mock y NODE_ENV distinto de production; si no, responde 404.
// Uso: k6 run -e BASE_URL=http://localhost:3000 -e CONVERSATION_ID=<uuid> scripts/load/rafaga-entrante.js
import http from 'k6/http';
import { check } from 'k6';
import { assertTarget } from './_guard.js';

const BASE = assertTarget(__ENV.BASE_URL || 'http://localhost:3000');
const CONVERSATION_ID = __ENV.CONVERSATION_ID || 'e0000000-0000-4000-8000-000000000001';
// Fracción de envíos que reutilizan providerEventId (reenvíos del proveedor). Deben ser idempotentes.
const REPLAY_RATIO = Number(__ENV.REPLAY_RATIO || '0.2');

export const options = {
  scenarios: {
    rafaga: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || '20'),
      timeUnit: '1s',
      duration: __ENV.DURATION || '30s',
      preAllocatedVUs: 10,
      maxVUs: 50,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1000'],
  },
};

export default function () {
  const replay = Math.random() < REPLAY_RATIO;
  const providerEventId = replay
    ? `k6-replay-${__VU % 5}`
    : `k6-${__VU}-${__ITER}-${Date.now()}`;
  const res = http.post(
    `${BASE}/api/realtime/simulate-inbound`,
    JSON.stringify({ conversationId: CONVERSATION_ID, text: `Ráfaga ${__ITER}`, providerEventId }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: replay ? 'entrante-reenvio' : 'entrante-nuevo' } },
  );
  check(res, {
    'aceptado (200)': (r) => r.status === 200,
  });
}
