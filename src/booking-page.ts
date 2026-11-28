import { createHash } from "node:crypto";

// A plain booking page: one form, no libraries. It only helps the customer;
// the real rules are enforced by POST /bookings and the table.

const slots: string[] = [];
for (let m = 12 * 60; m <= 22 * 60 + 30; m += 30) {
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  slots.push(`${hh}:${mm}`);
}

const STYLE = `
body{font-family:system-ui,sans-serif;max-width:28rem;margin:2rem auto;padding:0 1rem;color:#222}
label{display:block;margin-top:1rem;font-weight:600}
input,select,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box;margin-top:.25rem}
button{margin-top:1.5rem;cursor:pointer}
#result{margin-top:1.5rem;padding:1rem;border-radius:.5rem;display:none}
#result.ok{display:block;background:#e6f4ea}
#result.bad{display:block;background:#fce8e6}
`;

// The script sends the form to POST /bookings and shows the reply.
// It writes replies with textContent, never as HTML, so a reply can't inject markup.
const SCRIPT = `
const form = document.getElementById("f");
const result = document.getElementById("result");
const button = document.getElementById("go");
function show(kind, lines) {
  result.className = kind;
  result.replaceChildren(...lines.map((t) => { const p = document.createElement("p"); p.textContent = t; return p; }));
}
const dateBox = document.getElementById("date");
const today = new Date();
dateBox.min = today.toISOString().slice(0, 10);
const last = new Date(today.getTime() + 92 * 86400000);
dateBox.max = last.toISOString().slice(0, 10);
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  button.disabled = true;
  const data = new FormData(form);
  const body = {
    name: data.get("name"),
    phone: data.get("phone"),
    partySize: Number(data.get("partySize")),
    date: data.get("date"),
    time: data.get("time"),
  };
  try {
    const res = await fetch("/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json();
    if (res.status === 201) {
      show("ok", ["Booking received. Your reference is " + json.reference + ".", "Status: " + json.status + "."]);
    } else if (Array.isArray(json.errors)) {
      show("bad", json.errors.map(String));
    } else {
      show("bad", [String(json.error || "Something went wrong. Please try again.")]);
    }
  } catch {
    show("bad", ["Could not reach the restaurant. Please try again."]);
  }
  button.disabled = false;
});
`;

const BODY = `<h1>Book a table at Sami Bistro</h1>
<p>Open Tuesday to Saturday, 12:00 to 22:30 (Paris time).</p>
<form id="f">
<label>Name<input name="name" required maxlength="100" autocomplete="name"></label>
<label>Phone<input name="phone" type="tel" required minlength="8" maxlength="20" pattern="[0-9+ ()\\-]{8,20}" autocomplete="tel"></label>
<label>Party size<input name="partySize" type="number" required min="1" max="12" step="1" value="2"></label>
<label>Date<input id="date" name="date" type="date" required></label>
<label>Time<select name="time" required>
${slots.map((s) => `<option value="${s}">${s}</option>`).join("\n")}
</select></label>
<button id="go" type="submit">Book</button>
</form>
<div id="result" role="status" aria-live="polite"></div>`;

const hash = (s: string): string => "'sha256-" + createHash("sha256").update(s).digest("base64") + "'";

export const BOOKING_PAGE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Book a table - Sami Bistro</title>
<style>${STYLE}</style></head>
<body>
${BODY}
<script>${SCRIPT}</script>
</body></html>`;

// Only this exact script and style may run. default-src 'none' blocks everything else.
export const BOOKING_PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": `default-src 'none'; script-src ${hash(SCRIPT)}; style-src ${hash(STYLE)}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
