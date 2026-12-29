import { createPgPoolExecutor, type ClosableExecutor } from './db.js';
import { readServerConfig } from './env.js';
import { loadLocalEnvFile } from './env-file.js';
import { migrateDatabase } from './migrate.js';

async function main(): Promise<void> {
  const supabase = process.argv.slice(2).includes('--supabase');
  loadLocalEnvFile();
  const config = readServerConfig(process.env);

  if (!config.databaseUrl) {
    console.error('DATABASE_URL is not set. Run "pnpm selfhost setup" first.');
    process.exitCode = 1;
    return;
  }

  let db: ClosableExecutor | undefined;
  try {
    db = createPgPoolExecutor(config.databaseUrl, config.caCert);
    await migrateDatabase(db, { supabase });
    console.log(supabase ? 'Database ready for direct Supabase sync.' : 'Database ready.');
  } catch (err) {
    console.error(
      `The database could not be prepared: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    process.exitCode = 1;
  } finally {
    await db?.close();
  }
}

void main();
