import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { POST } from '../route';

describe('POST /api/webhooks/instagram security hardening (CQ-08)', () => {
  it('rejects invalid HMAC signature with 401 BEFORE JSON.parse on malformed body', async () => {
    const req = new NextRequest('http://localhost:3000/api/webhooks/instagram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body: '{not-valid-json',
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('rejects missing signature with 401 even on valid JSON body', async () => {
    const req = new NextRequest('http://localhost:3000/api/webhooks/instagram', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ object: 'instagram', entry: [] }),
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
  });
});
