/**
 * scripts/set-admin-password.ts
 *
 * One-time utility to set (or reset) an admin user's password using
 * WebCrypto PBKDF2-HMAC-SHA256 (`lib/auth/password.ts` — 100% Cloudflare Workers compatible).
 *
 * Usage:
 *   npx tsx scripts/set-admin-password.ts <email> <password>
 */

import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import path from 'path';
import { hashPassword, validatePassword } from '../lib/auth/password';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

async function main() {
  const [, , email, password] = process.argv;

  if (!email || !password) {
    console.error('Usage: npx tsx scripts/set-admin-password.ts <email> <password>');
    process.exit(1);
  }

  const validationErr = validatePassword(password);
  if (validationErr) {
    console.error('Invalid password:', validationErr);
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  const hash = await hashPassword(password);

  const { data, error } = await supabase
    .from('admin_users')
    .update({ password_hash: hash })
    .eq('email', email.toLowerCase().trim())
    .select('id, email, role')
    .single();

  if (error) {
    console.error('Failed to update admin password:', error.message);
    process.exit(1);
  }

  console.log(`Password updated for admin: ${data.email} (role: ${data.role})`);
}

main().catch((err) => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
