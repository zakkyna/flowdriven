import type { Requirement, Value } from "@flowdriven/sdk";
import type { Routed } from "./router/types.ts";
import type { ExitClass, RiskyAction } from "./states.ts";
import type { ModelUsage } from "./storage.ts";
export type LimitWindow = { utilization?: number; resetsAt?: number; status?: string };
export type HeldCall = {
  outsideFlow?: true;
  requirementId: string;
  tool: string;
  // Exact tool key used for grant lookup, which can differ from the call's tool name.
  grantTool?: string;
  input: Value;
  digest: string;
  action?: RiskyAction;
  effect?: import("./rules/effects.ts").Effect;
  touchId?: string;
  place?: NonNullable<import("@flowdriven/sdk").Touch["place"]>;
  placeFromTouch?: true;
  fixedPlace?: boolean;
};
export type RateLimit = {
  status: string;
  type?: string;
  utilization?: number;
  resetsAt?: number;
  windows: { five_hour?: LimitWindow; seven_day?: LimitWindow };
};
export type CallInfo = {
  models: ModelUsage[];
  turns: number;
  costUsd?: number;
  wallMs: number;
  limits: RateLimit[];
};
export class HarnessCallError extends Error {
  exit: ExitClass;
  call?: CallInfo;
  constructor(message: string, exit: ExitClass, call?: CallInfo) {
    super(message);
    this.exit = exit;
    this.call = call;
  }
}
export type StepEvent = {
  tool: string;
  input: Value;
  resultDigest: string;
  error?: string;
};
export type StepRequest = {
  model?: string;
  pickTools?: string[];
  runId: string;
  stepId: string;
  itemKey: string;
  attempt: number;
  replan: boolean;
  kind: "worker" | "agent" | "skill";
  title: string;
  instructions: string;
  uses: string[];
  project: string;
  requirements: Requirement[];
  routes?: Routed[];
  approvedCalls?: { tool: string; input: Value; outsideFlow?: true }[];
  madeCalls?: { tool: string; input: Value; outsideFlow?: true; result?: "ok" | "failed" }[];
  rejectedCalls?: { tool: string; digest: string }[];
  anotherWay?: { text: string };
  notes?: { id: string; text: string; outside: boolean }[];
  takesOutside?: boolean;
  onOutside?: () => void;
  madeFiles?: Map<string, string>; // Files this step made, with their stamp when it last wrote them.
  onDeleted?: (file: { path: string; name: string }) => void;
  onEvent?: (event: StepEvent) => void;
  effort?: "low" | "medium" | "high";
  skill?: string;
  outputs: { id: string; type: string }[];
  lastFailure?: string;
  pauseLimit?: () => () => void;
  onStart?: (pid: number) => void;
  maxDurationMs: number;
  signal: AbortSignal;
};
export type StepResult = {
  exit: ExitClass;
  text: string;
  outputs: Record<string, Value>;
  workFolder?: string;
  site?: string;
  block?: string;
  cause?: import("./storage.ts").RunRow["cause"];
  noteLine?: import("./storage.ts").StepRow["noteLine"];
  noRetry?: string;
  hold?: HeldCall;
  outside?: boolean;
  call?: CallInfo;
};
export type ReplanRequest = {
  runId: string;
  stepId: string;
  itemKey: string;
  instructions: string;
  failures: string[];
  signal: AbortSignal;
};
export type JudgeRequest = {
  model?: string;
  runId: string;
  stepId: string;
  itemKey?: string;
  pauseLimit?: () => () => void;
  onStart?: (pid: number) => void;
  rubric: string;
  output: string;
  signal: AbortSignal;
};
export type JudgeResult = {
  verdict: "passed" | "failed";
  reasons: string;
  evidence: string;
  call?: CallInfo;
};
export type ProbeRequest = { runId: string; stepId: string; tool: string; args: Record<string, Value> };
export type ProbeResult = { ok: boolean; detail: string };
export type ChatRequest = {
  chatId: string;
  messageId: string;
  attempt: number;
  model: string;
  schema: object;
  prompt: string;
  signal: AbortSignal;
  onStart?: (pid: number) => void;
  onWait?: () => void;
  onAdmitted?: () => void;
  deferSlotRelease?: (release: () => void) => void;
  canCall?: () => boolean;
};
export type ChatResult = {
  noCall?: true;
  exit: ExitClass;
  text: string;
  structured?: unknown;
  call?: CallInfo;
};
export interface HarnessAdapter {
  readonly id: string;
  readonly name: string;
  stop?(): void;
  runStep(req: StepRequest): Promise<StepResult>;
  replan(req: ReplanRequest): Promise<{ instructions: string } | undefined>;
  judge(req: JudgeRequest): Promise<JudgeResult>;
  probe(req: ProbeRequest): Promise<ProbeResult>;
  chat?(req: ChatRequest): Promise<ChatResult>;
}

export interface AgentAdapter extends HarnessAdapter {
  readonly maker: string;
  readonly catalog: import("./agents/catalog.ts").CatalogEntry;
  detect(): Promise<import("./agents/registry.ts").Detection>;
  signInStatus(): Promise<Pick<import("./agents/registry.ts").Detection, "state" | "billing" | "problem">>;
}
