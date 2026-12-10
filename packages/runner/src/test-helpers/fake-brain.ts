import type {
  BrainCall,
  BrainCallInfo,
  BrainCallWithSignal,
  BrainExit,
  BrainResponse,
  BrainResult,
} from "../assistant/turn.ts";

type ScriptEntry = {
  when?: string;
  answer?: object | string;
  hold?: Promise<void>;
  hang?: true;
  times?: number | "always";
  exit?: BrainExit;
  call?: BrainCallInfo;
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
    chat: (call: BrainCallWithSignal): BrainResponse | Promise<BrainResponse> => {
      calls.push({
        chatId: call.chatId,
        agent: call.agent,
        model: call.model,
        tools: call.tools,
        schema: call.schema,
        text: call.text,
        parts: call.parts,
      });
      const newestHeading = "\n## Newest message, written by the person\n";
      const newestStart = call.text.lastIndexOf(newestHeading);
      const matchText = newestStart === -1 ? call.text : call.text.slice(newestStart + newestHeading.length);
      const index = remaining.findIndex(
        (entry) => entry.when === undefined || matchText.includes(entry.when),
      );
      const entry = remaining[index];
      if (!entry) throw new Error("No matching fake brain answer");
      if (entry.times !== "always") {
        entry.times -= 1;
        if (entry.times <= 0) remaining.splice(index, 1);
      }
      const answer =
        entry.answer === undefined
          ? ""
          : typeof entry.answer === "string"
            ? entry.answer
            : JSON.stringify(entry.answer);
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      if (entry.hang) {
        return new Promise<BrainResult>((resolve) => {
          const finish = () => {
            concurrent -= 1;
            resolve({ exit: "interrupted", text: "" });
          };
          if (call.signal?.aborted) {
            finish();
            return;
          }
          call.signal?.addEventListener("abort", finish, { once: true });
        });
      }
      if (entry.hold) {
        return new Promise<BrainResponse>((resolve) => {
          let settled = false;
          const done = (value: BrainResponse) => {
            if (settled) return;
            settled = true;
            call.signal?.removeEventListener("abort", onAbort);
            concurrent -= 1;
            resolve(value);
          };
          const onAbort = () => done({ exit: "interrupted", text: "" });
          if (call.signal?.aborted) {
            onAbort();
            return;
          }
          call.signal?.addEventListener("abort", onAbort, { once: true });
          void entry.hold?.then(() => {
            if (entry.exit !== undefined || entry.call !== undefined) {
              done({
                exit: entry.exit ?? "ok",
                text: answer,
                ...(entry.call ? { call: entry.call } : {}),
              });
            } else {
              done(answer);
            }
          });
        });
      }
      concurrent -= 1;
      if (entry.exit !== undefined || entry.call !== undefined) {
        return {
          exit: entry.exit ?? "ok",
          text: answer,
          ...(entry.call ? { call: entry.call } : {}),
        };
      }
      return answer;
    },
  };
}
