# TMC — Token Minimized Coder

A compiler and evaluation harness for LLM code generation that writes **intent**, not code.

The model emits compact TMC opcodes (e.g. `[A1.F1.R1 expr="a + b"]` or a `+FILE` DSL block)
instead of full source files. The TMC compiler parses those opcodes, validates them, and
generates real source code — TypeScript, Python, JavaScript, Java, C#, Go, Rust, C/C++,
HTML, CSS, SVG, and more.

> LLM writes intent. The compiler writes the code.

## Why

A coding agent that rewrites whole files for a one-line change burns tokens, truncates on
large files, and introduces syntax errors. TMC replaces that with:

- **`PATCH:`** — address an exact node (`A1.F1.R1`) and emit a minimal opcode.
- **`+FILE`** — create a file from a compact DSL instead of raw source.

Every opcode is parsed and validated before anything is written to disk.

## Repository layout

```
src/
  agents/       provider adapters (llama.cpp, OpenRouter, FreePi, mock, shell) and prompt wrappers
  cli/          `tmc` command line
  context/      repo indexing → alias map → token-budgeted agent context
  converter/    source ↔ opcode conversion (dataset generation)
  eval/         LLM pipeline evaluation suites
  generator/    per-language codegen (ts, python, js, java, csharp, go, rust, c, html, css, svg)
  harness/      end-to-end live API test harness (5 scenarios, telemetry, report)
  indexer/      repo scanner, alias builder, layered repo map
  patch/        opcode parser, applier, text patch applier
  repair/       self-healing repair loop (ACID snapshot + rollback)
  server/       TMC Studio HTTP endpoint (localhost:3000)
  tests/        vitest suite (760+ tests)
  tx/           ACID snapshots / rollback
  validator/    opcode and output validation
```

## Quick start

Requires Node.js >= 20 and pnpm.

```bash
pnpm install
pnpm build          # tsc
pnpm test           # vitest (760+ tests)
```

### Run the harness

The harness exercises the full chain: context → model → TMC opcode → parse → apply →
verify. It reports per-scenario status and token/latency telemetry.

```bash
# Offline, deterministic (no API key needed)
pnpm harness:mock

# Live provider (reads .env: OPENROUTER_API_KEY / FREEPI_API_KEY; or LLAMA_CPP_BASE_URL)
pnpm harness
```

Scenarios:

| id | what it proves |
|---|---|
| `01_ast_update_node` | update a return expression by alias, TypeScript stays syntactically valid |
| `02_ast_insert_and_delete` | insert an `if` guard and delete a loop node in one patch |
| `03_multi_target_create_file` | create a Python file from compact `+FILE` DSL (`@main` entrypoint) |
| `04_compact_web_dsl` | create valid HTML5 + CSS3 documents from the compact web DSL |
| `05_self_healing_repair_rollback` | ACID snapshot rollback + self-healing repair loop |

### Local endpoint

```bash
node ../server.js   # or: pnpm dev / tsc && node dist/cli/main.js
```

`POST http://localhost:3000/api/chat` with `{ "prompt": "...", "provider": "llama.cpp" }`.
The model returns TMC opcodes; the server decodes them into normal code, applies the patch,
and returns `afterCode` + `diff` — never the raw opcodes.

The model chooses its own mode: a reply starting with `MODE: CODE` goes through the TMC
decoder, a `MODE: CHAT` reply is returned as plain conversation.

## Example: the same change, with and without TMC

Task: make `orderTotal` apply a 10% loyalty discount to the tax-inclusive total.

**Before the change:**

```ts
export function orderTotal(order: Order): number {
  const subtotal = orderSubtotal(order);
  const discounted = subtotal * (1 - order.discountRate);
  return discounted * (1 + order.taxRate);
}
```

**Without TMC** — the model rewrites the whole file (194 tokens):

```ts
export interface Order {
  id: string;
  items: Array<{ sku: string; qty: number; unitPrice: number }>;
  discountRate: number;
  taxRate: number;
}

export function orderSubtotal(order: Order): number {
  let sum = 0;
  for (const item of order.items) {
    sum += item.qty * item.unitPrice;
  }
  return sum;
}

export function orderTotal(order: Order): number {
  const subtotal = orderSubtotal(order);
  const discounted = subtotal * (1 - order.discountRate);
  return discounted * (1 + order.taxRate) * 0.9;
}

export function isValidOrder(order: Order): boolean {
  if (!order.id) return false;
  if (order.items.length === 0) return false;
  if (order.discountRate < 0 || order.discountRate > 1) return false;
  if (order.taxRate < 0) return false;
  return true;
}
```

**With TMC** — the model addresses one node and writes one opcode line (16 tokens, 8%):

```tmc
PATCH:
[A1.F2.R1 expr="discounted * (1 + order.taxRate) * 0.9"]
```

Applying the TMC patch to the pre-change file produces a byte-identical result to the
rewrite. Token counts are from `src/context/tokenEstimate.ts`; the files are in
[`examples/`](examples/).

## Model status

> **Training in progress.** The fine-tuned TMC model is still being trained. The harness
> and compiler work today; the model is not released yet.

Once the adapter is ready it will be served locally with
`llama-server -m <base.gguf> --lora adapter.gguf --port 8080`, and the harness will point
at it with `LLAMA_CPP_BASE_URL`.

## Licence

MIT
