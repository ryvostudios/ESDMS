import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BulkAdjustDialog } from "./BulkAdjustDialog.jsx";

afterEach(cleanup);
const employees = [{ employeeId: "a", name: "Ayesha" }, { employeeId: "b", name: "Bilal" }];

describe("BulkAdjustDialog (V2.1 Phase D)", () => {
  test("apply is only possible after a clean preview, and sends every selected employee", async () => {
    const onRun = vi.fn()
      .mockResolvedValueOnce({ applied: false, failed: 0, results: [{ index: 0, ok: true, employeeId: "a", name: "Ayesha", balanceBeforeDays: 1, balanceAfterDays: 3 }, { index: 1, ok: true, employeeId: "b", name: "Bilal", balanceBeforeDays: 0, balanceAfterDays: 2 }] })
      .mockResolvedValueOnce({ applied: true, failed: 0, results: [] });
    const onApplied = vi.fn();
    render(<BulkAdjustDialog open title="Adjust" employees={employees} onClose={() => {}} onRun={onRun} onApplied={onApplied} />);
    expect(screen.getByRole("button", { name: "Apply to all" }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Days/), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: "Year-end credit" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    expect(screen.getByText("Ayesha: 1 → 3 days")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Apply to all" })); });
    expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({ employeeIds: ["a", "b"], days: 2, apply: true }));
    expect(onApplied).toHaveBeenCalled();
  });

  test("a refused row blocks applying", async () => {
    const onRun = vi.fn().mockResolvedValue({ applied: false, failed: 1, results: [{ index: 0, ok: false, employeeId: "a", error: "Balance cannot go below zero." }] });
    render(<BulkAdjustDialog open title="Adjust" employees={employees.slice(0, 1)} onClose={() => {}} onRun={onRun} onApplied={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^Days/), { target: { value: "-5" } });
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: "Correction" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    expect(screen.getByText(/refused: Balance cannot go below zero/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply to all" }).disabled).toBe(true);
  });
});
