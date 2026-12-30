export const DEFAULT_CORS_ORIGINS = [
  'https://localhost',
  'capacitor://localhost',
  'tauri://localhost',
  'http://tauri.localhost',
] as const;

export interface ServerEnv {
  DATABASE_URL?: string;
  DATABASE_CA_CERT?: string;
  EDGE_BOOTSTRAP_SECRET?: string;
  CORS_ORIGINS?: string;
}

export interface ServerConfig {
  databaseUrl: string;
  caCert: string | undefined;
  bootstrapSecret: string | undefined;
  corsOrigins: string | readonly string[];
}

export function readServerConfig(env: ServerEnv): ServerConfig {
  const databaseUrl = (env.DATABASE_URL ?? '').trim();
  const rawCa = env.DATABASE_CA_CERT?.trim();
  const caCert = rawCa && rawCa.length > 0 ? rawCa : undefined;
  const rawSecret = env.EDGE_BOOTSTRAP_SECRET?.trim();
  const bootstrapSecret = rawSecret && rawSecret.length > 0 ? rawSecret : undefined;
  const rawCors = env.CORS_ORIGINS?.trim();
  const corsOrigins = rawCors && rawCors.length > 0 ? rawCors : DEFAULT_CORS_ORIGINS;

  return {
    databaseUrl,
    caCert,
    bootstrapSecret,
    corsOrigins,
  };
}
