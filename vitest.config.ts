import { availableParallelism } from "node:os";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    maxWorkers: Math.max(2, Math.floor(availableParallelism() / 2)),
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          env: { TZ: "UTC" },
          expect: { poll: { timeout: 10_000, interval: 20 } },
          include: ["packages/*/src/**/*.test.ts", "apps/desktop/electron/**/*.test.ts"],
        },
      },
      {
        plugins: [react()],
        resolve: { dedupe: ["react", "react-dom"] },
        test: {
          name: "ui",
          environment: "happy-dom",
          env: { TZ: "UTC" },
          expect: { poll: { timeout: 10_000, interval: 20 } },
          include: ["apps/desktop/src/**/*.test.{ts,tsx}"],
          setupFiles: ["apps/desktop/src/test/setup.ts"],
        },
      },
    ],
  },
});
