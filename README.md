# AI Order Intake for Wholesale B2B (n8n + LLM)

Turns free-form purchase orders — plain-text emails and PDF attachments — into structured, validated order lines in a spreadsheet. Built for a fastener and hardware wholesaler, where orders arrive in every possible format: a one-line email, a list typed from memory with typos and warehouse slang, a price request, or a neat PDF table.

> **Status:** work in progress. Week 1 of a 12-week build — the extraction core works end to end; catalog matching and manager approval are next. See [Roadmap](#roadmap).

---

## The problem

A wholesale sales manager receives dozens of orders a day by email. Each one has to be read, interpreted and retyped into the accounting system by hand:

- customers write the same item in many different ways — full sizes, shorthand, colloquial phrasing, trade slang;
- orders arrive as email text, PDF tables or a mix of both, in Ukrainian and Russian;
- key details are often missing — size, standard, coating — and someone has to ask;
- not every email is an order: some are price requests, some are "call me back".

Manual entry is slow and error-prone, and an error in a B2B order means the wrong goods shipped.

## The solution

An n8n workflow that reads incoming email, extracts the order with an LLM constrained by a strict JSON Schema, and writes one spreadsheet row per order line — flagging anything ambiguous instead of guessing.

```mermaid
flowchart TD
    A[Gmail Trigger] --> B{Has PDF?}
    B -- yes --> C[Extract from File]
    B -- no --> D[Order Text]
    C --> D
    D --> E[Basic LLM Chain + Structured Output Parser]
    E --> F[Order: merge with email metadata]
    F --> G[Flatten Items: Code node]
    G --> H[Google Sheets: append or update]
```

![n8n workflow canvas](docs/screenshots/canvas-order-intake.png)

### What it handles

| Situation | Behaviour |
|---|---|
| Order in email body or PDF attachment | Both paths converge on the same extraction step |
| Ukrainian or Russian, typos, warehouse slang | Normalised to canonical item names and units |
| Relative deadlines ("by Friday", "tomorrow") | Converted to an ISO date using the current date |
| Missing or ambiguous details | Field left `null`, a clarification question generated for that line |
| Price requests and non-orders | Classified via `request_type` (`order`, `price_request`, `question`, `not_order`) |
| Order with no recognisable items | Kept as a placeholder row so it is never silently lost |
| Same email processed twice | Upsert on a `message_id`-`item_no` key — no duplicate rows |
| Delivery address, payment terms, urgency | Captured in `notes` |

### Example

Input email (translated from the original Russian):

```
Good afternoon! We need 100 bolts M8x40 DIN 933 and 50 nuts M8, zinc-plated.
Delivery by Friday. Budmontazh.
```

Output (abridged; values translated from the original language for readability):

```json
{
  "request_type": "order",
  "customer": "Budmontazh",
  "items": [
    { "name": "bolt", "size": "M8x40", "standard": "DIN 933", "coating": null,   "qty": 100, "unit": "pcs" },
    { "name": "nut",  "size": "M8",    "standard": null,      "coating": "zinc", "qty": 50,  "unit": "pcs" }
  ],
  "delivery_date": "2026-11-27",
  "delivery_text": "Delivery by Friday.",
  "clarifications": [
    { "item_index": 0, "field": "coating", "question": "Should the M8x40 bolts be zinc-plated as well?" }
  ],
  "notes": null
}
```

"Zinc-plated" is ambiguous in the original sentence — it may apply to the nuts only or to both items. The model does not guess; it leaves the field empty and asks.

The result in Google Sheets — one row per order line, with clarification questions and request type:

![Order lines in Google Sheets](docs/screenshots/items-order-intake.png)

---

## Design decisions

**Basic LLM Chain, not an AI Agent.** Extraction is a fixed, single-step task. An agent adds cost, latency and unpredictability without adding value here. n8n's own docs note that structured output parsing is less reliable on agents.

**The schema does most of the work, not the prompt.** Every field carries a `description` with examples, closed sets (`unit`, `coating`, `request_type`) use `enum`, nullable fields are explicit, and `additionalProperties: false` is set throughout. Tests showed that a field without a description is a field the model interprets its own way.

**Facts come from the system, not the model.** Order date, sender, subject and message ID are taken from the email itself. The model only extracts what cannot be known otherwise — the meaning of the text. This removes a whole class of hallucinations.

**`null` plus a question instead of a guess.** A plausible-looking wrong value (zinc-plated bolts when the customer wanted plain ones) is worse than an empty field. Ambiguity is surfaced as structured `clarifications`, which downstream logic can route to the customer or a manager.

**Deterministic logic in code.** Flattening orders into rows, building upsert keys and handling edge cases (orders with no items) live in a small JavaScript Code node, where they are testable and predictable.

**Business rules stay outside the model.** Which missing fields actually need a question (e.g. default standards for nuts and washers) is a business decision for the client, to be applied as rules after extraction — not baked into the prompt.

---

## Testing

The workflow is evaluated against a set of hand-written test orders, each targeting a specific weakness. Every change to the schema or prompt is followed by a full re-run of the whole set (regression testing). Test inputs are written in Russian and Ukrainian, as real customers write; they are described in English below.

| # | Case | Checks |
|---|---|---|
| 01 | Colloquial size ("m12 by 60" instead of M12x60), 300 pcs, colloquial word for zinc plating | size normalisation, colloquial coating |
| 02 | Order written in Ukrainian | language handling |
| 03 | Four items in one line, including a slang name for a spring washer | multi-item parsing, slang |
| 04 | "Same as last time, but double the bolts" | refusing to invent items |
| 05 | Wood vs metal self-tapping screws, ordered in kg and packs | item type, mixed units |
| 06 | Typos + "urgent, by tomorrow" | typo tolerance, relative dates |
| 07 | Delivery address and payment terms | `notes` capture |
| 08 | "How much are M16 bolts? If cheap, we'll take 50" | price request vs firm order |
| 09 | "Hi! Call me back please" | non-order detection |
| 10 | PDF with a 9-line table | structured documents |

**Run 1:** 4 of 10 passed. The failures were more useful than the passes — they exposed:

- a workflow bug that silently dropped orders with no recognisable items;
- `notes` data lost because the field had no description;
- no way to tell a price request from an order (→ `request_type`);
- unstable size normalisation, including a Latin `M` returned instead of the Cyrillic letter that looks identical but is a different character;
- item type lost (wood vs metal screws) and an incomplete coating list;
- a critical attribute not requested (bolt length for an M16 bolt);
- order-level questions repeated on every line.

**Run 2:** _after schema and code fixes — in progress._

Results of each run: [`tests/`](tests/).

---

## Tech stack

- **n8n** 2.x, self-hosted in Docker with PostgreSQL
- **LLM:** OpenAI `gpt-5-mini` via n8n's Basic LLM Chain + Structured Output Parser (model is swappable — Claude works the same way)
- **Gmail** trigger with attachment download, **Extract from File** for PDFs
- **Google Sheets** as the order register
- **Cloudflare Tunnel + Cloudflare Access** — no open ports; the editor is behind email-based Zero Trust access, only webhook paths are public

## Repository structure

```
workflows/   n8n workflow export (sanitised)
schema/      JSON Schema used by the Structured Output Parser
prompts/     system message for the model
code/        JavaScript from the Code node
scripts/     export sanitiser (removes IDs, pinned data and emails)
tests/       test results and sample files
docs/        screenshots
```

## How to run

1. Self-host n8n (Docker Compose with PostgreSQL recommended) or use n8n Cloud.
2. Create credentials: **Gmail** (OAuth2), **Google Sheets** (OAuth2), **OpenAI** or **Anthropic** API key.
3. Create a Google Sheet with an `Items` sheet and these headers:
   `message_id, item_no, order_date, from, subject, customer, name, size, standard, coating, qty, row_key, unit, delivery_date, needs_clarification, clarification, status, notes, request_type`
4. Import `workflows/order-intake.json` into n8n, select your credentials in each node and replace `YOUR_SHEET_ID` with your sheet.
5. In the Gmail Trigger, adjust the search filter, then send yourself a test order — for example the PDF in `tests/samples/`.

Before committing your own export, sanitise it:

```
node scripts/sanitize-workflow.mjs workflows/order-intake.raw.json workflows/order-intake.json
```

## Roadmap

- [x] Email + PDF intake, structured extraction, Google Sheets output
- [x] Test set of 10 cases and first evaluation run
- [ ] Schema and code fixes from run 1, full regression run
- [ ] `status` driven by `request_type` (e.g. `quote_needed`, `manual_review`)
- [ ] Manager approval via Telegram for orders that need clarification
- [ ] Catalog matching: hybrid search (exact SKU/size + vector search over names) with PostgreSQL + pgvector
- [ ] Automated evaluation with n8n Evaluations and a fixed reference set
- [ ] Error workflow with alerts, backups, cost per order
- [ ] Vision model for scanned PDFs
- [ ] Orders from messengers (Telegram, voice messages)

---

**Author:** Serhii Halkin — frontend engineer (Angular, React, TypeScript) building AI automation for small and mid-sized B2B companies.

**License:** MIT
