import { fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { getDemand } from "../api.js";
import { DemandFormPage } from "./DemandFormPage.jsx";

vi.mock("../api.js", () => ({ getDemand: vi.fn(), createDemand: vi.fn(), updateDemandDraft: vi.fn() }));
vi.mock("../components/DemandForm.jsx", () => ({
  DemandForm: ({ submitLabel }) => <button type="button">{submitLabel}</button>,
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
