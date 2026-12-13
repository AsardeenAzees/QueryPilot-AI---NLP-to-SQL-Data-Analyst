import { afterEach, expect, it, vi } from "vitest";
import { executeReadOnlyQuery } from "@/lib/db/neon";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
function setup(fields: {name:string;dataTypeID:number}[],rows:string[][]) {
  vi.stubEnv("DATABASE_URL","postgresql://fixture:fixture@unit.invalid/fixture");
  const transport = vi.fn(async (_url:unknown, options:RequestInit) => {
    expect(new Headers(options.headers).get("Neon-Batch-Read-Only")).toBe("true");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const {queries} = JSON.parse(String(options.body));
    expect(queries).toHaveLength(2);
    expect(queries[0].query).toContain("'statement_timeout','5000',true");
    return Response.json({results:[{fields:[],rows:[]},{fields,rows}]});
  });
  vi.stubGlobal("fetch",transport);
  return transport;
}
it("uses the installed Neon driver's read-only batch and retains scalar types", async () => {
  const transport = setup([{name:"total",dataTypeID:20},{name:"score",dataTypeID:23}],[["9007199254740993","0"]]);
  const result = await executeReadOnlyQuery("SELECT total, score FROM fixture");
  expect(result.rows).toEqual([{total:"9007199254740993",score:0}]);
  expect(transport).toHaveBeenCalledOnce();
});
it("retains columns on empty results and rejects ambiguous result keys", async () => {
  const fields = [{name:"name",dataTypeID:25}];
  setup(fields,[]);
  expect((await executeReadOnlyQuery("SELECT name FROM fixture")).columns).toEqual(["name"]);
  setup([...fields,...fields],[["a","b"]]);
  await expect(executeReadOnlyQuery("SELECT name, name FROM fixture")).rejects.toThrow("Duplicate result");
});
