import { createApp } from './server.ts';
import { MemoryStorage, PostgresStorage } from './storage.ts';

const { DATABASE_URL, PORT = '8081', STATIC_DIR, ALLOWED_ORIGINS = '', RENDER_EXTERNAL_URL = '' } = process.env;

const storage = DATABASE_URL ? await PostgresStorage.open(DATABASE_URL) : new MemoryStorage();
const app = createApp({
  storage,
  ...(STATIC_DIR && { staticDir: STATIC_DIR }),
  // Behind a proxy the Host header may not be the public address, so the server can't recognize
  // its own pages by it. Render provides the real one.
  allowedOrigins: [...ALLOWED_ORIGINS.split(/[\s,]+/), RENDER_EXTERNAL_URL].filter(Boolean),
});

app.http.listen(Number(PORT), () => console.log(`Listening on ${PORT}, storing in ${DATABASE_URL ? 'Postgres' : 'memory'}`));

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void app.close().then(() => process.exit(0));
  });
}
