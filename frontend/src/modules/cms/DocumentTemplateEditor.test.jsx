import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), postBlob: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
const { DocumentTemplateEditor } = await import("./DocumentTemplateEditor.jsx");

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// A-5: the Demand List is regenerated on every download, unlike issued PDFs.
test("explains that the Material Demand List always uses the current template", async () => {
  api.get.mockResolvedValue({ data: {
    revision: 1, value: {}, history: [],
    defaultTemplate: { title: "", headerText: "", footerText: "", contactLine: "", layout: "STANDARD", showLogo: true, signatureLabels: [] },
    types: { ipo: { title: "Internal Purchase Order", signatures: ["A", "B"] }, demand_list: { title: "Material Demand List", signatures: [] } },
  } });
  await act(async () => render(<DocumentTemplateEditor />));
  fireEvent.change(screen.getByLabelText("Document type"), { target: { value: "ipo" } });
  expect(screen.queryByText(/working list, not an issued document/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Document type"), { target: { value: "demand_list" } });
  expect(screen.getByText(/working list, not an issued document/)).toBeTruthy();
});
