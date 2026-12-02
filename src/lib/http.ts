/**
 * Typed fetch wrappers for the Glassray public REST API, plus the raw WorkOS
 * device-flow client. Zero-dependency (native `fetch`). Errors surface the
 * server's `{ error }` / `{ message }` field so the caller shows the real reason.
 *
 * The ONLY runtime coupling to Glassray is these HTTP calls — no shared code is
 * imported (the contract types are defined locally in `./types.js`).
 */
import { CliError, EXIT } from "./errors.js";
import type {
  DeviceAuthResponse,
  DeviceTokenResponse,
  SetupConfigResponse,
  SetupExchangeRequest,
  SetupExchangeResponse,
  SetupStatusResponse,
} from "./types.js";

/** Default per-request budget (ms). Device polling passes its own signals. */
const DEFAULT_TIMEOUT_MS = 30_000;
/** How long the cheap "does this deployment have that route" question may take. */
const PROBE_TIMEOUT_MS = 10_000;

/** Pull a human error message out of a parsed error body. */
const errorMessage = (body: unknown, fallback: string): string => {
  if (body && typeof body === "object") {
    const rec = body as Record<string, unknown>;
    if (typeof rec.error === "string" && rec.error !== "") return rec.error;
    if (typeof rec.message === "string" && rec.message !== "") return rec.message;
  }
  return fallback;
};

/** Parse a response body as JSON, tolerating an empty body. Non-JSON bodies (an
 * HTML error page) are NOT surfaced verbatim — a 404 must read as one line, not
 * a page dump. */
const parseBody = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  if (text === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
};

/** Remediation shown when an org-key call comes back unauthorized (stale / revoked / wrong-endpoint key). */
export const ORG_KEY_HINT =
  "your API key looks invalid or revoked — run `glassray logout`, then `glassray login` (or pass a valid --api-key)";

/**
 * A JSON request that throws a `CliError` carrying the server's message on
 * non-2xx. `authHint` (when given) is attached to the error on a 401 so the
 * caller can suggest a fix (e.g. `glassray logout`).
 */
const requestJson = async <T>(
  url: string,
  init: RequestInit & { timeoutMs?: number; authHint?: string } = {},
): Promise<T> => {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, authHint, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new CliError(`could not reach ${url} — ${reason}`, EXIT.UNREACHABLE);
  }
  const body = await parseBody(res);
  if (!res.ok) {
    const fallback = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""} from ${new URL(url).pathname}`;
    const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
    const code = typeof payload?.code === "string" ? payload.code : undefined;
    const hint = res.status === 401 ? authHint : undefined;
    throw new CliError(errorMessage(body, fallback), EXIT.FAILURE, code, hint, payload);
  }
  return body as T;
};

/** Bearer-auth headers plus JSON content-type. */
const authJsonHeaders = (bearer: string): Record<string, string> => ({
  authorization: `Bearer ${bearer}`,
  "content-type": "application/json",
});

// ── Glassray setup API ─────────────────────────────────────────────────────────

/** `GET /api/public/setup/config` — the CLI's discovery call (no auth). */
export const getConfig = (endpoint: string): Promise<SetupConfigResponse> =>
  requestJson<SetupConfigResponse>(`${endpoint}/api/public/setup/config`);

/** `POST /api/public/setup/exchange` — swap an AuthKit access token for an org API key. */
export const exchange = (
  endpoint: string,
  accessToken: string,
  body: SetupExchangeRequest,
): Promise<SetupExchangeResponse> =>
  requestJson<SetupExchangeResponse>(`${endpoint}/api/public/setup/exchange`, {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(body),
  });

/** `GET /api/public/setup/orgs` — the signed-in person's organizations (bearer = AuthKit access token). Reads only. */
export const getOrgs = (endpoint: string, accessToken: string): Promise<unknown> =>
  requestJson<unknown>(`${endpoint}/api/public/setup/orgs`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });

/** Whether the deployment can list organizations: yes, no (an older deployment), or it could not be asked right now. */
export type OrgListSupport = "yes" | "no" | "unknown";

/** Ask the deployment whether it has `/api/public/setup/orgs`: 401 without a token when it does, 404 when it is older. */
export const orgListSupport = async (endpoint: string): Promise<OrgListSupport> => {
  try {
    const res = await fetch(`${endpoint}/api/public/setup/orgs`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401) return "yes";
    return res.status === 404 ? "no" : "unknown";
  } catch {
    return "unknown";
  }
};

/** `GET /api/public/v1/setup/status` — which org a key resolves to (bearer = org key). */
export const getStatus = (endpoint: string, apiKey: string): Promise<SetupStatusResponse> =>
  requestJson<SetupStatusResponse>(`${endpoint}/api/public/v1/setup/status`, {
    headers: { authorization: `Bearer ${apiKey}` },
    authHint: ORG_KEY_HINT,
  });

// ── WorkOS device flow (RFC 8628, raw fetch — the SDK has no device methods) ────

/**
 * `POST {workosApi}/user_management/authorize/device` — start the device grant.
 * RFC 8628 §3.1 uses `application/x-www-form-urlencoded`.
 *
 * `{workosApi}` is the WorkOS auth-API base (`GLASSRAY_AUTH_API`), defaulting
 * to the branded Authentication API domain `https://auth-api.glassray.ai` — a
 * CNAME fronting `api.workos.com`, so either host serves this endpoint.
 */
export const authorizeDevice = async (
  workosApi: string,
  clientId: string,
): Promise<DeviceAuthResponse> => {
  const form = new URLSearchParams({ client_id: clientId });
  return requestJson<DeviceAuthResponse>(`${workosApi}/user_management/authorize/device`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
};

/**
 * One poll of `POST {workosApi}/user_management/authenticate` with the
 * device-code grant. Returns the parsed body EVEN on a 4xx (RFC 8628 signals
 * `authorization_pending` / `slow_down` / `expired_token` / `access_denied` as a
 * `{ error }` body with a 400) so the caller can branch; only a network failure
 * throws.
 */
export const pollDeviceToken = async (
  workosApi: string,
  clientId: string,
  deviceCode: string,
): Promise<DeviceTokenResponse> => {
  let res: Response;
  try {
    res = await fetch(`${workosApi}/user_management/authenticate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
      }),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new CliError(`could not reach the auth service at ${workosApi} — ${reason}`, EXIT.UNREACHABLE);
  }
  const body = (await parseBody(res)) as DeviceTokenResponse;
  // A 5xx with no structured error is a genuine outage, not a poll signal.
  if (!res.ok && typeof body.error !== "string") {
    throw new CliError(
      errorMessage(body, `${res.status} ${res.statusText} from the auth service`),
      EXIT.FAILURE,
    );
  }
  return body;
};
