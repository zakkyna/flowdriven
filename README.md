# FlowDriven

FlowDriven is an open-source app that turns your routine into a step-by-step AI workflow, runs it on the AI agent you choose, and checks every step. It is the foreman over your agents, not a new assistant or an account connector.

V1 is an open-source desktop app for macOS. Until a signed download is available, it runs from a checkout.

## Requirements

- macOS
- Node 24.14.0 or later
- pnpm 10.9.0
- For real runs, Claude Code or Codex signed in through its own flow. The browser preview needs no agent.

## Quickstart

Install the locked dependencies:

```sh
pnpm install --frozen-lockfile
```

Then choose one:

- `pnpm dev:web` opens the screens in a browser with sample data.
- `pnpm start` builds and opens the desktop app.

## Safety

AI agents send what they read and write to their makers under the makers' terms. Check those terms, especially for subscription sign-ins and flows that run while you are away. Pasted passwords go to the AI agent. A hostile program on this Mac can change FlowDriven's data. Always allow lets this flow repeat a change at one fixed place; a flow that reads email or web pages can read text written by someone else.

FlowDriven decides what an agent may do and checks results, but cannot tell whether an allowed action was a good idea. Secrets inside your own files that an agent reads can reach its maker. A flow you confirm can run commands on this Mac inside the limits it lists, so read those limits before you confirm.

FlowDriven sends nothing of its own. The only network action it starts is an agent's official installer, and Set up runs it only after you choose Set up. Until FlowDriven has checked Codex, a Codex step may read files outside the folders a flow names.

## The gate

Before reporting a change as done, run:

```sh
pnpm format
pnpm check
```

## Where to go next

- [Contributing by hand](CONTRIBUTING.md)
- [Rules for AI agents](AGENTS.md)
- [Design set](docs/design/README.md)
- [Translating FlowDriven](docs/translating.md)

## Licences

The app is AGPL-3.0. The SDK, flow format and adapter kit are MIT.
