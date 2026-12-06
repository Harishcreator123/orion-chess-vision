import path from 'node:path';

/**
 * Default Boss Command password.
 * Override in production by setting the BOSS_PASSWORD environment variable.
 */
export const DEFAULT_BOSS_PASSWORD = 'ORION_BOSS_2026';

export interface ServerConfig {
  port: number;
  bossPassword: string;
  bossPasswordFromEnv: boolean;
  dbPath: string;
  sessionTtlMs: number;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const envBossPassword = process.env.BOSS_PASSWORD?.trim();
  const envPort = Number(process.env.PORT?.trim());
  const envDbPath = process.env.DB_PATH?.trim();

  return {
    port: overrides.port ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 3001),
    bossPassword: overrides.bossPassword ?? (envBossPassword || DEFAULT_BOSS_PASSWORD),
    bossPasswordFromEnv: overrides.bossPasswordFromEnv ?? Boolean(envBossPassword),
    dbPath: overrides.dbPath ?? (envDbPath || path.resolve(process.cwd(), 'data', 'chess_access.db')),
    sessionTtlMs: overrides.sessionTtlMs ?? 1000 * 60 * 60 * 24, // 24 hours
  };
}
