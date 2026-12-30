# Example: the same change, with and without TMC

Task: make `orderTotal` apply a 10% loyalty discount to the tax-inclusive total.

Before the change:

```ts
export function orderTotal(order: Order): number {
  const subtotal = orderSubtotal(order);
  const discounted = subtotal * (1 - order.discountRate);
  return discounted * (1 + order.taxRate);
}
```

## Without TMC — whole-file rewrite (`without-tmc/order.ts`, 194 tokens)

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

## With TMC — one opcode line (`with-tmc/order.tmc`, 16 tokens)

```tmc
PATCH:
[A1.F2.R1 expr="discounted * (1 + order.taxRate) * 0.9"]
```

Applying the TMC patch to the pre-change file produces a byte-identical result to the
rewrite.

## Cost caveat

16 output tokens is only half the story: TMC also sends an input.

| approach | output | input | total |
|---|---:|---:|---:|
| whole-file rewrite | 194 | 194 | 388 |
| `str_replace` | 25 | 194 | 219 |
| TMC opcode | 16 | 807 wrapper + 343 context = 1,150 | 1,166 |

On a small file TMC is not a win — the protocol wrapper (807 tokens) and alias context
(343 tokens) cost more than the file. The context packet stays ~340 tokens and the output
stays one line as the file grows, so the crossover is around a 1.1–1.2k-token file. See
the root README for the full table and the open benchmark work.

Token counts use `src/context/tokenEstimate.ts`.
