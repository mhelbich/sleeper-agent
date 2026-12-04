import * as Sentry from "@sentry/node";
import { envSecrets, scrubDeep } from "./scrub.js";

// Error tracking to the self-hosted GlitchTip (Sentry-compatible); off without
// SENTRY_DSN. Errors only. Imported first in index.ts so it's set up before
// anything else runs; uncaught exceptions and unhandled rejections are
// reported by the SDK's default integrations.
// S6: every event and breadcrumb is scrubbed of tokens, credentials and signed file links
// before it leaves (scrub.ts).
const secrets = envSecrets();
Sentry.init({
  dsn: process.env.SENTRY_DSN || undefined,
  environment: process.env.NODE_ENV === "production" ? "production" : "development",
  release: process.env.APP_VERSION || undefined,
  dataCollection: {
    userInfo: false,
    httpBodies: [],
    // Local variables can hold the bot token under any name.
    stackFrameVariables: false,
  },
  beforeSend: (event) => scrubDeep(event, secrets),
  beforeBreadcrumb: (breadcrumb) => scrubDeep(breadcrumb, secrets),
});

/** For errors that are caught and handled, which would otherwise only reach the log. */
export function captureError(message: string, error: unknown) {
  console.error(message, error);
  Sentry.captureException(error, { extra: { message } });
}

/** Sends what's still queued; call before exiting. */
export function flushErrors() {
  return Sentry.close(2000);
}
