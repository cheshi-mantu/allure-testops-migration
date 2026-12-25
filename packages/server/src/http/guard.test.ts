import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAllowedHost, parseHosts, registerGuard } from "./guard.js";

describe("addresses the tool answers at", () => {
  it.each(["localhost:8080", "127.0.0.1:8080", "[::1]:8080", "192.168.1.20", "app:8080", "tool.localhost", "mac.local:8080", "host.docker.internal:8080"])("allows %s", (host) => {
    expect(isAllowedHost(host, [])).toBe(true);
  });
  it.each(["evil.example.com", "evil.example.com:8080", "127.0.0.1.evil.example.com", "localhost.example.com", "", undefined, "a b"])("refuses %s", (host) => {
    expect(isAllowedHost(host, [])).toBe(false);
  });
  it("allows names from ALLOWED_HOSTS", () => {
    const allowed = parseHosts("Migration.example.com, other.example.com");
    expect(isAllowedHost("migration.example.com:443", allowed)).toBe(true);
    expect(isAllowedHost("MIGRATION.example.com.", allowed)).toBe(true);
    expect(isAllowedHost("x.migration.example.com", allowed)).toBe(false);
    expect(isAllowedHost("anything.example.com", parseHosts("*"))).toBe(true);
    expect(parseHosts(undefined)).toEqual([]);
  });
});

describe("requests from other web sites", () => {
  const app = Fastify();
  let calls = 0;
  beforeAll(async () => {
    registerGuard(app, []);
    app.get("/api/profiles", async () => ["secret"]);
    app.post("/api/profiles", async () => (calls += 1));
    await app.ready();
  });
  afterAll(() => app.close());

  it("get nothing through a domain that points at this computer", async () => {
    const answer = await app.inject({ url: "/api/profiles", headers: { host: "evil.example.com" } });
    expect(answer.statusCode).toBe(403);
    expect(answer.body).not.toContain("secret");
    expect(answer.json().message).toContain("ALLOWED_HOSTS");
  });

  it("cannot change anything", async () => {
    for (const site of ["cross-site", "same-site"]) {
      expect((await app.inject({ method: "POST", url: "/api/profiles", headers: { host: "localhost", "sec-fetch-site": site } })).statusCode).toBe(403);
    }
    expect(calls).toBe(0);
    expect((await app.inject({ method: "POST", url: "/api/profiles", headers: { host: "localhost", "sec-fetch-site": "same-origin" } })).statusCode).toBe(200);
    // Scripts and older browsers do not send the header.
    expect((await app.inject({ method: "POST", url: "/api/profiles", headers: { host: "localhost" } })).statusCode).toBe(200);
  });

  it("cannot show the tool in a frame", async () => {
    const { headers } = await app.inject({ url: "/api/profiles", headers: { host: "localhost" } });
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  });
});
