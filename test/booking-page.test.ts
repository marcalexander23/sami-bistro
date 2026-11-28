import { describe, expect, it } from "vitest";
import request from "supertest";
import { handler } from "../src/app";

describe("GET /book (the booking page)", () => {
  it("returns an HTML page with a form", async () => {
    const res = await request(handler).get("/book");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.text).toContain("<form");
  });

  it("has a field for each thing the booking route needs", async () => {
    const res = await request(handler).get("/book");
    for (const field of ["name", "phone", "partySize", "date", "time"]) {
      expect(res.text).toContain(`name="${field}"`);
    }
  });

  it("limits the party size box to 1 to 12", async () => {
    const res = await request(handler).get("/book");
    expect(res.text).toMatch(/name="partySize"[^>]*min="1"[^>]*max="12"/);
  });

  it("offers every 30-minute slot from 12:00 to 22:30 and no others", async () => {
    const res = await request(handler).get("/book");
    const times = [...res.text.matchAll(/<option value="(\d\d:\d\d)"/g)].map((m) => m[1]);
    expect(times).toHaveLength(22);
    expect(times[0]).toBe("12:00");
    expect(times[times.length - 1]).toBe("22:30");
  });

  it("sets headers that block inline-script injection and framing", async () => {
    const res = await request(handler).get("/book");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-frame-options"]).toBe("DENY");
  });

  it("never writes server replies into the page as HTML", async () => {
    const res = await request(handler).get("/book");
    expect(res.text).not.toContain("innerHTML");
  });

  it("only answers GET (a POST to /book is 404)", async () => {
    const res = await request(handler).post("/book").send({});
    expect(res.status).toBe(404);
  });
});
