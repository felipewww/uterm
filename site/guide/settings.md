# Settings and keys

## Keyboard

| Action | Linux | macOS |
|---|---|---|
| Record voice | <span class="kbd">Ctrl</span> <span class="kbd">Shift</span> <span class="kbd">Space</span> | <span class="kbd">⌘</span> <span class="kbd">⇧</span> <span class="kbd">Space</span> |
| Send the reviewed text | <span class="kbd">Ctrl</span> <span class="kbd">Enter</span> | <span class="kbd">⌘</span> <span class="kbd">Enter</span> |

Sending works from anywhere in the window.

## Settings panes

- **Voice → Output:** the speech engine and voice. **Input:** the transcription engine and microphone. **Behavior:** the voice modes.
- **Colors:** the light of each box (Agents, Diagrams, Databases), the open session and the activity panel.
- **General, English coach, Usage, System.**

## API keys

OpenAI and Gemini keys are typed in Settings → Voice and stored encrypted by the OS (Keychain, keyring). They never go to the database, the logs or the agents. Costs shown are estimates; your provider's dashboard has the real bill.

## Optional: Chatterbox server

More natural voices and voice cloning, run by you in Docker (about 6 GB of RAM on CPU, or an NVIDIA GPU):

```bash
docker compose up -d tts          # http://127.0.0.1:18090
./scripts/tts-gpu.sh              # GPU flavour (--cpu to go back); ./scripts/stop.sh to stop
```

Then choose **Chatterbox server** in Settings → Voice → Output and enter the URL. On a Mac it runs on CPU only and can be slow.
