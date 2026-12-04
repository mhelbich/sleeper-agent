// Renders the rarity emojis (assets/emojis/*.svg) to the PNGs that get uploaded to a Discord
// app's Emojis tab (docs/deployment.md, "Rarity emojis"). Discord takes no SVG.
//
//   pnpm emojis
//
// Same renderer as the summary's timeline (resvg-wasm, ADR-0007). The PNGs are committed, so
// self-hosters don't need to run this; run it after changing an SVG.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

const DIR = "assets/emojis";
/** Discord shows emojis at up to 128 px (jumbo); it downscales larger uploads itself. */
const SIZE = 128;

const wasm = createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm");
await initWasm(await readFile(wasm));

for (const file of (await readdir(DIR)).filter((name) => name.endsWith(".svg")).sort()) {
  const svg = await readFile(join(DIR, file), "utf8");
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: SIZE } });
  const image = resvg.render();
  const png = image.asPng();
  image.free();
  resvg.free();
  const out = join(DIR, file.replace(/\.svg$/, ".png"));
  await writeFile(out, png);
  console.log(`${out} (${png.length} bytes)`);
}
