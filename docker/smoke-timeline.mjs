// CI smoke test for the summary's timeline image (docs/adr/0007), run inside the runtime image
// with this file mounted: the .wasm and the fonts must be where src/timeline/png.ts looks, and
// both fonts must load. Mirrors png.ts on purpose; the bundle exports nothing to call.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

const require = createRequire(`${process.cwd()}/`);
await initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
const fontBuffers = ["Inter", "NotoEmoji"].map((name) => readFileSync(`assets/fonts/${name}.ttf`));
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="60">
  <text x="10" y="40" font-family="Inter, Noto Emoji" font-size="30">bruh 💀</text></svg>`;
const resvg = new Resvg(svg, { font: { fontBuffers, defaultFontFamily: "Inter" } });
const png = resvg.render().asPng();
// Text drawn means non-transparent pixels; an empty render is a few hundred bytes.
if (png.length < 1000) throw new Error(`timeline smoke: suspiciously small PNG (${png.length} B)`);
console.log(`timeline ok (${png.length} B)`);
