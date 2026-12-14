import { IncomingMessage, ServerResponse } from "node:http";
import { BookingStore, createBooking } from "./bookings";
import { getBookingStore } from "./db";
import { AuthSettings, KeyLookup, Role, authSettingsFromEnv, bearerToken, createKeyLookup, verifyToken } from "./auth";
import { checkAvailability } from "./availability";
import { BOOKING_PAGE_HEADERS, BOOKING_PAGE_HTML } from "./booking-page";

// The request handler lives here, separate from the code that opens the port,
// so tests can call it without starting a real server.
// A small fixed menu. It lives in the code, so it needs no new setting.
const MENU = [
  { name: "Soupe a l'oignon", price: 9.5 },
  { name: "Croque monsieur", price: 12 },
  { name: "Tarte tatin", price: 8 },
];

export interface Deps {
  getStore: () => BookingStore | null;
  now: () => Date;
  // Sign-in checks. If settings are missing, every protected route refuses (503).
  auth?: { settings: AuthSettings | null; lookupKey: KeyLookup };
}

// Routes anyone may call, with no sign-in. Everything else must name its roles
// in PROTECTED_ROUTES, and anything in neither list is a 404.
export const PUBLIC_ROUTES = [
  "GET /hello", "GET /book", "GET /menu", "GET /specials", "GET /health", "POST /bookings",
];
export const PROTECTED_ROUTES: Record<string, Role[]> = {
  "GET /api/availability": ["BookingAgent"],
};

// Returns true if the caller may continue. Otherwise it has already answered:
// 503 if sign-in is not configured, 401 if not signed in, 403 if the role is wrong.
async function requireRole(req: IncomingMessage, res: ServerResponse, deps: Deps, allowed: Role[]): Promise<boolean> {
  if (!deps.auth?.settings) {
    sendJson(res, 503, { error: "Sign-in is not available right now" });
    return false;
  }
  const token = bearerToken(req);
  const caller = token
    ? await verifyToken(token, deps.auth.settings, deps.auth.lookupKey, Math.floor(deps.now().getTime() / 1000))
    : null;
  if (!caller) {
    res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
    res.end(JSON.stringify({ error: "Sign in required" }));
    return false;
  }
  if (!caller.roles.some((r) => allowed.includes(r))) {
    sendJson(res, 403, { error: "Not allowed" });
    return false;
  }
  return true;
}

async function getAvailability(req: IncomingMessage, res: ServerResponse, deps: Deps): Promise<void> {
  const store = deps.getStore();
  if (!store) {
    sendJson(res, 503, { error: "Bookings are not available right now" });
    return;
  }
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const size = q.get("party_size");
  const result = await checkAvailability(
    store,
    { date: q.get("date") ?? "", time: q.get("time") ?? "", partySize: size !== null && /^\d+$/.test(size) ? Number(size) : NaN },
    deps.now(),
  );
  if (!result.ok) {
    sendJson(res, 400, { errors: result.errors });
    return;
  }
  sendJson(res, 200, { available: result.available, alternatives: result.alternatives });
}

const MAX_BODY_BYTES = 10_000;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

// Reads the request body, refusing anything over MAX_BODY_BYTES.
function readBody(req: IncomingMessage): Promise<string | "too-large"> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(tooLarge ? "too-large" : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function postBooking(req: IncomingMessage, res: ServerResponse, deps: Deps): Promise<void> {
  const store = deps.getStore();
  if (!store) {
    sendJson(res, 503, { error: "Bookings are not available right now" });
    return;
  }
  const raw = await readBody(req);
  if (raw === "too-large") {
    sendJson(res, 413, { error: "Request body is too large" });
    return;
  }
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { errors: ["Body must be valid JSON"] });
    return;
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    sendJson(res, 400, { errors: ["Body must be a JSON object"] });
    return;
  }
  try {
    const result = await createBooking(store, input as never, deps.now());
    if (!result.ok) {
      // 409 = "the request was fine, but the slot is taken"; 400 = the request broke a rule.
      sendJson(res, result.full ? 409 : 400, { errors: result.errors });
      return;
    }
    sendJson(res, 201, {
      reference: result.reference,
      status: "pending",
      startsAt: result.startsAt.toISOString(),
      endsAt: result.endsAt.toISOString(),
    });
  } catch (err) {
    // Log the cause for us; tell the customer nothing about the inside.
    console.error("Booking failed:", err instanceof Error ? err.message : "unknown error");
    sendJson(res, 500, { error: "Something went wrong. Please try again." });
  }
}

export function createHandler(deps: Deps) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method === "POST" && (req.url ?? "/").split("?")[0] === "/bookings") {
      postBooking(req, res, deps).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong. Please try again." });
      });
      return;
    }
    const key = `${req.method} ${(req.url ?? "/").split("?")[0]}`;
    const allowed = PROTECTED_ROUTES[key];
    if (allowed) {
      requireRole(req, res, deps, allowed)
        .then(async (ok) => {
          if (ok) await getAvailability(req, res, deps);
        })
        .catch((err) => {
          console.error("Request failed:", err instanceof Error ? err.message : "unknown error");
          if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong. Please try again." });
        });
      return;
    }
    handle(req, res);
  };
}

const authSettings = authSettingsFromEnv(process.env);
export const handler = createHandler({
  getStore: getBookingStore,
  now: () => new Date(),
  auth: { settings: authSettings, lookupKey: authSettings ? createKeyLookup(authSettings.tenantId) : async () => null },
});

function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = (req.url ?? "/").split("?")[0];

  if (req.method === "GET" && path === "/hello") {
    // The greeting is a setting, not hard-coded. If nobody set it, say so
    // loudly instead of guessing.
    const greeting = process.env.SAMI_GREETING;
    if (!greeting) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "SAMI_GREETING is not set" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: greeting }));
    return;
  }

  // The customer-facing booking page (a form that calls POST /bookings).
  if (req.method === "GET" && path === "/book") {
    res.writeHead(200, BOOKING_PAGE_HEADERS);
    res.end(BOOKING_PAGE_HTML);
    return;
  }

  if (req.method === "GET" && path === "/menu") {
    // Optional filter: /menu?maxPrice=10 lists dishes up to that price.
    const maxPrice = new URL(req.url ?? "/", "http://localhost").searchParams.get("maxPrice");
    const items = maxPrice === null ? MENU : MENU.filter((d) => d.price <= Number(maxPrice));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ items }));
    return;
  }

  // Today's special comes from a setting, so the kitchen can change it without
  // a new release. If nobody set it, show a friendly default.
  if (req.method === "GET" && path === "/specials") {
    const special =
      process.env.SPECIAL_OF_THE_DAY ?? "Ask your server about today's special";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ special }));
    return;
  }

  // "Are you alive, and which build are you?" APP_ENV and APP_VERSION are
  // set on the container; "unknown" means nobody set them.
  if (req.method === "GET" && path === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        status: "ok",
        environment: process.env.APP_ENV ?? "unknown",
        version: process.env.APP_VERSION ?? "unknown",
      }),
    );
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
}
