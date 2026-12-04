import { describe, expect, it } from "vitest";
import { run } from "./process.js";

// The image's yt-dlp (docker/requirements.txt). No network here: downloading from YouTube in CI
// would be flaky, and GitHub's runners are datacenter IPs YouTube likes to block. Real downloads
// are on the manual checklist (docs/design.md).

describe("yt-dlp in the image", () => {
  it("runs, and still has every flag url-import.ts relies on", async () => {
    const { stdout } = await run("yt-dlp", ["--ignore-config", "--help"], 20_000);
    const help = stdout.toString();
    for (const flag of [
      "--ignore-config",
      "--no-plugin-dirs",
      "--no-cache-dir",
      "--use-extractors",
      "--no-playlist",
      "--js-runtimes",
      "--proxy",
      "--socket-timeout",
      "--match-filter",
      "--max-filesize",
      "--no-progress",
    ]) {
      expect(help, flag).toContain(flag);
    }
  });
});
