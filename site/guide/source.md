# Run from source

Needs Node.js 22 or newer and `build-essential` (for node-pty). No Docker.

```bash
git clone https://github.com/felipewww/uterm.git
cd uterm
./scripts/setup.sh    # checks prerequisites, installs dependencies and the agent hooks
./scripts/dev.sh      # starts the app; same data and engines as the installed one
```

- Diagnostics: `./scripts/doctor.sh`.
- If Electron aborts with a SUID-sandbox error, `dev.sh` falls back to `--no-sandbox` and prints the manual fix.
- On Wayland, `dev.sh` runs through XWayland so the window icon shows.

## Checks

```bash
cd desktop && npm run typecheck && npm run lint && npm run test
```

`desktop/` is the Electron app (Vue 3 + TypeScript), `services/tts` the optional voice server, `hooks/` the agent hook forwarder. To add an agent, implement `AgentAdapter` in `desktop/src/main/agents`. See [CONTRIBUTING](https://github.com/felipewww/uterm/blob/main/CONTRIBUTING.md) and the [architecture notes](https://github.com/felipewww/uterm/blob/main/docs/architecture.md).
