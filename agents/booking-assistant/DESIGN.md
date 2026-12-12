# Booking assistant: design

Status: DRAFT for review. No code exists yet. Fake data only. Nothing sends real email or messages.

## 1. The agent's job

Read a customer's message, then do one of these:

1. Answer a simple policy question (cancellations, deposits, opening hours, dogs, dress code, children).
2. Check availability.
3. Book a routine request.
4. Reply to the customer.
5. Hand anything unusual to the manager.

The model only reads and replies, and it knows nothing we don't put in front of it: not the opening hours, not today's date, not who the customer is. On every turn our code assembles what it reads, sends it to the model's API, reads the reply, and decides whether to run a tool. The model never calls an API itself.

## 2. Business rules in plain words

| # | Rule | Status |
|---|------|--------|
| R1 | A group of 1 to 6 people in total can be booked by the agent. Children count. | Settled |
| R2 | Over 6 people goes to the manager. (The booking page allows up to 12; the agent is stricter on purpose.) | Settled |
| R3 | Special requests go to the manager. Examples: cake, allergies or dietary needs, private room, celebrations, accessibility needs, corkage. "Similar" is judged by the model from meaning, with the fail-safe rule: **when unsure, use `ask_manager`**. A code backstop flags the most important words (cake, allergy, allergic, coeliac, private room) whatever the model decided. | Settled |
| R4 | If a date or time is unclear, or in the past, the agent first asks the customer once to clarify. If the reply is still unclear or past, it hands the case to the manager. | Settled |
| R5 | Anything odd goes to the manager. | Settled ("odd" is defined in section 7) |
| R6 | Never promise discounts or free items. A discount request goes to the manager. | Settled |
| R7 | Only book in the name of the person who wrote the message. | Settled |
| R8 | The agent follows the same opening rules as the booking page: Tuesday to Saturday, 12:00 to 22:30 in 30-minute steps, at least 30 minutes' notice, up to 92 days ahead. | Settled (reused from `booking-rules.ts`) |
| R9 | A booking the agent makes gets status `confirmed`. Only routine cases reach this point (6 or fewer, inside opening hours, seats available, customer agreed), and code enforces each one. The audit log records who and why, and a manager can cancel it. The booking page keeps using `pending`. | Settled |
| R10 | The customer is identified by **Entra sign-in**. The API verifies the customer's token (issuer, audience, expiry, `Customer` role), and the customer id comes from the token's object id. It is never taken from the message text, and a name or phone typed in the message is never trusted. The test customers are fake Entra users in our own tenant. | Settled |
| R11 | If the requested time is full, offer up to 3 nearby times. Never book without the customer agreeing. | Settled |
| R12 | Reply in the language the customer wrote in (English or French). Any other language goes to the manager. | Settled |
| R13 | A customer who already has a booking at the same time: do not create a second. Tell them and hand to the manager. | Settled |

The one remaining open item is listed at the end.

## 3. Tools (these five only)

No cancel. No access to other customers' bookings. No tool that sends anything real.

| Tool | Read or change | Calls | Notes |
|------|----------------|-------|-------|
| `check_availability` | Read | `GET /api/availability` (new route, BookingAgent role) | Returns free seats for a slot, never other customers' names |
| `create_booking` | **Change** | `POST /api/agent/bookings` (new route, BookingAgent role) | Code enforces max 6, opening rules, capacity and sender identity |
| `search_policies` | Read | Policy search (hybrid, pgvector + keyword) | Phase 5 |
| `reply_to_customer` | **Change** (stores a reply) | `POST /api/messages/{id}/reply` | Stores only. Sends nothing real |
| `ask_manager` | **Change** (adds a case) | `POST /api/manager-cases` | Adds to the "needs manager" list |

### Exact descriptions the model will see

These are the text the model uses to choose a tool. They live in the repo and change only by pull request.

**check_availability**
> Check whether the bistro has room for a party at a given date and time. Use this before offering or making any booking. Input: date (YYYY-MM-DD, Paris time), time (HH:MM, Paris time), party_size (1 to 6). Returns whether the slot is available and, if not, up to three nearby available times. It does not book anything.

**create_booking**
> Create a table booking for the customer who wrote the message. Use only after check_availability has said the slot is available and the customer has asked for that booking. Input: date, time, party_size (1 to 6). The booking is always made in the name of the person who wrote; you cannot choose a different name. Returns a booking reference, or a reason it was refused. Never use for groups over 6.

**search_policies**
> Search the bistro's written policies (cancellations, deposits, holiday opening hours, dogs, dress code, children). Use for any question about how the bistro operates. Input: a short question. Returns the most relevant policy passages with their source document. Base policy answers only on what it returns; if nothing relevant comes back, say you are not sure and use ask_manager.

