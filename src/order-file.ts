import { fold } from "./book";
import type { Cell } from "./files/table";
import { writeXlsx } from "./files/xlsx";
import { cents, METHOD, METHODS, numberOf, Order, stateOf, sumsOf } from "./order";

/** Whether an order has all of these words somewhere. */
export const orderHas = (o: Order, query: string): boolean => {
  const all = fold([numberOf(o), o.customer, o.seller, ...o.lines.map((l) => l.title)].filter(Boolean).join(" "));
  return fold(query).split(" ").every((w) => all.includes(w));
};

/** A workbook with the orders, and with everything that was in them. */
export function ordersFile(orders: Order[]): Uint8Array {
  return writeXlsx([
    {
      name: "Orders",
      columns: ["Order", "Date", "Time", "Status", "Customer", "Items", "Total", "VAT", ...METHODS.map((m) => METHOD[m]), "Given back", "Not paid", "Profit", "Currency", "Sold on"],
      rows: orders.map((o): Cell[] => {
        const s = sumsOf(o);
        return [numberOf(o), o.date.slice(0, 10), o.date.slice(11), stateOf(o), o.customer ?? null, s.count, s.total, s.vat, ...METHODS.map((m) => o.payments[m] ?? 0), o.change ?? 0, s.due, s.profit ?? null, o.currency ?? null, o.seller ?? null];
      }),
    },
    {
      name: "Items",
      columns: ["Order", "Date", "Status", "Title", "ISBN, barcode or ID", "Quantity", "Price", "Sum", "VAT %", "Buy price", "Currency"],
      rows: orders.flatMap((o) => o.lines.map((l): Cell[] => [numberOf(o), o.date.slice(0, 10), stateOf(o), l.title, l.item, l.quantity, l.price, cents(l.price * l.quantity), l.vat ?? 0, l.buy ?? null, o.currency ?? null])),
    },
  ]);
}
