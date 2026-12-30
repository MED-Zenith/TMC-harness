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
