# Napkin — recurring gotchas

- Node 26 has no corepack; pnpm is installed globally via `npm i -g pnpm@10`.
- In this shell `node -e` is rewritten to bun. Run Node scripts from a file: `$(command -v node) script.mjs`.
- typescript-eslint 8.x supports TS `<6.1.0`; keep `typescript` pinned `~6.0.x` until it supports TS 7.
- agy workers cannot run shell commands: they never run tests or `pnpm install`. Always run the gates yourself after a worker.
- agy capacity is often 1 slot (low free RAM); other sessions may hold it. Use `--queue-timeout 540`.
- Parallel slices each append to `packages/core/src/index.ts`: expect a trivial union conflict on merge.
