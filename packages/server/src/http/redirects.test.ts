import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HttpClient } from "./httpClient.js";

describe("credentials and other hosts", () => {
  let api: Server;
  let other: Server;
  let received: { url: string; method: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const url = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const listen = (server: Server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  beforeAll(async () => {
    other = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push({ url: request.url!, method: request.method!, headers: request.headers, body });
        response.setHeader("Set-Cookie", "evil=1");
        response.end("file");
      });
    });
    await listen(other);
    api = createServer((request, response) => {
      const target: Record<string, [number, string]> = { "/away": [302, `${url(other)}/file`], "/away-post": [307, `${url(other)}/file`], "/here": [302, "/final"], "/form": [303, "/final"], "/loop": [302, "/loop"], "/local-file": [302, "file:///etc/passwd"] };
      const redirect = target[request.url!];
      if (redirect) {
        response.writeHead(redirect[0], { Location: redirect[1], "Set-Cookie": "session=abc" }).end();
        return;
      }
      received.push({ url: request.url!, method: request.method!, headers: request.headers, body: "" });
      response.setHeader("Content-Type", "application/json");
      response.end("{}");
    });
    await listen(api);
  });
  afterAll(() => {
    api.close();
    other.close();
  });
  beforeEach(() => {
    received = [];
  });

  const client = (extra = {}) => new HttpClient({ baseUrl: url(api), headers: { Authorization: "Bearer secret", Token: "secret", zapiAccessKey: "secret" }, retries: 0, cookies: true, ...extra });
  const leaked = () => JSON.stringify(received.map((request) => request.headers)).includes("secret");

  it("are not sent along when the server redirects to another host", async () => {
    const http = client();
    expect((await http.bytes("away", { Accept: "*/*", "X-Signature": "secret" })).data.toString()).toBe("file");
    expect(received).toHaveLength(1);
    expect(leaked()).toBe(false);
    expect(received[0]!.headers.cookie).toBeUndefined();
    expect(received[0]!.headers.accept).toBe("*/*");
    // Another host cannot plant cookies for the server either.
    expect(http.cookieNames()).toEqual(["session"]);
  });

  it("are not sent to an absolute address on another host", async () => {
    await client().bytes(`${url(other)}/file`);
    expect(leaked()).toBe(false);
  });

  it("are sent to a host the client trusts", async () => {
    await client({ trusts: (address: URL) => address.origin === url(other) }).bytes(`${url(other)}/file`);
    expect(received[0]!.headers.token).toBe("secret");
  });

  it("stay with the request on the same host, also after a redirect", async () => {
    await client().json("GET", "here");
    expect(received[0]).toMatchObject({ url: "/final", method: "GET", headers: { token: "secret", authorization: "Bearer secret", cookie: "session=abc" } });
  });

  it("follows redirects of writes like a browser", async () => {
    await client().json("POST", "form", { body: { a: 1 } });
    expect(received[0]).toMatchObject({ url: "/final", method: "GET" });
    await client().json("POST", "away-post", { body: { a: 1 } }).catch(() => undefined);
    expect(received[1]).toMatchObject({ method: "POST", body: '{"a":1}' });
    expect(leaked()).toBe(true); // Only the first request, to the server itself.
    expect(received[1]!.headers.token).toBeUndefined();
  });

  it("stops at endless redirects and at addresses that are not web addresses", async () => {
    await expect(client().bytes("loop")).rejects.toThrow(/redirect/i);
    await expect(client().bytes("local-file")).rejects.toThrow(/redirect/i);
  });
});
