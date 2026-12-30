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

## With TMC — one opcode line (`with-tmc/order.tmc`, 16 tokens, 8%)

```tmc
PATCH:
[A1.F2.R1 expr="discounted * (1 + order.taxRate) * 0.9"]
```

Applying the TMC patch to the pre-change file produces a byte-identical result to the
rewrite. Token counts use `src/context/tokenEstimate.ts`.
