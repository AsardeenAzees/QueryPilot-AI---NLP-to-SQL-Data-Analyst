import { DurableObject } from "cloudflare:workers";
export { default } from "vinext/server/fetch-handler";

const day = 86_400_000;

// One object per visitor. Transactions serialize simultaneous requests.
export class QuestionLimit extends DurableObject {
  async consume(limit: number) {
    return this.ctx.storage.transaction(async tx => {
      const reset = (Math.floor(Date.now() / day) + 1) * day;
      const previous = await tx.get<{ reset: number; count: number }>("window");
      const count = previous?.reset === reset ? previous.count : 0;
      if (count >= limit) return { success: false, remaining: 0, reset, limit };
      await tx.put("window", { reset, count: count + 1 });
      if (!count) await tx.setAlarm(reset);
      return { success: true, remaining: limit - count - 1, reset, limit };
    });
  }

  async alarm() {
    await this.ctx.storage.transaction(async tx => {
      const current = await tx.get<{ reset: number }>("window");
      if (current && current.reset <= Date.now()) await tx.delete("window");
    });
  }
}
