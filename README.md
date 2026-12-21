# FlowDriven

FlowDriven turns work you repeat on your computer into a step-by-step AI workflow, runs it on the AI agent you already use, and checks every step.

Think of it as a foreman for your AI agents, not a new assistant. You describe a job in a chat. FlowDriven writes it down as a flow: named steps, what the flow needs from you, which folders it may touch, and where the result goes. Then it runs the flow one step at a time on your agent. It asks you before anything that changes your files, and it counts a step as done only when a check the agent does not control passes.

**Status:** version 1, for macOS, for early testers. There is no signed download yet, so you run it from a copy of this repository. Flows run on Claude Code or Codex.

## What you can do with it

- **Make a flow by chatting.** Write something like "list the files in my Downloads folder into a note called list.md". The chat asks for what it still needs, shows the flow it wrote, and keeps it when you click Save.
- **Run it and stay in charge.** Each step shows what it is doing. When a step wants to write a file or run a command, a card tells you what and where. You choose Approve, Always allow for this flow, or Reject.
- **See what happened.** Activity lists every run. A run's page shows each step, what it changed and the check that proved it.
- **Improve a flow.** Ask in the chat, for example "also add the file sizes". You see the change before it is saved.
- **Use it in your language.** English and Indonesian are included. [docs/translating.md](docs/translating.md) explains how to add another.

## How it keeps you in control

- One rule decides what runs on its own: an action that only reads and sends nothing out may run; every other action asks you first, unless you said Always allow for this flow. A flow's page lists what it does on its own, and Ask me first takes that back.
- A flow may touch only the folders it names. You see those folders before you save it.
- A step counts as done only when a check outside the agent passes, such as "the file exists and is not empty", or when you confirm the result yourself.
- Your chats, flows and history stay on your Mac. FlowDriven sends no usage data. Your agent still sends what it reads to its maker, as it always does.

These are design goals, backed by automated tests. They do not mean nothing can go wrong. Read [Safety](#safety) before you use FlowDriven for real work.

## Requirements

- A Mac
- Node 24.14.0 or later, from nodejs.org
- pnpm 10.9.0
- Git
- To run flows for real: Claude Code or Codex, installed and signed in with your own account. The browser preview needs no agent.

## Quickstart

Open Terminal and run these one at a time.

Install pnpm 10.9.0 once, if you do not have it yet:

```sh
npm install -g pnpm@10.9.0
```

Get FlowDriven and install the locked dependencies:

```sh
git clone https://github.com/zakkyna/flowdriven.git
cd flowdriven
pnpm install --frozen-lockfile
```

Then choose one:

- `pnpm start` builds and opens the desktop app. The first launch walks you through choosing your agent.
- `pnpm dev:web` opens the screens in a browser with sample data. Nothing real runs, so it is a safe way to look around.

## Safety

AI agents send what they read and write to their makers under the makers' terms. Check those terms, especially for subscription sign-ins and flows that run while you are away. Pasted passwords go to the AI agent. A hostile program on this Mac can change FlowDriven's data. Always allow lets this flow repeat a change at one fixed place; a flow that reads email or web pages can read text written by someone else.

FlowDriven decides what an agent may do and checks results, but cannot tell whether an allowed action was a good idea. Secrets inside your own files that an agent reads can reach its maker. A flow you confirm can run commands on this Mac inside the limits it lists, so read those limits before you confirm.

On Claude Code, a flow asks you before it writes a file, unless you let that flow do it on its own. Codex cannot stop to ask, so there you have to allow it first, for one flow and one folder at a time. Codex can then also change or delete files in that folder. If it deletes one, FlowDriven stops the run and names the file, but cannot bring it back. It does not notice this when a command you allowed deletes a file, or when you change a file while Codex is still working on it.

FlowDriven sends nothing of its own. The only network action it starts is an agent's official installer, and Set up runs it only after you choose Set up. Until FlowDriven has checked Codex, a Codex step may read files outside the folders a flow names.

## For contributors

Contributions by hand and with an AI agent are both welcome. People follow [CONTRIBUTING.md](CONTRIBUTING.md); AI agents follow [AGENTS.md](AGENTS.md). Whoever opens a pull request is responsible for it.

How work is done here:

1. **Prototype first.** A change to what a person sees starts in the clickable prototype, and the owner approves it before it is built.
2. **Spec and test cases.** Each journey has a flow spec and test cases in [docs/design/](docs/design/README.md).
3. **Test first.** Write the failing test, see it fail, then write the code.
4. **One task per pull request**, opened as a draft, with an English commit message.

Where things live:

- `apps/desktop/`: the Electron app. Main process and preload in `apps/desktop/electron/`, React screens in `apps/desktop/src/`.
- `packages/runner/`: the engine, the agent adapters and the safety core.
- `packages/contracts/`: the runner API contract and read models.
- `packages/fixtures/`: sample data used by tests and the browser preview.
- `packages/sdk/`: the flow SDK.
- `tools/checks/`: the local check scripts and the list of allowed packages.
- `docs/design/`: what the app must do, how it stays safe, and the build order.

Good places to start: the reading order in [docs/design/README.md](docs/design/README.md), an open task in [docs/design/build-order.md](docs/design/build-order.md), or a new language through [docs/translating.md](docs/translating.md).

Changes to the runner, approvals, sandbox limits, flow hashing or signature checks need one independent security review before they merge. To report a security problem, contact the maintainer privately, never in a public issue.

## The gate

Before reporting a change as done, run:

```sh
pnpm format
pnpm check
```

`pnpm check` runs the linter, the type check, every test, a scan for hidden characters and a check of the dependencies. It must pass. You can also run the parts on their own, such as `pnpm test` or `pnpm typecheck`.

## Where to go next

- [Contributing by hand](CONTRIBUTING.md)
- [Rules for AI agents](AGENTS.md)
- [Design set](docs/design/README.md)
- [Translating FlowDriven](docs/translating.md)

## Licences

FlowDriven is open source under the [MIT License](LICENSE): the app, the SDK, the flow format and the adapter kit.
