# Settings and keys

## Keyboard

| Action | Linux | macOS |
|---|---|---|
| Record voice | <span class="kbd">Ctrl</span> <span class="kbd">Shift</span> <span class="kbd">Space</span> | <span class="kbd">⌘</span> <span class="kbd">⇧</span> <span class="kbd">Space</span> |
| Send the reviewed text | <span class="kbd">Ctrl</span> <span class="kbd">Enter</span> | <span class="kbd">⌘</span> <span class="kbd">Enter</span> |

Sending works from anywhere in the window.

## Settings panes

**Settings** (the gear in the bar at the edge) holds what belongs to the whole system:

- **General:** the theme and the volume of every sound.
- **Colors:** the light of each box (Agents, Diagrams, Databases), the open session and the activity panel.
- **MCP:** the servers your agents can use, and the ChatGPT access.
- **Usage** (estimated cloud spend) and **System** (the local database).

Each module keeps its own settings in its own place:

- **Agents settings** (the gear in the Agents list; the STT and TTS marks in the bar open it too). **General:** the terminal background, the terminal app for "Open in system terminal", the sounds when an agent needs you or finishes, and the default agent. **Voice → Output:** the speech engine and voice. **Input:** the transcription engine and microphone. **Behavior:** the voice modes. **English coach**, and **Status** of speech and of each agent's integration.
- **Meetings settings:** storage, shortcuts, the start and stop sound, the forgotten-recording alarm and clip quality.

## API keys

OpenAI and Gemini keys are typed in Agents settings → Voice and stored encrypted by the OS (Keychain, keyring). They never go to the database, the logs or the agents. Costs shown are estimates; your provider's dashboard has the real bill.

## Optional: Chatterbox server

More natural voices and voice cloning, run by you in Docker (about 6 GB of RAM on CPU, or an NVIDIA GPU):

```bash
docker compose up -d tts          # http://127.0.0.1:18090
./scripts/tts-gpu.sh              # GPU flavour (--cpu to go back); ./scripts/stop.sh to stop
```

Then choose **Chatterbox server** in Agents settings → Voice → Output and enter the URL. On a Mac it runs on CPU only and can be slow.
