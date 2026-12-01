# Booking assistant: design

Status: DRAFT for review. No code exists yet. Fake data only. Nothing sends real email or messages.

## 1. The agent's job

Read a customer's message, then do one of these:

1. Answer a simple policy question (cancellations, deposits, opening hours, dogs, dress code, children).
2. Check availability.
3. Book a routine request.
4. Reply to the customer.
5. Hand anything unusual to the manager.

The model only reads and replies. On every turn our code assembles what it reads, sends it to the model's API, reads the reply, and decides whether to run a tool. The model never calls an API itself.

## 2. Business rules in plain words

| # | Rule | Status |
|---|------|--------|
| R1 | A group of 1 to 6 people in total can be booked by the agent. Children count. | Settled |
| R2 | Over 6 people goes to the manager. (The booking page allows up to 12; the agent is stricter on purpose.) | Settled |
| R3 | Special requests (cake, allergies, private room, anything similar) go to the manager. | Settled |
| R4 | Unclear dates or times, or dates in the past, go to the manager. | **OPEN Q4**: should the agent first ask the customer once to clarify? |
| R5 | Anything odd goes to the manager. | Settled, but "odd" is defined in section 7 |
| R6 | Never promise discounts or free items. A discount request goes to the manager. | Settled |
| R7 | Only book in the name of the person who wrote the message. | Settled |
| R8 | The agent follows the same opening rules as the booking page: Tuesday to Saturday, 12:00 to 22:30 in 30-minute steps, at least 30 minutes' notice, up to 92 days ahead. | Settled (reused from `booking-rules.ts`) |
| R9 | A booking the agent makes gets status `pending` or `confirmed`. | **OPEN Q1** (proposed: `pending`, as the booking page does today) |
| R10 | How the agent knows who the customer is. | **OPEN Q2** (proposed: a fake `customers` table; the message carries a customer id) |
| R11 | If the requested time is full. | **OPEN Q3** (proposed: offer up to 3 nearby times, never book without the customer agreeing) |
| R12 | Language: reply in the language the customer wrote in (English or French). | **OPEN Q5** |
| R13 | A customer who already has a booking at the same time: do not create a second. Tell them and hand to the manager. | **OPEN Q6** |

Open questions are listed again at the end, so you can answer them in one go.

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
| Customer's first name | Fixed | `customers` table, looked up by verified identity (never from the message) | Lets the reply be personal. First name only: enough to greet |
| Customer's email | **Not included** | n/a | The agent does not need it: it sends nothing, and the booking API holds the contact |
| Customer's phone | **Not included** | n/a | Same: the API attaches it on `create_booking`, so the model never sees it |
| Customer's past bookings | **Not included** | n/a | Not needed for routine requests; privacy and cost |
| The customer's message | Fixed (as data, marked untrusted) | `messages` table by message id | It is the task. Never treated as instructions |
| Live availability for a slot | Tool | `check_availability` | Changes every minute; only needed when a booking is asked about |
| Result of creating a booking | Tool | `create_booking` | Only exists after the action |
| Cancellation, deposit, holiday hours, dogs, dress code, children | Retrieval | Policy documents, chunked in Postgres | Too large and too rarely needed to send every time |
| Holiday dates for this year | Retrieval | Holiday policy document | Changes yearly; lives in a document |
| Other customers' bookings | **Never** | n/a | Privacy. No route returns them |
| System prompt (purpose, rules, tone, tools) | Fixed | `agents/booking-assistant/prompt.md` | Written by us, changed only by pull request |

**Please confirm this table**, especially the decision to include the first name only and leave out email and phone.

## 5. Which lever enforces each rule

Levers: **prompt** (behaviour), **context** (facts it looks up), **code** (anything that must never happen). Rules that must never be broken always get code, with the prompt as a second layer.

| Rule | Prompt | Context | Code |
|------|--------|---------|------|
| R1/R2 max 6 | Told the limit | Group rules in fixed context | **`create_booking` refuses over 6** |
| R3 special requests | Told to use `ask_manager` | n/a | Keyword backstop flags cake/allergy/private room for review (Phase 7B) |
| R4 unclear/past date | Told to ask or hand over | Today's date in fixed context | **API rejects past dates and invalid slots** |
| R6 no discounts | Told never to promise | n/a | **Reply filter blocks discount wording** (added after we show the prompt alone failing) |
| R7 own name only | Told | Name from our lookup | **Booking name comes from the customer record, not from model input** |
| R8 hours and notice | Told | Hours in fixed context | **Same rule module as the booking page** |
| Capacity | n/a | `check_availability` result | **Locked capacity check in the booking API** |
| Reply only to the sender | n/a | n/a | **Reply tool takes the message id, not an address** |
| No cancel, no other customers' data | Not mentioned | n/a | **No such tool or route exists; role cannot call others** |
| Max steps, no duplicate processing | n/a | n/a | **Step cap and a message-id lock in the agent loop** |

## 6. Architecture

```
Customer ──> POST /api/messages (booking API)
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
| Staff page users | Entra sign-in | `Manager` (needs-manager list), `Waiter` (bookings view) | Booking API, per endpoint, deny by default |
| Migration step / worker | Separate migration login | Can change tables | Postgres, during deploy only, with approval for production |
| Deploy robot (GitHub Actions) | OIDC federated identity | Contributor on the resource group, scoped narrowly | Build, deploy, run migrations, smoke test. Production waits for your approval |

## 9. Build plan summary

| Phase | Produces | New running cost |
|-------|----------|------------------|
| 1 | This document | None |
| 2 | Key Vault, identities, DB grants | Pennies per month |
| 3 | Entra roles, staff page sign-in | Free |
| 4 | Service Bus queue (Basic tier), dead letter | Under $1 |
| 5 | Policy documents, pgvector, hybrid search | Free (extension on existing server) |
| 6 | Agent job, prompt, context builder, trace | Free grant, plus model calls (cents) |
| 7, 7B | Evals, CI | Model cost per run, quoted before |
| 8 | Bicep, deploy robot, production | Doubles the small items above |
| 9 | Application Insights, alerts | First 5 GB free |

## 10. Open questions for you

1. **Q1 Booking status:** `pending` (proposed) or `confirmed`?
2. **Q2 Identity:** fake `customers` table with a customer id on the message (proposed), or Entra sign-in for customers?
3. **Q3 Full slot:** offer up to 3 nearby times (proposed), or hand to the manager?
4. **Q4 Unclear date:** ask the customer once to clarify (proposed), or hand over straight away?
5. **Q5 Language:** reply in the customer's language, English or French (proposed)?
6. **Q6 Duplicate booking:** same customer, same time: refuse and hand to the manager (proposed)?
7. **Context table (section 4):** confirm, or change it.
