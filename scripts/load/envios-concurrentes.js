// Envíos concurrentes del operador (F6, punto 1). Solo contra DATA_MODE=mock en local.
// Uso: k6 run -e BASE_URL=http://localhost:3000 -e CONVERSATION_ID=<uuid> scripts/load/envios-concurrentes.js
import http from 'k6/http';
import { check } from 'k6';
import { assertTarget } from './_guard.js';

const BASE = assertTarget(__ENV.BASE_URL || 'http://localhost:3000');
const CONVERSATION_ID = __ENV.CONVERSATION_ID || 'e0000000-0000-4000-8000-000000000001';

export const options = {
  scenarios: {
    envios: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '20s', target: 10 },
        { duration: '40s', target: 10 },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800'],
  },
};

export default function () {
  const res = http.post(
    `${BASE}/api/inbox/conversations/${CONVERSATION_ID}/messages`,
    JSON.stringify({ text: `Carga ${__VU}-${__ITER} ${Date.now()}` }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'envio-operador' } },
  );
  check(res, {
    'envío aceptado (200)': (r) => r.status === 200,
  });
}
