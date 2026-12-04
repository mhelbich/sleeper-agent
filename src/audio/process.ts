import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

/** Raised for input the user should hear about ("not an audio file", "too long", …). */
export class ImportError extends Error {
  constructor(
    readonly reason:
      "unsupported" | "tooLarge" | "unreadable" | "silent" | "timeout" | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

/**
 * Runs ffmpeg/ffprobe/yt-dlp with a hard timeout. Never through a shell: arguments are passed
 * as a list, so nothing in them is interpreted.
 */
export function run(
  command: "ffmpeg" | "ffprobe" | "yt-dlp",
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      // Not the bot's environment: no DISCORD_TOKEN or DATABASE_URL for code that parses
      // untrusted files or runs a site's JavaScript (yt-dlp's Node runtime, outside the proxy).
      env: { PATH: process.env.PATH, HOME: tmpdir(), LANG: "C.UTF-8" },
      // Its own process group, so a timeout also kills what it started (yt-dlp → node).
      detached: true,
    });
    const stdout: Buffer[] = [];
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    // Bounded: a hostile file can make ffmpeg log a lot.
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 16_000) stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new ImportError("timeout", `${command} took longer than ${timeoutMs / 1000} s`));
      } else if (code === 0) {
        resolve({ stdout: Buffer.concat(stdout), stderr });
      } else {
        reject(new Error(`${command} exited with ${code}: ${stderr.trim().slice(-2000)}`));
      }
    });
  });
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
