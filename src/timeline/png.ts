import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { TimelineModel } from "../core/timeline.js";
import { logEvent } from "../log.js";
import { timelineSvg } from "./svg.js";

// SVG → PNG with resvg's WebAssembly build (docs/adr/0007): no native add-on, the same on the
// arm64 server as on a dev machine.
//
// The .wasm is resolved like a module: @resvg/resvg-wasm stays out of the bundle and is copied
// into the image's node_modules (tsdown.config.ts, docker/Dockerfile). The fonts are files in
// assets/fonts/, resolved against the working directory (the repo in dev and tests, /app in the
// image), the way dist/migrate.js finds drizzle/.

const FONT_FILES = ["assets/fonts/Inter.ttf", "assets/fonts/NotoEmoji.ttf"];

let ready: Promise<Uint8Array[]> | null = null;
/** initWasm throws when called twice, so a retry after a font failure must skip it. */
let wasmLoaded = false;

async function load(): Promise<Uint8Array[]> {
  if (!wasmLoaded) {
    const wasm = createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm");
    await initWasm(await readFile(wasm));
    wasmLoaded = true;
  }
  return Promise.all(FONT_FILES.map((file) => readFile(resolve(file))));
}

/**
 * Loads the renderer and the fonts, once. Called at boot so a broken image (missing .wasm or
 * font) shows up right after a deploy; a failed load is retried on the next call.
 */
export function initTimeline(): Promise<Uint8Array[]> {
  ready ??= load().catch((error: unknown) => {
    ready = null;
    throw error;
  });
  return ready;
}

/** The timeline as a PNG. Rendering is synchronous (~0.1 s) and blocks the event loop. */
export async function timelinePng(model: TimelineModel): Promise<Buffer> {
  const fontBuffers = await initTimeline();
  const started = performance.now();
  const svg = timelineSvg(model);
  // wasm-bindgen objects live in wasm memory, which never shrinks: free them right away
  // instead of waiting for the garbage collector's finalizers.
  const resvg = new Resvg(svg, { font: { fontBuffers, defaultFontFamily: "Inter" } });
  let png: Uint8Array;
  try {
    const image = resvg.render();
    try {
      png = image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
  logEvent("summary.timeline", {
    ms: Math.round(performance.now() - started),
    bytes: png.length,
    lanes: model.lanes.length,
  });
  return Buffer.from(png);
}
