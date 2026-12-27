import { Pool, PoolConfig } from 'pg';

export interface PgPoolEnvConfig {
  connectionString: string;
  ssl?: boolean;
  sslCa?: string;
  max?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
}

// Public root CA used by Supabase direct connections and Supavisor pooler.
// Bundled so production TLS verification stays enabled without extra secrets.
const SUPABASE_ROOT_CA_2021_PEM = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----`;

function normalizePem(value: string): string {
  return value.includes('\n') ? value : value.replace(/\\n/g, '\n');
}

function isSupabaseHost(connectionString: string): boolean {
  try {
    const hostname = new URL(connectionString).hostname.toLowerCase();
    return hostname === 'supabase.co' || hostname.endsWith('.supabase.co')
      || hostname === 'supabase.com' || hostname.endsWith('.supabase.com');
  } catch {
    return false;
  }
}

/**
 * Builds a hardened server-side node-postgres Pool configuration.
 * Must NEVER be called from browser code or given untrusted input.
 */
export function createPgPoolFromConfig(config: PgPoolEnvConfig): Pool {
  if (!config.connectionString || !config.connectionString.trim()) {
    throw new Error('DATABASE_URL es obligatorio para crear el pool de PostgreSQL.');
  }
  // Minimum 2 connections: room commands hold a FOR UPDATE lock on one client
  // while match history persistence may need a second connection.
  const max = config.max ?? 10;
  const sslCa = config.ssl
    ? (config.sslCa?.trim()
      ? normalizePem(config.sslCa.trim())
      : isSupabaseHost(config.connectionString)
        ? SUPABASE_ROOT_CA_2021_PEM
        : undefined)
    : undefined;
  const poolConfig: PoolConfig = {
    connectionString: config.connectionString,
    max: Number.isInteger(max) ? Math.min(50, Math.max(2, max)) : 10,
    idleTimeoutMillis: config.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: config.connectionTimeoutMs ?? 5_000,
    ssl: config.ssl
      ? { rejectUnauthorized: true, ...(sslCa ? { ca: sslCa } : {}) }
      : undefined,
  };
  return new Pool(poolConfig);
}

export function createPgPoolFromEnv(env: NodeJS.ProcessEnv = process.env): Pool {
  const connectionString = env.DATABASE_URL ?? '';
  const ssl = env.DATABASE_SSL === 'true' || env.NODE_ENV === 'production';
  const max = env.DATABASE_POOL_MAX ? Number(env.DATABASE_POOL_MAX) : 10;
  let sslCa = env.DATABASE_SSL_CA;
  if (!sslCa && env.DATABASE_SSL_CA_BASE64) {
    sslCa = Buffer.from(env.DATABASE_SSL_CA_BASE64, 'base64').toString('utf8');
  }
  return createPgPoolFromConfig({
    connectionString,
    ssl,
    sslCa,
    max: Number.isInteger(max) ? max : 10,
  });
}
