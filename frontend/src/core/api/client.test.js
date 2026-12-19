import { describe, test, expect, vi, afterEach } from "vitest";
import { apiClient } from "./client.js";

afterEach(() => vi.unstubAllGlobals());

describe("apiClient", () => {
  test("sends a FormData body as multipart even without isForm", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: {} }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const form = new FormData();
    form.append("file", new Blob(["x"]), "a.xlsx");
    await apiClient.post("/leave/opening-balances/import", form);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.body).toBe(form);
    expect(init.headers["Content-Type"]).toBeUndefined();
  });

  test("still JSON-encodes plain objects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: {} }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await apiClient.post("/x", { a: 1 });
    expect(fetchMock.mock.calls[0][1].body).toBe('{"a":1}');
    expect(fetchMock.mock.calls[0][1].headers["Content-Type"]).toBe("application/json");
  });
});
