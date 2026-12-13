import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/overview/route";
import { executeReadOnlyQuery } from "@/lib/db/neon";
vi.mock("@/lib/db/neon");
it("keeps infrastructure failures out of the overview cache", async () => {
  vi.mocked(executeReadOnlyQuery).mockRejectedValueOnce(new Error("private diagnostic"));
  const response = await GET();
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({code:"DATA_UNAVAILABLE"});
});
it("returns dataset counts and coverage on successful overview", async () => {
  const stats = {matches:"0",deliveries:"0",players:"0",seasons:null};
  vi.mocked(executeReadOnlyQuery).mockResolvedValueOnce({rows:[stats],columns:Object.keys(stats),executionTimeMs:1});
  const response = await GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(stats);
});
