import { execFileSync } from 'node:child_process';
import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { createHttpMapsClient } from './google/http-client.js';
import { createRedis } from './redis.js';

/** The commit this server runs, or nothing when it is not a git checkout. */
function currentVersion(): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
}

const version = currentVersion();
const config = loadConfig(process.env);
const { db, pool } = createDb(config.databaseUrl);

const PgSessionStore = connectPgSimple(session);

const app = createApp({
  db,
  sessionSecret: config.sessionSecret,
  sessionStore: new PgSessionStore({ pool, createTableIfMissing: true }),
  secureCookies: config.secureCookies,
  ...(config.google ? { google: config.google } : {}),
  ...(config.github ? { github: config.github } : {}),
  clientUrl: config.clientUrl,
  ...(version ? { version } : {}),
  quotaCaps: config.quotaCaps,
  ...(config.redisUrl ? { redis: createRedis(config.redisUrl) } : {}),
  ...(config.googleApiKey ? { maps: createHttpMapsClient({ apiKey: config.googleApiKey }) } : {}),
});

app.listen(config.port, () => {
  console.log(`Junro server listening on port ${config.port}`);
});
