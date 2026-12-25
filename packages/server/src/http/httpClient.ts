import { Agent, fetch, FormData, type Dispatcher, type RequestInit, type Response } from "undici";
import type { RateLimiter } from "./rateLimiter.js";

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly url: string,
    readonly body: string,
    /** The server answered an API request with a web page: the request did not reach the API. */
    readonly notApi = false,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface HttpClientOptions {
  /** Base URL, a trailing slash is added when missing. */
  baseUrl: string;
  /** Header values sent with every request to the host of `baseUrl`, e.g. authorization. Never logged. */
  headers?: Record<string, string>;
  /** Other hosts of the same service that get the headers and cookies too. */
  trusts?: (url: URL) => boolean;
  insecureTls?: boolean;
  /** Retries for 429 and 5xx responses and network errors. */
  retries?: number;
  timeoutMs?: number;
  /** Every attempt, including retries, waits for a slot here. */
  rateLimiter?: RateLimiter;
  /** Called before a retry, so long waits are visible in the run log. */
  onRetry?: (info: RetryInfo) => void;
  /** Test seam. */
  sleep?: (ms: number) => Promise<void>;
  /** Keeps cookies the server sets and sends them back, for APIs with a login session. */
  cookies?: boolean;
}

export interface RetryInfo {
  /** URL without credentials. */
  url: string;
  attempt: number;
  of: number;
  reason: string;
  delayMs: number;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

const RETRY_STATUSES = new Set([429, 502, 503, 504]);
/** Reading is safe to repeat after an internal error; writing could be applied twice. */
const RETRY_READ_STATUSES = new Set([500]);
const MAX_RETRY_DELAY_MS = 120_000;
const MAX_REDIRECTS = 20;
/** Headers of a single request that say nothing secret and may go to another host. */
const PLAIN_HEADERS = new Set(["accept", "content-type"]);

export function withTrailingSlash(url: string): string {
  const trimmed = url.trim();
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/**
 * Small fetch wrapper shared by the TestRail and TestOps clients:
 * base URL handling, optional insecure TLS, retries with Retry-After, readable errors.
 */
export class HttpClient {
  readonly baseUrl: string;
  readonly rateLimiter: RateLimiter | undefined;
  private readonly onRetry: ((info: RetryInfo) => void) | undefined;
  private readonly headers: Record<string, string>;
  private readonly dispatcher: Dispatcher | undefined;
  private readonly retries: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly cookies: Map<string, string> | null;
  private readonly trusts: (url: URL) => boolean;

  constructor(options: HttpClientOptions) {
    this.baseUrl = withTrailingSlash(options.baseUrl);
    this.headers = { ...(options.headers ?? {}) };
    this.dispatcher = options.insecureTls ? new Agent({ connect: { rejectUnauthorized: false } }) : undefined;
    this.retries = options.retries ?? 5;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.rateLimiter = options.rateLimiter;
    this.onRetry = options.onRetry;
    this.cookies = options.cookies ? new Map() : null;
    this.trusts = options.trusts ?? (() => false);
  }

  /** Forgets the cookies of a session, e.g. after logging out. */
  clearCookies(): void {
    this.cookies?.clear();
  }

  /** Names of the cookies the server has set. */
  cookieNames(): string[] {
    return [...(this.cookies?.keys() ?? [])];
  }

  cookie(name: string): string | undefined {
    return this.cookies?.get(name);
  }

  private keepCookies(response: Response): void {
    if (!this.cookies) {
      return;
    }
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const at = pair!.indexOf("=");
      if (at <= 0) {
        continue;
      }
      const name = pair!.slice(0, at).trim();
      const value = pair!.slice(at + 1).trim();
      const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute) || (/^\s*expires\s*=/i.test(attribute) && Date.parse(attribute.split("=").slice(1).join("=")) < Date.now()));
      if (expired || value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  /**
   * `path` is appended to the base URL as is, so TestRail style `index.php?/api/v2/...` paths work.
   * An absolute URL (a download link the server handed out) is used unchanged; on another host it
   * gets no credentials.
   */
  url(path: string, query?: Query): string {
    let url = /^https?:\/\//i.test(path) ? path : this.baseUrl + path.replace(/^\//, "");
    if (query) {
      const params = Object.entries(query)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join("&");
      if (params) {
        url += (url.includes("?") ? "&" : "?") + params;
      }
    }
    return url;
  }

  async json<T>(method: string, path: string, options: { query?: Query; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const init: RequestInit = { method, headers: { Accept: "application/json", ...(options.headers ?? {}) } };
    if (options.body !== undefined) {
      init.headers = { ...init.headers, "Content-Type": "application/json" } as Record<string, string>;
      init.body = JSON.stringify(options.body);
    }
    const response = await this.send(this.url(path, options.query), init, true);
    const text = await response.text();
    if (!text) {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      if (looksLikeHtml(text)) {
        throw notApiError(method, response.url || this.url(path, options.query), response.status);
      }
      throw new HttpError(`Expected JSON from ${describe(response.url)} but got something else`, response.status, response.url, text.slice(0, 500));
    }
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.json<T>("GET", path, { query });
  }

  async bytes(path: string, extraHeaders: Record<string, string> = {}): Promise<{ data: Buffer; contentType: string | null; fileName: string | null }> {
    const response = await this.send(this.url(path), { method: "GET", headers: extraHeaders });
    const data = Buffer.from(await response.arrayBuffer());
    return { data, contentType: response.headers.get("content-type"), fileName: dispositionFileName(response.headers.get("content-disposition")) };
  }

  /** Replaces a header sent with every request, e.g. a renewed bearer token. */
  setHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  removeHeader(name: string): void {
    delete this.headers[name];
  }

  async upload<T>(path: string, query: Query, files: { field: string; name: string; data: Buffer; contentType: string }[], method: "POST" | "PUT" = "POST"): Promise<T> {
    // FormData cannot be replayed after a failed attempt, so build a fresh one for each try.
    const response = await this.send(this.url(path, query), () => {
      const form = new FormData();
      for (const file of files) {
        form.append(file.field, new Blob([new Uint8Array(file.data)], { type: file.contentType }), file.name);
      }
      return { method, body: form, headers: { Accept: "application/json" } };
    }, true);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private isOwn(url: URL): boolean {
    return (URL.canParse(this.baseUrl) && url.origin === new URL(this.baseUrl).origin) || this.trusts(url);
  }

  /**
   * One request with its redirects. They are followed here and not by fetch, which drops only the
   * standard credential headers on the way to another host and would hand over API key headers.
   */
  private async follow(start: string, base: RequestInit): Promise<Response> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let url = start;
    let { method = "GET", body } = base;
    for (let redirects = 0; ; redirects += 1) {
      const own = isOwnUrl(url, (parsed) => this.isOwn(parsed));
      const given = Object.entries((base.headers as Record<string, string> | undefined) ?? {}).filter(
        ([name]) => (own || PLAIN_HEADERS.has(name.toLowerCase())) && (body !== undefined || name.toLowerCase() !== "content-type"),
      );
      const cookie = own && this.cookies && this.cookies.size > 0 ? { Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") } : {};
      const response = await fetch(url, {
        method,
        body,
        headers: { ...(own ? this.headers : {}), ...cookie, ...Object.fromEntries(given) },
        dispatcher: this.dispatcher,
        signal,
        redirect: "manual",
      });
      if (own) {
        this.keepCookies(response);
      }
      const location = REDIRECTS.has(response.status) ? response.headers.get("location") : null;
      if (!location) {
        return response;
      }
      await response.body?.cancel();
      if (redirects >= MAX_REDIRECTS) {
        throw new HttpError(`${method} ${describe(start)} failed: too many redirects`, response.status, start, "");
      }
      const next = URL.canParse(location, url) ? new URL(location, url) : null;
      if (!next || !/^https?:$/.test(next.protocol)) {
        throw new HttpError(`${method} ${describe(start)} failed: the redirect does not lead to a web address`, response.status, start, "");
      }
      // Like a browser: 303 always reads the new address, 301 and 302 do after a POST.
      if ((response.status === 303 && method !== "HEAD") || (response.status <= 302 && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      url = next.href;
    }
  }

  /** `expectJson`: an HTML answer means the request never reached the API, so it is repeated like a 503. */
  private async send(url: string, init: RequestInit | (() => RequestInit), expectJson = false): Promise<Response> {
    let attempt = 0;
    for (;;) {
      const base = typeof init === "function" ? init() : init;
      let response: Response;
      try {
        const received = await this.rateLimiter?.acquire();
        try {
          response = await this.follow(url, base);
        } finally {
          received?.();
        }
      } catch (error) {
        if (error instanceof HttpError) {
          throw error;
        }
        if (attempt < this.retries) {
          const delay = backoff(attempt);
          this.onRetry?.({ url: describe(url), attempt: attempt + 1, of: this.retries, reason: networkReason(error), delayMs: delay });
          await this.sleep(delay);
          attempt += 1;
          continue;
        }
        throw new HttpError(`Cannot reach ${describe(url)}: ${networkReason(error)}`, 0, url, "");
      }
      const method = (base.method ?? "GET").toUpperCase();
      if (response.ok && expectJson && (response.headers.get("content-type") ?? "").includes("text/html")) {
        await response.body?.cancel();
        if (attempt < this.retries) {
          const delay = backoff(attempt);
          this.onRetry?.({ url: describe(url), attempt: attempt + 1, of: this.retries, reason: "answered with a web page instead of API data", delayMs: delay });
          await this.sleep(delay);
          attempt += 1;
          continue;
        }
        throw notApiError(method, url, response.status);
      }
      if (response.ok) {
        return response;
      }
      const retryable = RETRY_STATUSES.has(response.status) || (method === "GET" && RETRY_READ_STATUSES.has(response.status));
      if (retryable && attempt < this.retries) {
        await response.body?.cancel();
        const delay = retryAfter(response) ?? backoff(attempt);
        if (response.status === 429) {
          // The server counts requests for everyone using this limiter: hold them all.
          this.rateLimiter?.pauseFor(delay);
        }
        this.onRetry?.({
          url: describe(url),
          attempt: attempt + 1,
          of: this.retries,
          reason: response.status === 429 ? "rate limited (429)" : `server answered ${response.status}`,
          delayMs: delay,
        });
        await this.sleep(delay);
        attempt += 1;
        continue;
      }
      const body = await response.text().catch(() => "");
      throw new HttpError(`${base.method ?? "GET"} ${describe(url)} failed with ${response.status}${errorDetail(body)}`, response.status, url, body.slice(0, 2000));
    }
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const isOwnUrl = (url: string, isOwn: (url: URL) => boolean) => URL.canParse(url) && isOwn(new URL(url));

/** File name from `Content-Disposition`, also the RFC 5987 `filename*=UTF-8''...` form. */
function dispositionFileName(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[1]!.trim().replace(/^"|"$/g, ""));
    } catch {
      // Fall through to the plain form.
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header);
  return plain ? plain[1]!.trim() : null;
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(<!doctype html|<html|<head|<script|<meta)/i.test(text) || text.includes("window.__");
}

function notApiError(method: string, url: string, status: number): HttpError {
  return new HttpError(`${method} ${describe(url)} was answered with a web page (${status}) instead of API data`, status, url, "", true);
}

function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 30_000);
}

function retryAfter(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!header) {
    return null;
  }
  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_DELAY_MS);
}

/** URL without query string credentials, for messages. */
function describe(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}${parsed.search.startsWith("?/") ? parsed.search.split("&")[0] : ""}`;
  } catch {
    return url;
  }
}

function errorDetail(body: string): string {
  if (!body) {
    return "";
  }
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const message = parsed.error ?? parsed.message ?? parsed.errorMessage;
    return typeof message === "string" && message ? `: ${message}` : "";
  } catch {
    return "";
  }
}

function networkReason(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || cause?.code === "SELF_SIGNED_CERT_IN_CHAIN" || cause?.code === "DEPTH_ZERO_SELF_SIGNED_CERT") {
      return "the TLS certificate is not trusted (enable 'Skip TLS verification' if this is expected)";
    }
    if (error.name === "TimeoutError") {
      return "the request timed out";
    }
    return cause?.message ?? cause?.code ?? error.message;
  }
  return String(error);
}
