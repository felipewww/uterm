# Privacy and security

- **No telemetry.**
- Ports bind to `127.0.0.1`. Recordings stay in memory.
- API keys are stored encrypted by the OS keyring, never in the database, the logs or the agents.
- Cloud features (cloud voices, cost estimate, English coach) are opt-in.
- Meeting recordings, screenshots and transcripts stay on your computer (a meeting you mark with **Sync** is also copied to your shared folder, never to the cloud). Agents have no access to meetings.
- [ChatGPT access](./chatgpt) is off until you turn it on; what it reads from the projects you tick goes to OpenAI.
- Database passwords live in the same encrypted store; the window never sees them.

What leaves your machine, and how to report a vulnerability: [SECURITY.md](https://github.com/felipewww/uterm/blob/main/SECURITY.md).