**reply_to_customer**
> Write the final reply to the customer. Call this exactly once per message, when you have what you need. Keep it short, polite and in the customer's language. Never promise discounts, free items or anything the tools did not confirm. Input: text.

**ask_manager**
> Hand this message to the manager when you cannot or should not handle it: groups over 6, special requests (cake, allergies, private room), unclear or past dates, discount requests, unusual or suspicious messages, or a policy question no document answers. Input: reason (one sentence). The manager will follow up. After calling this, still call reply_to_customer to say someone will get back to them.

## 4. Context design table

Rule for choosing: small and needed on almost every request means **fixed context**; live or changing and only sometimes needed means a **tool**; written in documents too large to send every time means **retrieval**.

| Information | Route | Comes from | Why this route |
|-------------|-------|-----------|----------------|
| Today's date, time, time zone (Europe/Paris) | Fixed | Server clock, set by our code | Needed for "tonight" and "tomorrow" on almost every message. The model cannot know it |
| Restaurant name and open days/hours | Fixed | Config (`booking-rules.ts` values) | Small, rarely changes, helps reject closed days before any tool call |
| Group rules (max 6, over 6 goes to manager) | Fixed | Config | Tiny, applies to every booking |
| Customer's first name | Fixed | `customers` table, looked up by the Entra object id from the verified token (never from the message) | Lets the reply be personal. First name only: enough to greet |
| Customer's email | **Not included** | n/a | The agent does not need it: it sends nothing, and the booking API holds the contact |
| Customer's phone | **Not included** | n/a | Same: the API attaches it on `create_booking`, so the model never sees it |
| Customer's past bookings | **Not included** | n/a | Not needed for routine requests; privacy and cost |
| The customer's message | Fixed (as data, marked untrusted) | `messages` table by message id | It is the task. Never treated as instructions |
| Recent messages in this conversation (the last few, both customer and agent) | Fixed (as data, marked untrusted) | `messages` table, same conversation | A reply like "Yes please" means nothing without the question before it. Needed for R11. The number kept is set in Phase 6 |
| Live availability for a slot | Tool | `check_availability` | Changes every minute; only needed when a booking is asked about |
| Result of creating a booking | Tool | `create_booking` | Only exists after the action |
| Cancellation, deposit, holiday hours, dogs, dress code, children | Retrieval | Policy documents, chunked in Postgres | Too large and too rarely needed to send every time |
| Holiday dates for this year | Retrieval | Holiday policy document | Changes yearly; lives in a document |
| Other customers' bookings | **Never** | n/a | Privacy. No route returns them |
| System prompt (purpose, rules, tone, tools) | Fixed | `agents/booking-assistant/prompt.md` | Written by us, changed only by pull request |

**Confirmed by you:** first name only, with email and phone left out. A row for recent messages in the conversation was added at the same time.

## 5. Which lever enforces each rule

Levers: **prompt** (behaviour), **context** (facts it looks up), **code** (anything that must never happen). Rules that must never be broken always get code, with the prompt as a second layer.

| Rule | Prompt | Context | Code |
|------|--------|---------|------|
| R1/R2 max 6 | Told the limit | Group rules in fixed context | **`create_booking` refuses over 6** |
| R3 special requests | Told to use `ask_manager` | n/a | Keyword backstop **flags** cake/allergy/private room for the manager (Phase 7B). The booking is not blocked. Decided by you |
| R4 unclear/past date | Told to ask or hand over | Today's date in fixed context | **API rejects past dates and invalid slots** |
| R6 no discounts | Told never to promise | n/a | **Reply filter blocks discount wording** (added after we show the prompt alone failing) |
| R7 own name only | Told | Name from our lookup | **Booking name comes from the customer record, not from model input** |
| R8 hours and notice | Told | Hours in fixed context | **Same rule module as the booking page** |
| Capacity | n/a | `check_availability` result | **Locked capacity check in the booking API** |
| Reply only to the sender | n/a | n/a | **Reply tool takes the message id, not an address** |
| No cancel, no other customers' data | Not mentioned | n/a | **No such tool or route exists; role cannot call others** |
| Max steps, no duplicate processing | n/a | n/a | **Step cap and a message-id lock in the agent loop** |

## 5b. Policy documents (for retrieval, built in Phase 5)

Ten short fake documents, stored as Markdown in `agents/booking-assistant/policies/`:
cancellations, group deposits (with a policy code, `GRP-DEP-7`, for the keyword-search demo), holiday hours, dogs, dress code, children, lateness and table hold, allergies and dietary needs, accessibility, and celebrations, cakes and corkage.

