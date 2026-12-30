import {
  createEdgeApp,
  createPairFailureLimiter,
  type EdgeAppDeps,
  type PairFailureLimiter,
} from './app.js';
import {
  applyMigrations,
  buildPgConfig,
  createPgClientExecutor,
  createPgPoolExecutor,
  runClientTransaction,
  type ClosableExecutor,
  type PgConfigResult,
  type PoolLikeClient,
  type SqlExecutor,
  type SqlRow,
} from './db.js';
import {
  DEFAULT_CORS_ORIGINS,
  readServerConfig,
  type ServerConfig,
  type ServerEnv,
} from './env.js';

export {
  createEdgeApp,
  createPairFailureLimiter,
  type EdgeAppDeps,
  type PairFailureLimiter,
};
export {
  applyMigrations,
  buildPgConfig,
  createPgClientExecutor,
  createPgPoolExecutor,
  runClientTransaction,
  type ClosableExecutor,
  type PgConfigResult,
  type PoolLikeClient,
  type SqlExecutor,
  type SqlRow,
};
export {
  DEFAULT_CORS_ORIGINS,
  readServerConfig,
  type ServerConfig,
  type ServerEnv,
};

export interface EdgeExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const sharedPairLimiter = createPairFailureLimiter();

export default {
  async fetch(
    request: Request,
    env: ServerEnv,
    ctx?: EdgeExecutionContext,
  ): Promise<Response> {
    const config = readServerConfig(env);
    if (!config.databaseUrl) {
      return new Response(
        JSON.stringify({ error: 'DATABASE_URL is not configured' }),
        {
          status: 503,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Request-Id': crypto.randomUUID(),
          },
        },
      );
    }

    const db = createPgClientExecutor(config.databaseUrl, config.caCert);
    const app = createEdgeApp({
      db,
      bootstrapSecret: config.bootstrapSecret,
      corsOrigins: config.corsOrigins,
      pairLimiter: sharedPairLimiter,
    });

    try {
      return await app.fetch(request);
    } finally {
      const closePromise = db.close().catch(() => undefined);
      if (ctx?.waitUntil) {
        ctx.waitUntil(closePromise);
      } else {
        await closePromise;
      }
    }
  },
};
