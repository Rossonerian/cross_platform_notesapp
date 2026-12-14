import { createEdgeApp } from './app.js';
import { createNeonExecutor, type SqlExecutor } from './db.js';

export { createEdgeApp, type EdgeAppDeps } from './app.js';
export { applyMigrations, createNeonExecutor, type SqlExecutor, type SqlRow } from './db.js';

export interface EdgeEnv {
  DATABASE_URL?: string;
  EDGE_BOOTSTRAP_SECRET?: string;
  CORS_ORIGINS?: string;
}

let cachedDb: SqlExecutor | null = null;
let cachedDatabaseUrl: string | null = null;

function getExecutor(databaseUrl: string): SqlExecutor {
  if (!cachedDb || cachedDatabaseUrl !== databaseUrl) {
    cachedDb = createNeonExecutor(databaseUrl);
    cachedDatabaseUrl = databaseUrl;
  }
  return cachedDb;
}

export default {
  fetch(request: Request, env: EdgeEnv): Promise<Response> | Response {
    const app = createEdgeApp({
      db: getExecutor(env.DATABASE_URL ?? ''),
      bootstrapSecret: env.EDGE_BOOTSTRAP_SECRET,
      corsOrigins: env.CORS_ORIGINS,
    });
    return app.fetch(request);
  },
};
