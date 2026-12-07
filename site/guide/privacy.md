# Privacy and security

- **No telemetry.**
- Ports bind to `127.0.0.1`. Recordings stay in memory.
- API keys are stored encrypted by the OS keyring, never in the database, the logs or the agents.
- Cloud features (cloud voices, cost estimate, English coach) are opt-in.
- Meeting recordings, screenshots and transcripts stay on your computer; an agent reads a meeting only after you allow it.
- Database passwords live in the same encrypted store; the window never sees them.

What leaves your machine, and how to report a vulnerability: [SECURITY.md](https://github.com/felipewww/uterm/blob/main/SECURITY.md).
