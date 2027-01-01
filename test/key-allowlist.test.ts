import { afterAll, beforeAll, expect, it } from "bun:test";
import * as fc from "fast-check";

type Call = { method: string; pathname: string; key: string | null };

let upstream: ReturnType<typeof Bun.serve>;
let proxy: ReturnType<typeof Bun.spawn>;
let base: string;
const calls: Call[] = [];

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    fetch(request) {
      calls.push({
        method: request.method,
        pathname: new URL(request.url).pathname,
        key: request.headers.get("x-api-key"),
      });
      return Response.json({});
    },
  });
  const port = Bun.serve({ port: 0, fetch: () => new Response() });
  const number = port.port;
  port.stop(true);
  base = `http://localhost:${number}`;
  proxy = Bun.spawn(["bun", "src/index.ts"], {
    env: {
      ...process.env,
      PORT: String(number),
      RHINESTONE_API_KEY: "server-key",
      DEPOSIT_SERVICE_URL: `http://localhost:${upstream.port}`,
      TRUSTED_COUNTRY_HEADER: "",
      TRUSTED_PROXY_HOPS: "",
      TRUSTED_PROXY_CIDRS: "",
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return;
    } catch {}
    await Bun.sleep(20);
  }
  throw new Error("Proxy failed to start");
});

afterAll(() => {
  proxy?.kill();
  upstream?.stop(true);
});

const KEYED_ROUTES = [
  "POST /setup-account",
  "POST /register",
  "POST /register-managed",
  "GET /check/:p",
  "GET /portfolio/:p",
  "GET /portfolio/solana/:p",
  "GET /deposits",
  "POST /deposits/recover",
  "GET /liquidity",
  "GET /prices",
  "GET /assets",
  "QUERY /assets",
  "POST /quotes/preview",
  "POST /deposits/permit/prepare",
  "POST /deposits/permit",
  "POST /polymarket/withdraw",
  "GET /onramp/providers",
  "POST /onramp/orders",
  "GET /onramp/orders/:p",
  "GET /setup",
  "POST /analytics/ingest-token",
  "GET /positions/:p",
  "POST /positions/:p/unwind",
  "GET /chains",
  "GET /qr/tokens",
  "GET /tokens",
];
const allowed = KEYED_ROUTES.map(
  (route) => new RegExp(`^${route.replaceAll(":p", "[^/]+")}$`),
);

const PRIVILEGED = [
  "/safe/withdraw",
  "/setup",
  "/deposits/1/refund",
  "/deposits/1/retry",
  "/webhooks/test",
  "/webhooks/events/1/resend",
  "/onramp/orders",
];
const segment = fc.constantFrom(
  ...new Set(
    [...KEYED_ROUTES.map((route) => route.split(" ")[1]!), ...PRIVILEGED]
      .join("/")
      .split("/")
      .filter((part) => part && part !== ":p"),
  ),
  "1",
  "0x1111111111111111111111111111111111111111",
);
const path = fc.oneof(
  fc.constantFrom(...PRIVILEGED),
  fc
    .array(segment, { minLength: 1, maxLength: 4 })
    .map((parts) => `/${parts.join("/")}`),
);
const method = fc.constantFrom(
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "QUERY",
);

it("invariant: the server key never reaches an unlisted method and path", async () => {
  await fc.assert(
    fc.asyncProperty(method, path, async (method, path) => {
      fc.pre(!allowed.some((route) => route.test(`${method} ${path}`)));
      calls.length = 0;
      await fetch(`${base}${path}`, {
        method,
        body: method === "GET" ? undefined : "{}",
      });
      expect(calls.filter((call) => call.key !== null)).toEqual([]);
    }),
    { seed: 1, numRuns: 1000, examples: [["POST", "/safe/withdraw"]] },
  );
}, 30_000);
