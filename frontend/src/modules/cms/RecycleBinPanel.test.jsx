import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { RecycleBinPanel } from "./RecycleBinPanel.jsx";

const mockList = vi.hoisted(() => vi.fn());
const mockRestore = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
vi.mock("../workforce/api.js", () => ({ listRecycleBin: mockList, restoreRecycleBinItem: mockRestore }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const ITEM = {
  id: "r1", employee_id: "e1", employee_code: "EMP-1", full_legal_name: "Test Employee", reason: "Uploaded by mistake",
  deleted_by_name: "Test HR", deleted_at: "2026-12-19T10:00:00Z",
  summary: { documentTypeName: "CNIC", version: 2, originalFilename: "cnic.pdf" },
};

describe("RecycleBinPanel", () => {
  test("lists withdrawn documents and restores after confirmation", async () => {
    mockList.mockResolvedValueOnce({ data: [ITEM] }).mockResolvedValueOnce({ data: [] });
    await act(async () => { render(<MemoryRouter><RecycleBinPanel /></MemoryRouter>); });
    expect(screen.getByText("CNIC · v2")).toBeTruthy();
    expect(screen.getByText("Reason: Uploaded by mistake")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Restore" })); });
    expect(mockRestore).toHaveBeenCalledWith("r1");
    expect(await screen.findByText("The Recycle Bin is empty")).toBeTruthy();
  });
});
