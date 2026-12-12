import { act, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { createDemand, getDemand } from "../api.js";
import { DemandFormPage } from "./DemandFormPage.jsx";

vi.mock("../api.js", () => ({ getDemand: vi.fn(), createDemand: vi.fn(), updateDemandDraft: vi.fn() }));
vi.mock("../components/DemandForm.jsx", () => ({
  DemandForm: ({ submitLabel, onSubmit }) => <button type="button" onClick={() => onSubmit({ lines: [] }).catch(() => {})}>{submitLabel}</button>,
}));

test("going from a new demand to an existing demand loads the edit route before reading its data", async () => {
  getDemand.mockResolvedValue({ data: { demand: { status: "DRAFT", demand_number: "DM-901" }, lines: [] } });
  render(
    <MemoryRouter initialEntries={["/demands/new"]}>
      <Link to="/demands/synthetic/edit">Open existing draft</Link>
      <Routes>
        <Route path="/demands/new" element={<DemandFormPage />} />
        <Route path="/demands/:id/edit" element={<DemandFormPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "New Demand" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Open existing draft" }));
  expect(await screen.findByRole("heading", { name: "Edit DM-901" })).toBeTruthy();
});

// A-4: a retry after a failed or lost response repeats the submission's
// Idempotency-Key, so the server returns the draft it may already have made.
test("retrying a failed create reuses the same idempotency key", async () => {
  createDemand.mockRejectedValueOnce(new Error("Something went wrong")).mockResolvedValueOnce({ data: { demand: { id: "d-1" } } });
  render(
    <MemoryRouter initialEntries={["/demands/new"]}>
      <Routes>
        <Route path="/demands/new" element={<DemandFormPage />} />
        <Route path="/demands/:id" element={<p>Saved</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
  const [first, second] = createDemand.mock.calls.map((call) => call[1]);
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(second).toBe(first);
  expect(await screen.findByText("Saved")).toBeTruthy();
});
