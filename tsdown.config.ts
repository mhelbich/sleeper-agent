import { defineConfig } from "tsdown";

export default defineConfig({
  // migrate: the one-shot `migrate` compose service runs dist/migrate.js from this image.
  // register: slash command registration for self-hosters, run by hand (never on boot).
  entry: { index: "src/index.ts", migrate: "src/db/migrate.ts", register: "src/register.ts" },
  format: "esm",
  platform: "node",
  // The runtime image ships only dist/, so everything is bundled into one file. Except,
  // copied into the image's node_modules instead (docker/Dockerfile):
  // - @snazzah/davey (voice's DAVE encryption): a native addon, with its platform binary;
  // - @resvg/resvg-wasm (the summary's timeline image): its .wasm is resolved as a module
  //   file at runtime (src/timeline/png.ts), the same way in dev, tests and the image.
  deps: {
    alwaysBundle: [/^(?!@snazzah\/davey|@resvg\/resvg-wasm)/],
    neverBundle: ["@snazzah/davey", "@resvg/resvg-wasm"],
  },
  // package.json has "type": "module", so plain .js still loads as ESM.
  outExtensions: () => ({ js: ".js" }),
});
