import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * Local/staging-only k6 smoke script for Unool.
 * Safety guard: refuses to run against production unool.co unless
 * ALLOW_PROD_K6=true is explicitly authorized by the operator.
 */
const BASE_URL = (__ENV.K6_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
if (/unool\.co/i.test(BASE_URL) && __ENV.ALLOW_PROD_K6 !== 'true') {
  throw new Error(
    `Refusing to load-test production host (${BASE_URL}) without explicit authorization.`
  );
}

export const options = {
  vus: Number(__ENV.K6_VUS || 3),
  duration: __ENV.K6_DURATION || '15s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
};

export default function () {
  const routes = ['/', '/pricing', '/privacy', '/terms', '/templates'];
  for (const path of routes) {
    const res = http.get(`${BASE_URL}${path}`);
    check(res, {
      [`${path} returned 200`]: (r) => r.status === 200,
    });
  }
  sleep(1);
}
