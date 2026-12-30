import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/tests/**/*.{test,spec}.ts', 'tests/**/*.{test,spec}.ts'],
    passWithNoTests: true,
    globals: true,
    // 10s was too tight: heavy suites (opcodePatch, cli) run for seconds on their
    // own but exceed it under full-suite parallelism, which showed up as random
    // timeout failures unrelated to any real regression.
    testTimeout: 30000,
    // The CLI suite spawns ~90 node processes. Running every file in parallel
    // starved the rest and produced timeouts in unrelated files (opcodePatch,
    // agentWorkflow) that pass in isolation, so cap the worker pool.
    // minWorkers must be set too, otherwise the default minimum exceeds the cap.
    minWorkers: 1,
    maxWorkers: 2
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  }
});