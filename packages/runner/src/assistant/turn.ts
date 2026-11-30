export type BrainCall = {
  chatId: string;
  agent: string;
  model: string;
  tools: string[];
  schema: object;
  text: string;
  parts: { text: string; outside: boolean }[];
};
export type Brain = { chat(call: BrainCall): Promise<string> | string };

type Turn = { call: BrainCall; start: () => BrainCall; complete: (answer: string | undefined) => void };

export function createTurns(brain?: Brain) {
  const queues = new Map<string, Turn[]>();
  const running = new Set<string>();
  let stopped = false;
  async function next(chatId: string): Promise<void> {
    if (stopped || running.has(chatId)) return;
    const turn = queues.get(chatId)?.shift();
    if (!turn) return;
    running.add(chatId);
    const call = turn.start();
    let answer: string | undefined;
    try {
      answer = await brain?.chat(call);
    } catch {
      /* a failed call remains a failed turn */
    }
    if (!stopped) turn.complete(answer);
    running.delete(chatId);
    void next(chatId);
  }
  return {
    stop() {
      stopped = true;
      queues.clear();
    },
    enqueue(turn: Turn) {
      const queue = queues.get(turn.call.chatId) ?? [];
      queue.push(turn);
      queues.set(turn.call.chatId, queue);
      void next(turn.call.chatId);
    },
    state(chatId: string) {
      const queued = queues.get(chatId)?.length ?? 0;
      return {
        state: running.has(chatId) ? ("thinking" as const) : queued ? ("queued" as const) : ("idle" as const),
        queued,
      };
    },
  };
}
