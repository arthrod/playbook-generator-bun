import type { MiddlewareHandler } from "hono";
import { safeEqual } from "../../backend/auth.ts";

export type ReviewAccessEnv = {
  Variables: { reviewOwnerHash: string | null };
};

export function reviewAccess(getAdminToken?: () => string | undefined): MiddlewareHandler<ReviewAccessEnv> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const authorization = c.req.header("authorization") ?? "";
    const hasBearer = /^Bearer(?:\s|$)/i.test(authorization);
    if (hasBearer) {
      const token = getAdminToken?.()?.trim();
      if (!token || !safeEqual(authorization, `Bearer ${token}`)) {
        c.header("WWW-Authenticate", 'Bearer realm="admin"');
        return c.json({ error: "unauthorized" }, 401);
      }
    }

    let session = c.req.header("cookie")?.match(/(?:^|;\s*)pg_sid=([A-Za-z0-9_-]{43})(?=;|$)/)?.[1];
    if (!session) {
      session = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const secure = new URL(c.req.url).protocol === "https:" ||
        c.req.header("x-forwarded-proto") === "https";
      c.header(
        "Set-Cookie",
        `pg_sid=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? "; Secure" : ""}`,
        { append: true },
      );
    }

    c.set("reviewOwnerHash", hasBearer ? null : new Bun.CryptoHasher("sha256").update(session).digest("hex"));
    await next();
  };
}
