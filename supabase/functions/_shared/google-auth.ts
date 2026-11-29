// Server-to-server authentication with Google APIs using a service account
// (OAuth 2.0 JWT-bearer flow, RFC 7523). Implemented with `jose` + WebCrypto,
// because the Node-only firebase-admin / google-auth-library packages do not
// run reliably in the Supabase Edge Runtime.
//
// The service-account private key is read from a Supabase function secret.
// It never leaves the server, is never logged, and is never sent anywhere
// except as a signature (the key itself is not transmitted).

import { importPKCS8, SignJWT } from "jose";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export type ServiceAccount = {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  project_id: string;
};

/** Accepts the service-account JSON as plain JSON or base64-encoded JSON. */
export function parseServiceAccount(raw: string | undefined): ServiceAccount {
  if (!raw) throw new Error("service account secret is not set");
  let text = raw.trim();
  if (!text.startsWith("{")) {
    try {
      text = new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
    } catch {
      throw new Error("service account secret is not valid JSON or base64");
    }
  }
  let sa: Record<string, unknown>;
  try {
    sa = JSON.parse(text);
  } catch {
    throw new Error("service account secret is not valid JSON");
  }
  if (sa.type !== "service_account" || typeof sa.client_email !== "string" ||
      typeof sa.private_key !== "string" || typeof sa.project_id !== "string" ||
      !sa.private_key.includes("PRIVATE KEY")) {
    throw new Error("service account secret is missing required fields");
  }
  return {
    client_email: sa.client_email,
    private_key: sa.private_key,
    private_key_id: typeof sa.private_key_id === "string" ? sa.private_key_id : undefined,
    project_id: sa.project_id,
  };
}

export type TokenSource = { getToken(): Promise<string> };

/** Caches the access token until shortly before it expires; one refresh at a time. */
export function createTokenSource(
  sa: ServiceAccount, scopes: string[], fetchImpl: typeof fetch = fetch,
): TokenSource {
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;
  let keyPromise: Promise<CryptoKey> | null = null;

  async function refresh(): Promise<string> {
    keyPromise ??= importPKCS8(sa.private_key, "RS256") as Promise<CryptoKey>;
    const key = await keyPromise;
    const header: { alg: string; typ: string; kid?: string } = { alg: "RS256", typ: "JWT" };
    if (sa.private_key_id) header.kid = sa.private_key_id;
    const assertion = await new SignJWT({ scope: scopes.join(" ") })
      .setProtectedHeader(header)
      .setIssuer(sa.client_email)
      .setSubject(sa.client_email)
      .setAudience(GOOGLE_TOKEN_URL)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    const res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || typeof body.access_token !== "string") {
      // Only the OAuth error code is surfaced (never the assertion or key).
      throw new Error(`google oauth token request failed: ${res.status} ${body.error ?? ""}`);
    }
    const ttl = typeof body.expires_in === "number" ? body.expires_in : 3600;
    cached = { token: body.access_token, expiresAt: Date.now() + (ttl - 120) * 1000 };
    return cached.token;
  }

  return {
    async getToken() {
      if (cached && Date.now() < cached.expiresAt) return cached.token;
      inflight ??= refresh().finally(() => { inflight = null; });
      return inflight;
    },
  };
}
