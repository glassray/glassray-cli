/**
 * The Glassray public REST contract, defined LOCALLY as plain TypeScript so this
 * package stays dependency-free and self-contained — its only couplings are
 * runtime boundaries (HTTPS to the Glassray API, and shelling out to the
 * `claude` CLI). Kept in sync with the API by hand.
 */

/** `GET /api/public/setup/config` — WorkOS coordinates the CLI needs to run the device flow. */
export interface SetupConfigResponse {
  /** AuthKit domain — the OAuth issuer + device-endpoint host. `null` when CLI-auth is disabled. */
  authkitDomain: string | null;
  /** WorkOS client id for the public CLI app (device grant `client_id`). */
  clientId: string | null;
  /** Absolute URL of the customer-facing MCP server, for `glassray mcp add`. */
  mcpUrl: string;
  /** Human-facing base URL of this Glassray deployment (dashboard, connect deep-links). */
  appUrl: string;
}

/** `POST /api/public/setup/exchange` request body. Bearer header = AuthKit access token. */
export interface SetupExchangeRequest {
  /** Org name to provision when the signed-in user has no organization yet. */
  orgName?: string;
  /** Which org to scope to when the user belongs to several (id, slug, or name) — validated against their memberships. */
  organizationId?: string;
  /** Provision a new org named `orgName` even though the user already has orgs — the picker's "create" choice. */
  createOrg?: boolean;
}

/** One selectable org in the exchange's `multi-org` 409 body — rendered as the CLI's org picker. */
export interface SetupExchangeOrgOption {
  id: string;
  name: string;
  /** The caller's role in that org (`null` when unknown) — non-admin orgs are marked in the picker (the exchange admin-gates). */
  roleSlug: string | null;
}

/** `GET /api/public/setup/orgs` — the organizations the signed-in person is an active member of. */
export interface SetupOrgsResponse {
  orgs: SetupExchangeOrgOption[];
}

/** `POST /api/public/setup/exchange` success — the minted org API key, returned exactly once. */
export interface SetupExchangeResponse {
  /** WorkOS `org_<ulid>` the CLI is now scoped to. */
  organizationId: string;
  /** Display name of that organization. */
  orgName: string;
  /** The org API key (carries `mcp:read` + `mcp:write`). `value` is shown ONCE. */
  apiKey: { id: string; value: string };
  /** True when this call provisioned a brand-new organization. */
  created: boolean;
  /** Email of the signed-in user, for the CLI's "signed in as" line. */
  userEmail: string | null;
}

/**
 * `GET /api/public/v1/setup/status` — the two fields this CLI reads, to confirm a
 * key works and name its organization. The server sends more (sources,
 * projects, GitHub and Slack state); the CLI ignores it.
 */
export interface SetupStatusResponse {
  organizationId: string;
  /** Total traces ingested across the org. */
  traceCount: number;
}

/**
 * WorkOS device-authorization response (RFC 8628 §3.2). Raw-fetched — the
 * `@workos-inc/node` SDK has no device methods.
 */
export interface DeviceAuthResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  /** Minimum poll interval in seconds (defaults to 5 when absent). */
  interval?: number;
}

/**
 * WorkOS device token-poll response. On success the OAuth fields are present; on
 * a pending/slow-down/failure poll the `error` field carries the RFC 8628 code.
 */
export interface DeviceTokenResponse {
  access_token?: string;
  refresh_token?: string;
  organization_id?: string | null;
  user?: { id?: string; email?: string | null } | null;
  /** RFC 8628 poll error: `authorization_pending` | `slow_down` | `expired_token` | `access_denied`. */
  error?: string;
  error_description?: string;
}