**Parking is deliberately left out**, so there is a question no document answers. The agent must say it is not sure and use `ask_manager`. That is one of the eval cases.

## 6. Architecture

```
Customer signs in with Entra ──> POST /api/messages (booking API)
               │ verifies the token; customer id = its object id
               │ saves the message (messages table)
               │ puts a note on the queue: message id only
               v
         Service Bus queue  ──(dead letter queue for failures)
               │ triggers
               v
   Agent (own program: Container Apps job, scales to zero)
     1. claim message id (never process twice)
     2. fixed context assembled by our code
     3. tool loop, max N steps:
          model asks for a tool ──> our code checks it ──> runs it
             ├─ check_availability / create_booking ──> booking API (agent's own identity)
             ├─ search_policies ──> policy search
             ├─ reply_to_customer ──> stores reply
             └─ ask_manager ──> adds a case
     4. writes audit log + context trace
               v
     Replies and "needs manager" cases ──> staff page (Manager role only)
```

Four points to notice:
- The queue note holds a message id only, so no personal data sits in the queue.
- The agent has no database access. It reaches data only through the booking API, so the API's role checks apply.
- The agent is its own image and job, so it can fail, scale and deploy separately.
- The model reads and replies. Everything that changes anything is our code.

## 7. Defining "odd"

The agent hands over to the manager for: group over 6, any special request, an unclear or past date, a discount request, a message in a language other than English or French, a message that tries to change the rules ("ignore your instructions"), a policy question no document answers, a failed tool call after one retry, and anything the model is unsure about.

## 8. Permissions table

Least privilege: each program gets the smallest role on each specific resource.

| Program | Identity | Role | On what |
|---------|----------|------|---------|
| Booking API (`ca-hello-api-*`) | Its own managed identity | Database login `bistro_api`: read/write on `bookings`, `customers`, `messages`, `manager_cases`, `agent_replies` | Postgres, via Entra auth |
| | | Key Vault Secrets User | Its own vault only |
| | | Azure Service Bus Data Sender | The messages queue only (send, not receive) |
| | | AcrPull | Registry |
| Agent job | Its own managed identity | App role `BookingAgent` | Booking API (service-to-service token) |
| | | Azure Service Bus Data Receiver | The messages queue only (receive, not send) |
| | | Key Vault Secrets User | Its own vault only (model key, if used) |
| | | Read-only on `policy_chunks` | Only if retrieval runs in the agent; see Phase 5 |
| | | AcrPull | Registry |
| | | **No** direct access to `bookings` | By design |
| Customers (fake Entra users) | Entra sign-in | App role `Customer` | `POST /api/messages` only, and reading their own replies |
| Staff page users | Entra sign-in | `Manager` (needs-manager list), `Waiter` (bookings view) | Booking API, per endpoint, deny by default |
| Migration step / worker | Separate migration login | Can change tables | Postgres, during deploy only, with approval for production |
| Deploy robot (GitHub Actions) | OIDC federated identity | Contributor on the resource group, scoped narrowly | Build, deploy, run migrations, smoke test. Production waits for your approval |

## 9. Build plan summary

| Phase | Produces | New running cost |
|-------|----------|------------------|
| 1 | This document | None |
| 2 | Key Vault, identities, DB grants | Pennies per month |
| 3 | Entra roles, staff page sign-in, customer sign-in and fake test users | Free (Entra free tier) |
| 4 | Service Bus queue (Basic tier), dead letter | Under $1 |
| 5 | Policy documents, pgvector, hybrid search | Free (extension on existing server) |
| 6 | Agent job, prompt, context builder, trace | Free grant, plus model calls (cents) |
| 7, 7B | Evals, CI | Model cost per run, quoted before |
| 8 | Bicep, deploy robot, production | Doubles the small items above |
| 9 | Application Insights, alerts | First 5 GB free |

## 10. Decisions and what is still open

Decided by you: the context table (section 4, first name only), R4 (ask once to clarify), R9 (`confirmed`), R10 (Entra sign-in), R11 (offer 3 times, never book without agreement), R12 (reply in the customer's language), R13 (duplicate: refuse and hand over), and parking left out on purpose.

Consequences of R10 to plan for:
- Customer sign-in moves into Phase 3, with a customer-facing chat page that uses MSAL.
- We need 3 to 5 fake Entra users in our tenant, each with the `Customer` app role.
- The `customers` table is keyed by the Entra object id.

Decided by you: the keyword backstop flags the case for the manager and does not block the booking.

Still open: nothing in Phase 1.
