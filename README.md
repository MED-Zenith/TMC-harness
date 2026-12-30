# TMC — Token Minimized Coder

A compiler and evaluation harness for LLM code generation that writes **intent**, not code.

The model emits compact TMC opcodes (e.g. `[A1.F1.R1 expr="a + b"]` or a `+FILE` DSL block)
instead of source lines. The TMC compiler parses those opcodes, validates them, and
generates real source code — TypeScript, Python, JavaScript, Java, C#, Go, Rust, C/C++,
HTML, CSS, SVG.

> LLM writes intent. The compiler writes the code.

## What this is — and what it is not

This is a **research / engineering project**, not a drop-in replacement for today's
coding agents.

What is real and working today:

- the opcode parser, applier and per-language code generators
- a 762-test suite
- a 5-scenario end-to-end harness (context → model → opcode → parse → apply → verify)

What is not there yet:

- **the fine-tuned model.** The whole approach depends on a model that speaks the TMC
  opcode language. Standard LLMs do not; the LoRA adapter is still training. Until it
  ships, this repo is a compiler + test harness, not a product.
- **a measured win against real competitors.** The relevant comparison is not
  "rewrite the whole file" — modern agents already use `str_replace` / unified-diff
  patching. See [Cost: the honest comparison](#cost-the-honest-comparison).

## Why the idea is still worth pursuing

Output tokens are the bottleneck of an LLM coding agent: they are expensive, generated
sequentially, and long files get truncated or produce syntax errors. Letting the model
address an AST node and hand code generation to a deterministic compiler — with ACID
snapshots, rollback and verification on top — is a clean engineering approach, and it
has a real niche with local / small models (llama.cpp + LoRA) where cloud APIs are not
fast or cheap.

## Cost: the honest comparison

Same change, small file: `make orderTotal apply a 10% loyalty discount`.

Measured with `src/context/tokenEstimate.ts`:

| approach | output | input | total |
|---|---:|---:|---:|
| whole-file rewrite | 194 | file 194 | 388 |
| `str_replace` (old/new strings) | 25 | file 194 | 219 |
| unified diff (minimal hunk) | 53 | file 194 | 247 |
| **TMC opcode** | **16** | **wrapper 807 + context 343 = 1,150** | **1,166** |

On a small file TMC is **not** a win. Its fixed input overhead — the protocol wrapper
(807 tokens of DSL documentation) plus the context packet (343 tokens: protocol block,
alias map, node list) — costs more than the file itself. The output shrinks; the input
grows.

The context packet stays roughly constant as the file grows (it selects only the target
symbols):

| file size | file tokens | TMC context tokens |
|---:|---:|---:|
| 116 | 116 | 333 |
| 245 | 245 | 333 |
| 418 | 418 | 333 |
| 768 | 768 | 335 |
| 1,468 | 1,468 | 335 |

So the honest claim is narrow: **the context packet is ~340 tokens regardless of file
size, and the output is one opcode line regardless of file size.** With the wrapper
included, TMC only starts to win on total tokens once the target file is larger than
roughly **1,100–1,200 tokens** — and even then only against a baseline that does not
carry its own large system prompt. The 807-token wrapper exists because a general model
does not know the DSL; a model fine-tuned on TMC would not need it, which is part of why
the fine-tuned model matters.

Total-token and accuracy wins against `str_replace` and unified diff still have to be
measured on a real benchmark (SWE-bench-like). That is the next milestone.

### The example, in full

Task: make `orderTotal` apply a 10% loyalty discount to the tax-inclusive total.

**Before the change:**

```ts
export function orderTotal(order: Order): number {
  const subtotal = orderSubtotal(order);
  const discounted = subtotal * (1 - order.discountRate);
  return discounted * (1 + order.taxRate);
}
```

**Without TMC** — the model rewrites the whole file (194 output tokens):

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

**With TMC** — the model addresses one node and writes one opcode line (16 output tokens):

```tmc
PATCH:
[A1.F2.R1 expr="discounted * (1 + order.taxRate) * 0.9"]
```

Applying the TMC patch to the pre-change file produces a byte-identical result to the
rewrite. Output is 16 tokens either way you count it — what changes is the input (see the
table above). Files: [`examples/`](examples/).

## Risks

- **Maintenance across 10+ languages.** Each target needs its own parser, generator and
  alias mapping. Complex real-world edge cases will break these abstractions.
- **The alias map is an input cost.** Telling the model what `A1.F2.R1` points at is not
  free; the table above includes it.
- **Model dependency.** A standard model does not know the DSL. Until the fine-tuned
  model is released and benchmarked, the premise is unproven.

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
  tests/        vitest suite (762 tests)
  tx/           ACID snapshots / rollback
  validator/    opcode and output validation
```

## Quick start

Requires Node.js >= 20.

```bash
npm install
npm run build
npm test            # vitest (762 tests)
```

### Run the harness

The harness exercises the full chain: context → model → TMC opcode → parse → apply →
verify. It reports per-scenario status and token/latency telemetry.

```bash
# Offline, deterministic (no API key needed)
npm run harness:mock

# Live provider (reads .env: OPENROUTER_API_KEY / FREEPI_API_KEY; or LLAMA_CPP_BASE_URL)
npm run harness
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
npm run studio
```

`POST http://localhost:3000/api/chat` with `{ "prompt": "...", "provider": "llama.cpp" }`.
The model returns TMC opcodes; the server decodes them into normal code, applies the patch,
and returns `afterCode` + `diff` — never the raw opcodes.

The model chooses its own mode: a reply starting with `MODE: CODE` goes through the TMC
decoder, a `MODE: CHAT` reply is returned as plain conversation.

## Model status

> **Training in progress.** The fine-tuned TMC model is still being trained. The harness
> and compiler work today; the model is not released yet.

Once the adapter is ready it will be served locally with
`llama-server -m <base.gguf> --lora adapter.gguf --port 8080`, and the harness will point
at it with `LLAMA_CPP_BASE_URL`.

## Licence

MIT
