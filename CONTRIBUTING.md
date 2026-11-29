# Contributing

Issues and pull requests are welcome.

## Set up

```sh
git clone https://github.com/MatteoEleouet/paseo-orchestrator
cd paseo-orchestrator
npm install
paseo plugin install "$(pwd)"
```

After a change:

```sh
npm run typecheck
npm test
paseo plugin reload orchestrator
```

The CI runs the type check and the tests on Linux and Windows for every pull request.

## Layout

| Path | Runs in | Holds |
|---|---|---|
| `index.client.tsx`, `client/` | the Paseo app (desktop, web, mobile) | composer controls, team editor, run card, panel, settings, translations (`client/messages.ts`) |
| `index.server.ts`, `server/` | a daemon subprocess | the engine (`engine.ts`), role resolution (`roles.ts`), composer hooks (`composer.ts`), run history (`store.ts`), git, prompts, server messages (`text.ts`) |
| `shared/` | both | zod contracts and plain helpers |

Client code uses React Native primitives only (no DOM), and takes every color from the theme.

## Rules of thumb

- Tests go with real logic: role resolution, plan and verdict parsing, scheduling, history loading. `npm test` runs them.
- A text people read lives in `client/messages.ts` (app) or `server/text.ts` (daemon), in English and French. Prompts for agents stay in English.
- Commit messages and code are in English.
