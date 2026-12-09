import { startServer } from './server/index.ts';

startServer().catch((err: unknown) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
