import { createRemoteJWKSet, errors, jwtVerify } from "jose";

const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
export const providerLogoutPath = "/api/v1/auth/backchannel-logout";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let keyEndpoint: string | undefined;

export function providerClaim(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.includes("\0")
  );
}

export async function verifyProviderLogout(
  token: string,
  issuer: string,
  audience: string,
  keyUrl: string | undefined,
) {
  if (!keyUrl) throw new Error("OIDC signing keys unavailable");
  const endpoint = new URL(keyUrl);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.origin !== new URL(issuer).origin
  )
    throw new Error("OIDC signing key origin mismatch");
  if (!jwks || keyEndpoint !== endpoint.href) {
    jwks = createRemoteJWKSet(endpoint);
    keyEndpoint = endpoint.href;
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: ["RS256"],
      typ: "logout+jwt",
      requiredClaims: ["sub", "sid", "jti", "iat", "exp", "events"],
      maxTokenAge: "5 minutes",
      clockTolerance: 30,
    });
    const event =
      typeof payload.events === "object" &&
      payload.events !== null &&
      (payload.events as Record<string, unknown>)[logoutEvent];
    if (
      "nonce" in payload ||
      !event ||
      typeof event !== "object" ||
      Array.isArray(event) ||
      !providerClaim(payload.sub) ||
      !providerClaim(payload.sid) ||
      !providerClaim(payload.jti)
    )
      return null;
    return { principal: payload.sub, sid: payload.sid };
  } catch (error) {
    if (
      error instanceof errors.JOSEError &&
      !(error instanceof errors.JWKSTimeout)
    )
      return null;
    throw error;
  }
}
