// Firebase ID-token verification without firebase-admin.
//
// Step 1 (offline, cryptographic) follows Firebase's documented procedure for
// verifying ID tokens with a third-party JWT library:
//   https://firebase.google.com/docs/auth/admin/verify-id-tokens
//   - signature by one of Google's securetoken keys (RS256 only, kid must match)
//   - iss = https://securetoken.google.com/<projectId>, aud = <projectId>
//   - exp in the future, iat and auth_time in the past, sub = non-empty uid
//
// Step 2 (online, authoritative) asks Firebase Authentication about the user,
// like the Admin SDK's verifyIdToken(token, checkRevoked = true):
//   - user deleted          -> rejected
//   - user disabled         -> rejected
//   - tokens revoked after this sign-in (validSince) -> rejected
//   - emailVerified is taken from the live account record, not the token.

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const MAX_TOKEN_LENGTH = 4096;
const CLOCK_TOLERANCE_SEC = 5;
// Firebase-generated uids are alphanumeric; this also makes the uid safe to use
// as a Firestore document id (no "/" path tricks).
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export type VerifiedToken = { uid: string; authTime: number; iat: number };
export type AccountRecord = { exists: boolean; disabled: boolean; emailVerified: boolean; validSince: number | null };
export type AuthResult =
  | { ok: true; user: { uid: string; emailVerified: boolean } }
  | { ok: false; reason: string };

export class TokenError extends Error {}

export function createIdTokenVerifier(opts: {
  projectId: string;
  keySet?: JWTVerifyGetKey;
  now?: () => number; // ms, for tests
}) {
  const keySet = opts.keySet ?? createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
  const issuer = `https://securetoken.google.com/${opts.projectId}`;

  return async function verifyIdToken(token: string): Promise<VerifiedToken> {
    if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH || token.split(".").length !== 3) {
      throw new TokenError("malformed");
    }
    const nowSec = Math.floor((opts.now?.() ?? Date.now()) / 1000);
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms: ["RS256"],
        issuer,
        audience: opts.projectId,
        requiredClaims: ["sub", "iat", "exp", "auth_time"],
        clockTolerance: CLOCK_TOLERANCE_SEC,
        currentDate: new Date(nowSec * 1000),
      }));
    } catch (err) {
      throw new TokenError((err as { code?: string }).code ?? "invalid");
    }
    const { sub, iat, auth_time: authTime } = payload as { sub?: unknown; iat?: unknown; auth_time?: unknown };
    if (typeof sub !== "string" || !UID_RE.test(sub)) throw new TokenError("bad-sub");
    if (typeof iat !== "number" || iat > nowSec + CLOCK_TOLERANCE_SEC) throw new TokenError("bad-iat");
    if (typeof authTime !== "number" || authTime > nowSec + CLOCK_TOLERANCE_SEC) throw new TokenError("bad-auth-time");
    return { uid: sub, authTime, iat };
  };
}

/** Looks up the live account record with Firebase Auth (Identity Toolkit API). */
export function createAccountLookup(opts: {
  projectId: string;
  getAccessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  baseUrl?: string; // override for tests / emulator
}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl ?? "https://identitytoolkit.googleapis.com"}/v1/projects/${opts.projectId}/accounts:lookup`;

  return async function lookup(uid: string): Promise<AccountRecord> {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await opts.getAccessToken()}` },
      body: JSON.stringify({ localId: [uid] }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`accounts:lookup failed: ${res.status} ${body?.error?.status ?? ""}`);
    const u = Array.isArray(body.users) ? body.users.find((x: { localId?: string }) => x.localId === uid) : undefined;
    if (!u) return { exists: false, disabled: false, emailVerified: false, validSince: null };
    const validSince = u.validSince !== undefined ? Number(u.validSince) : null;
    return {
      exists: true,
      disabled: u.disabled === true,
      emailVerified: u.emailVerified === true,
      validSince: Number.isFinite(validSince) ? validSince : null,
    };
  };
}

/** Combines both steps. Never throws for bad tokens; throws only for outages. */
export function createAuthenticator(
  verify: (token: string) => Promise<VerifiedToken>,
  lookup: (uid: string) => Promise<AccountRecord>,
) {
  return async function authenticate(token: string): Promise<AuthResult> {
    let t: VerifiedToken;
    try {
      t = await verify(token);
    } catch (err) {
      if (err instanceof TokenError) return { ok: false, reason: `token:${err.message}` };
      throw err; // e.g. Google keys unreachable -> 500, fail closed
    }
    const account = await lookup(t.uid); // outage -> throws -> 500, fail closed
    if (!account.exists) return { ok: false, reason: "user-deleted" };
    if (account.disabled) return { ok: false, reason: "user-disabled" };
    if (account.validSince !== null && t.authTime < account.validSince) return { ok: false, reason: "token-revoked" };
    return { ok: true, user: { uid: t.uid, emailVerified: account.emailVerified } };
  };
}
