import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { apiClient, configureStepUp } from "../../core/api/client.js";
import { RecoverPage } from "./RecoverPage.jsx";
import { StepUpProvider } from "./StepUpProvider.jsx";

function jsonResponse(status, body) {
  return { ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body };
}

afterEach(() => {
  cleanup();
  configureStepUp(null);
  vi.unstubAllGlobals();
});

describe("API client step-up", () => {
  test("a STEP_UP_REQUIRED refusal asks for re-verification and retries the request once", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(403, { error: { code: "STEP_UP_REQUIRED", message: "Confirm", details: { requireMfa: false } } }))
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: { ok: 1 } }));
    vi.stubGlobal("fetch", fetchMock);
    const handler = vi.fn(async () => true);
    configureStepUp(handler);
    const result = await apiClient.put("/cms/modules/states", { a: 1 });
    expect(handler).toHaveBeenCalledWith({ requireMfa: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.data.ok).toBe(1);
  });

  test("cancelling the prompt surfaces the original refusal and never loops", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(403, { error: { code: "STEP_UP_REQUIRED", message: "Confirm your password to continue." } })));
    configureStepUp(async () => false);
    await expect(apiClient.post("/roles", {})).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});

describe("RecoverPage", () => {
  beforeEach(() => window.history.replaceState(null, "", "/recover#secret-token-value-1234567890"));

  test("reads the token from the fragment, clears it, and asks for the owner's code on MFA accounts", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: { valid: true, mfaRequired: true } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { completed: true } }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => render(<MemoryRouter><RecoverPage /></MemoryRouter>));
    expect(window.location.hash).toBe("");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: "secret-token-value-1234567890" });
    const submit = screen.getByRole("button", { name: "Set password" });
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: "A-strong-passphrase-1" } });
    fireEvent.change(screen.getByLabelText(/Confirm new password/), { target: { value: "A-strong-passphrase-1" } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Authenticator or recovery code/), { target: { value: "123456" } });
    await act(async () => fireEvent.click(submit));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: "secret-token-value-1234567890", newPassword: "A-strong-passphrase-1", code: "123456" });
    expect(screen.getByText(/all your sessions were signed out/)).toBeTruthy();
  });

  test("a link that needs the operator procedure says so, without a password form", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse(200, { data: { valid: false, operatorRequired: true } })));
    await act(async () => render(<MemoryRouter><RecoverPage /></MemoryRouter>));
    expect(screen.getByText(/can't be completed here/)).toBeTruthy();
    expect(screen.queryByText(/invalid, expired or already used/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
  });
});

describe("StepUpProvider", () => {
  test("typing in one field never moves focus to another (regression: unstable onClose)", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse(403, { error: { code: "STEP_UP_REQUIRED", message: "Confirm", details: { requireMfa: true } } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { mfa: true } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ok: 1 } })));
    render(<StepUpProvider><p>app</p></StepUpProvider>);
    let pending;
    await act(async () => { pending = apiClient.put("/cms/modules/states", {}); });
    const password = await screen.findByLabelText(/^Password/);
    const code = screen.getByLabelText(/Authenticator code/);
    code.focus();
    fireEvent.change(code, { target: { value: "1" } });
    expect(document.activeElement).toBe(code);
    fireEvent.change(code, { target: { value: "123456" } });
    password.focus();
    fireEvent.change(password, { target: { value: "secret-password" } });
    expect(document.activeElement).toBe(password);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    expect((await pending).data.ok).toBe(1);
  });
});
