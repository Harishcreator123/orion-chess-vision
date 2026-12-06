import { createApp } from './app.js';

const { server, config } = createApp();

server.listen(config.port, () => {
  const passwordMode = config.bossPasswordFromEnv
    ? 'configured via BOSS_PASSWORD env var'
    : `default constant (${config.bossPassword}) — set BOSS_PASSWORD env var in production`;
  console.log(`[O.R.I.O.N. Chess Vision Server] listening on http://localhost:${config.port}`);
  console.log(`[Auth] Boss password ${passwordMode}`);
  console.log(`[SQLite] Database path: ${config.dbPath}`);
});
