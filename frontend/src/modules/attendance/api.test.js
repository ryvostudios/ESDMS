import { afterEach, expect, test, vi } from "vitest";
import { attendanceApi } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

test("correction evidence uploads preserve the multipart file body", async () => {
  const send = vi.fn(async () => Response.json({ success: true, data: { id: "file" } }));
  vi.stubGlobal("fetch", send);
  const body = new FormData();
  body.append("file", new File(["sample"], "evidence.png", { type: "image/png" }));
  await attendanceApi.addEvidence("request", body);
  const [path, options] = send.mock.calls[0];
  expect(path).toMatch(/\/attendance\/corrections\/request\/evidence$/);
  expect(options.body).toBe(body);
  expect(options.headers).not.toHaveProperty("Content-Type");
});
