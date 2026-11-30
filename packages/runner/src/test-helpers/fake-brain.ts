import type { BrainCall } from "../assistant/turn.ts";

type ScriptEntry = {
  when?: string;
  answer: object | string;
  hold?: Promise<void>;
  times?: number | "always";
};

export function createFakeBrain(script: ScriptEntry[]) {
  const remaining = script.map((entry) => ({ ...entry, times: entry.times ?? 1 }));
  const calls: BrainCall[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  return {
    calls,
    get maxConcurrent() {
      return maxConcurrent;
    },
    chat: (call: BrainCall): string | Promise<string> => {
      calls.push(call);
      const index = remaining.findIndex(
        (entry) => entry.when === undefined || call.text.includes(entry.when),
      );
      const entry = remaining[index];
      if (!entry) throw new Error("No matching fake brain answer");
      if (entry.times !== "always") {
        entry.times -= 1;
        if (entry.times <= 0) remaining.splice(index, 1);
      }
      const answer = typeof entry.answer === "string" ? entry.answer : JSON.stringify(entry.answer);
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      if (entry.hold)
        return entry.hold
          .then(() => answer)
          .finally(() => {
            concurrent -= 1;
          });
      concurrent -= 1;
      return answer;
    },
  };
}
