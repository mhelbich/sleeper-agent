import { defineConfig } from "vitest/config";

// unit: pure logic and PGlite, runs anywhere (`pnpm test`).
// integration: needs the image's ffmpeg, runs in the Dockerfile's `test` stage
// (`pnpm test:integration`), so it always uses the exact ffmpeg build that ships.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.int.test.ts"],
        },
      },
      {
        test: {
          name: "integration",
          include: ["src/**/*.int.test.ts"],
          testTimeout: 60_000,
        },
      },
    ],
  },
});
