import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['{core,server,web}/src/**/*.test.ts'] } });
