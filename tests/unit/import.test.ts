import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importFile } from "../../scripts/data/import-file";
import type { DatasetFileConfig } from "@/lib/data/types";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(),"querypilot-import-")); });
afterEach(async () => { await rm(directory,{recursive:true, force:true}); });
async function fixture(csv: string) {
  const file = path.join(directory, "teams.csv");
  await writeFile(file,csv);
  const config: DatasetFileConfig = {table:"teams",path:file,encoding:"utf8",columns:{team_id:["id"],team_name:["name"]},conflictColumns:["team_id"]};
  return config;
}
it.each(["id,name\n", "name\nTeam A\n", "id,name\nbad,Team A\n"])("rejects incomplete or invalid import input", async csv => {
  const insert = vi.fn();
  await expect(importFile(await fixture(csv),insert)).rejects.toThrow();
  expect(insert).not.toHaveBeenCalled();
});
it("propagates write failures and supports replay using the configured conflict key", async () => {
  const file = await fixture("id,name\n1,Team A\n");
  await expect(importFile(file,vi.fn().mockRejectedValue(new Error("offline")))).rejects.toThrow("offline");
  const insert = vi.fn().mockResolvedValue(1);
  expect(await importFile(file,insert)).toBe(1);
  expect(insert).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT ("team_id") DO NOTHING'),[1,"Team A"]);
});
