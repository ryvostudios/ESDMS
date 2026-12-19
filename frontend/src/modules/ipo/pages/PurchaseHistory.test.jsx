import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PurchaseHistory } from "./IpoDetailPage.jsx";

afterEach(cleanup);
const events = [
  { id: "e1", ipo_line_id: "l1", quantity: "10.00", actual_unit_price: "250.00", remaining_quantity: "6.00", purchased_by_name: "Buyer", purchased_at: "2026-12-01T10:00:00Z" },
  { id: "e2", ipo_line_id: "l1", quantity: "-4.00", actual_unit_price: "250.00", reverses_purchase_event_id: "e1", procurement_note: "Wrong count", purchased_by_name: "Buyer", purchased_at: "2026-12-02T10:00:00Z" },
];
const lines = [{ id: "l1", item_name_snapshot: "Cement bag" }];

describe("Purchase history (V2.1 Phase D)", () => {
  test("reverses part of a purchase within the remaining quantity, with a reason", async () => {
    const onReverse = vi.fn(() => Promise.resolve());
    render(<PurchaseHistory events={events} lines={lines} canReverse onReverse={onReverse} />);
    expect(screen.getAllByRole("button", { name: "Reverse" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reverse" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/quantity/i), { target: { value: "7" } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Supplier credit" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Record reversal" })); });
    expect(onReverse).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/quantity/i), { target: { value: "2" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Record reversal" })); });
    expect(onReverse).toHaveBeenCalledWith(events[0], 2, "Supplier credit");
  });

  test("no reversal controls without purchase authority", () => {
    render(<PurchaseHistory events={events} lines={lines} canReverse={false} onReverse={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Reverse" })).toBeNull();
  });
});
