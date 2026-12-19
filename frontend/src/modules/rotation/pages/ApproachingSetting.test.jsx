import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ApproachingSetting } from "./RotationAdminPage.jsx";
import { rotationApi } from "../api.js";
vi.mock("../api.js", async (original) => ({ ...await original(), rotationApi: { updatePolicy: vi.fn(), thresholdHistory: vi.fn() } }));
test("HR threshold editor sends a policy revision, restores the default draft and displays history", async () => {
  rotationApi.updatePolicy.mockResolvedValue({});
  rotationApi.thresholdHistory.mockResolvedValue({ data: [{ actor: "Synthetic HR", created_at: "2026-12-11T10:00:00Z", before: 25, after: 40 }] });
  const changed = vi.fn();
  render(<ApproachingSetting policy={{ id: "policy", name: "Sample", approaching_percent: 40, settings_revision: 2 }} onChanged={changed} />);
  fireEvent.click(screen.getByRole("button", { name: "Use default 25%" }));
  expect(rotationApi.updatePolicy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save threshold" }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(rotationApi.updatePolicy).toHaveBeenCalledWith("policy", { approachingPercent: 25, settingsRevision: 2 });
  fireEvent.click(screen.getByRole("button", { name: "View threshold history" }));
  expect(await screen.findByText(/Synthetic HR/)).toBeTruthy();
});
