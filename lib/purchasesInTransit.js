// lib/purchasesInTransit.js — «Товар в пути» для «Баланса».
//
// «В пути» = отправки заказов закупки (`purchase_shipments.status='transit'`), стоимость = Σ шт ×
// себестоимость позиции (calcOrder), спека 2026-10-27-purchase-orders-design.md §5.
//
// Старая таблица tenant.purchases (архив «до 16.10», в интерфейсе только чтение) с 21.11.2026 сюда
// НЕ входит — решение владельца: её строки со статусом shipped/in_transit закрыть уже нельзя, и они
// висели «в пути» вечно (тестовая SMOKE-41 и июньский видеорегистратор, +304 500 ₽ к активам).
import { ordersInTransit } from "./purchaseOrdersData.js";

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

export async function purchasesInTransit() {
  const ord = await ordersInTransit();
  return { total: round2(ord.total), count: ord.items.length, items: ord.items };
}
