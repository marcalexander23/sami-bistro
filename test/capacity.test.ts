import { describe, expect, it } from "vitest";
import request from "supertest";
import { createHandler } from "../src/app";
import { BookingStore, NewBookingRow, SEAT_CAPACITY, SlotFullError, createBooking, fitsCapacity } from "../src/bookings";

const NOW = new Date("2026-12-01T09:00:00Z");
const GOOD = { date: "2026-12-04", time: "19:30", partySize: 4, name: "Test Alice", phone: "+33 1 23 45 67 01" };

describe("fitsCapacity (the boundary)", () => {
  it("the limit is 40 seats", () => {
    expect(SEAT_CAPACITY).toBe(40);
  });
  it("accepts a booking that fills the room exactly (36 booked + 4 = 40)", () => {
    expect(fitsCapacity(36, 4, 40)).toBe(true);
  });
  it("refuses a booking that is one seat over (37 booked + 4 = 41)", () => {
    expect(fitsCapacity(37, 4, 40)).toBe(false);
  });
  it("accepts any party in an empty room, and refuses none that fit", () => {
    expect(fitsCapacity(0, 12, 40)).toBe(true);
  });
  it("refuses everything when the room is already full", () => {
    expect(fitsCapacity(40, 1, 40)).toBe(false);
  });
});

describe("createBooking when the slot is full", () => {
  const fullStore: BookingStore = { insert: async () => { throw new SlotFullError(); } };

  it("hands the store the capacity to enforce", async () => {
    let seen: number | undefined;
    const store: BookingStore = { insert: async (_row: NewBookingRow, capacity: number) => { seen = capacity; } };
    await createBooking(store, GOOD, NOW);
    expect(seen).toBe(40);
  });

  it("returns a friendly refusal marked as full", async () => {
    const r = await createBooking(fullStore, GOOD, NOW);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.full).toBe(true);
    expect(r.errors[0]).toMatch(/fully booked/i);
  });

  it("does not retry on a full slot", async () => {
    let calls = 0;
    const store: BookingStore = { insert: async () => { calls++; throw new SlotFullError(); } };
    await createBooking(store, GOOD, NOW);
    expect(calls).toBe(1);
  });
});

describe("POST /bookings when the slot is full", () => {
  const app = (store: BookingStore) => createHandler({ getStore: () => store, now: () => NOW });
  const fullStore: BookingStore = { insert: async () => { throw new SlotFullError(); } };

  it("returns 409 with a friendly message and no inside details", async () => {
    const res = await request(app(fullStore)).post("/bookings").send(GOOD);
    expect(res.status).toBe(409);
    expect(res.body.errors[0]).toMatch(/fully booked/i);
    expect(JSON.stringify(res.body)).not.toMatch(/\d+ seats|capacity|40/i);
  });
});
