import { logger } from '@/lib/logger';

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Verifies Discord Ed25519 HTTP Interaction signature using Web Crypto API
 * (Cloudflare Workers compatible — no native Node modules needed).
 */
export async function verifyDiscordInteractionSignature(
  rawBody: string,
  signatureHex: string | null,
  timestamp: string | null,
  publicKeyHex: string
): Promise<boolean> {
  if (!signatureHex || !timestamp || !publicKeyHex) return false;
  const sigBytes = hexToBytes(signatureHex);
  const keyBytes = hexToBytes(publicKeyHex);
  if (!sigBytes || !keyBytes || keyBytes.length !== 32) return false;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBytes.buffer as ArrayBuffer,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const data = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify(
      { name: 'Ed25519' },
      cryptoKey,
      sigBytes.buffer as ArrayBuffer,
      data
    );
  } catch (err) {
    logger.warn('Discord Ed25519 signature verification failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
