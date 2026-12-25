import { isIP } from "node:net";
import type { FastifyInstance } from "fastify";

/** The UI only loads what the server itself serves; Mantine sets styles inline. */
const HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Names from `ALLOWED_HOSTS`, separated by commas or spaces. */
export function parseHosts(value: string | undefined): string[] {
  return (value ?? "").split(/[\s,]+/).filter(Boolean).map((host) => host.toLowerCase());
}

/**
 * Whether a request came to an address this tool is meant to have. A web page can point a domain of
 * its own at 127.0.0.1 and then read the answers of a server there (DNS rebinding); the Host header
 * still names that domain. IP addresses and names no public domain can have are safe.
 */
export function isAllowedHost(header: string | undefined, allowed: string[]): boolean {
  if (allowed.includes("*")) {
    return true;
  }
  let host: string;
  try {
    host = new URL(`http://${header ?? ""}`).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  } catch {
    return false;
  }
  return host !== "" && (isIP(host) !== 0 || !host.includes(".") || /\.(localhost|local|internal)$/.test(host) || allowed.includes(host));
}

/** The tool has no login and keeps API tokens, so other web sites must not reach it through the browser of the user. */
export function registerGuard(app: FastifyInstance, allowedHosts: string[]): void {
  app.addHook("onRequest", async (request, reply) => {
    reply.headers(HEADERS);
    if (!isAllowedHost(request.headers.host, allowedHosts)) {
      return reply.status(403).send({ message: "This address is not allowed. If you open the tool under a domain name, add the name to the ALLOWED_HOSTS environment variable of the tool, for example ALLOWED_HOSTS=migration.example.com, and restart it." });
    }
    const site = request.headers["sec-fetch-site"];
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && (site === "cross-site" || site === "same-site")) {
      return reply.status(403).send({ message: "Requests from other web sites are not allowed." });
    }
  });
}
