import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  staticDir: string;
  cacheMaxBytes: number;
  libraryTtlDays: number;
}

const DEFAULT_PORT = 8080;
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_CACHE_GB = 5;
const DEFAULT_TTL_DAYS = 30;
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');

function positiveNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const portCandidate = positiveNumber(env.PORT);
  const port =
    portCandidate !== null && Number.isInteger(portCandidate) && portCandidate <= 65535
      ? portCandidate
      : DEFAULT_PORT;
  const cacheGb = positiveNumber(env.KTV_CACHE_MAX_GB) ?? DEFAULT_CACHE_GB;
  const ttlCandidate = positiveNumber(env.KTV_LIBRARY_SYNC_TTL_DAYS);
  const libraryTtlDays =
    ttlCandidate !== null && Number.isInteger(ttlCandidate) ? ttlCandidate : DEFAULT_TTL_DAYS;

  return {
    port,
    host: env.HOST?.trim() || DEFAULT_HOST,
    dataDir: env.DATA_DIR?.trim() || path.join(PROJECT_ROOT, 'data'),
    staticDir: env.STATIC_DIR?.trim() || path.join(PROJECT_ROOT, 'web', 'dist'),
    cacheMaxBytes: Math.floor(cacheGb * 1024 ** 3),
    libraryTtlDays,
  };
}
