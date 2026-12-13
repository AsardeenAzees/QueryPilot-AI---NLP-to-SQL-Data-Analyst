import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { generateQuery } from "@/lib/ai/gemini";
import model from "@/config/semantic/ipl.json";
import { leaderboardPlan } from "@/lib/query/intent";

const generateContent = vi.hoisted(() => vi.fn());
vi.mock("@google/genai", () => ({GoogleGenAI: class { models = {generateContent}; }}));
beforeEach(() => { generateContent.mockReset(); vi.stubEnv("GEMINI_API_KEY", "test"); });
afterEach(() => vi.unstubAllEnvs());
it.each(["", "{", "{}", '{"chart":1}'])("rejects malformed structured output (%#)", async text => {
  generateContent.mockResolvedValue({text});
  await expect(generateQuery("What?",model)).rejects.toMatchObject({reason:"invalid_response"});
  expect(generateContent).toHaveBeenCalledTimes(1);
});
it.each([["429","busy"],["401","configuration"],["404","configuration"]])("does not retry %s", async (status,reason) => {
  generateContent.mockRejectedValue(new Error(status));
  await expect(generateQuery("What?",model)).rejects.toMatchObject({reason});
  expect(generateContent).toHaveBeenCalledTimes(1);
});
it.each(["503 service unavailable","500","timeout"])("recovers from one %s", async message => {
  generateContent.mockRejectedValueOnce(new Error(message)).mockResolvedValue({text:JSON.stringify(leaderboardPlan("Who hit most 6s?"))});
  expect((await generateQuery("Who?",model)).sql).toContain("ball_by_ball");
  expect(generateContent).toHaveBeenCalledTimes(2);
});
