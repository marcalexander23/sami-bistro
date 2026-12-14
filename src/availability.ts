import { BookingStore, SEAT_CAPACITY, fitsCapacity } from "./bookings";
import { DEFAULT_CONFIG, validateBooking } from "./booking-rules";

// The agent books groups of 1 to 6 (rule R1). The booking page allows 12.
export const AGENT_MAX_PARTY = 6;

export type AvailabilityResult =
  | { ok: true; available: boolean; alternatives: string[] }
  | { ok: false; errors: string[] };

// Is there room for this party at this date and time? If not, up to three other
// times on the same day that do have room, nearest first. Reads only: it saves
// nothing and returns no customer details.
export async function checkAvailability(
  store: BookingStore,
  input: { date: unknown; time: unknown; partySize: unknown },
  now: Date,
): Promise<AvailabilityResult> {
  const probe = (time: string) =>
    validateBooking(
      // The rules want a name and phone; they play no part in availability.
      { date: input.date as string, time, partySize: input.partySize as number, name: "x", phone: "00000000" },
      now,
      { maxParty: AGENT_MAX_PARTY },
    );

  const first = probe(input.time as string);
  if (!first.ok) return first;
  const seats = await store.seatsTaken(first.startsAt, first.endsAt);
  if (fitsCapacity(seats, input.partySize as number, SEAT_CAPACITY)) {
    return { ok: true, available: true, alternatives: [] };
  }

  // Try the other slots that day, closest to the asked time first.
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const asked = toMin(input.time as string);
  const candidates: string[] = [];
  for (let m = toMin(DEFAULT_CONFIG.firstSlot); m <= toMin(DEFAULT_CONFIG.lastSlot); m += DEFAULT_CONFIG.slotMinutes) {
    if (m !== asked) candidates.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  }
  candidates.sort((a, b) => Math.abs(toMin(a) - asked) - Math.abs(toMin(b) - asked) || toMin(a) - toMin(b));

  const alternatives: string[] = [];
  for (const time of candidates) {
    if (alternatives.length === 3) break;
    const p = probe(time);
    if (!p.ok) continue; // e.g. already in the past, or inside the notice period
    const taken = await store.seatsTaken(p.startsAt, p.endsAt);
    if (fitsCapacity(taken, input.partySize as number, SEAT_CAPACITY)) alternatives.push(time);
  }
  return { ok: true, available: false, alternatives };
}
