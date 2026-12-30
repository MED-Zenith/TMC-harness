# Example: the same change, with and without TMC

Task: make `orderTotal` apply a 10% loyalty discount to the tax-inclusive total.

| approach | file | tokens |
|---|---|---|
| whole-file rewrite | [without-tmc/order.ts](without-tmc/order.ts) | **194** |
| TMC opcode patch | [with-tmc/order.tmc](with-tmc/order.tmc) | **16** (8%) |

The TMC patch:

```tmc
PATCH:
[A1.F2.R1 expr="discounted * (1 + order.taxRate) * 0.9"]
```

Applying it to the pre-change `order.ts` produces a byte-identical result to the rewrite.

Token counts use `src/context/tokenEstimate.ts`.
