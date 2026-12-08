# Third-party software and models

uTerm is MIT-licensed (see `LICENSE`). It builds on, and runs in containers, the following projects; each keeps its own license.

| Project | Used for | License |
|---|---|---|
| [Electron](https://www.electronjs.org/), [Vue 3](https://vuejs.org/), [Vite](https://vitejs.dev/) | Desktop shell and UI | MIT |
| [xterm.js](https://xtermjs.org/), [node-pty](https://github.com/microsoft/node-pty) | Embedded terminals | MIT |
| [tunnel-client](https://github.com/openai/tunnel-client) by OpenAI | Shipped in the app; connects ChatGPT to uTerm when you turn it on | Apache-2.0 |
| [zod](https://zod.dev/) | Input validation | MIT |
| [transformers.js](https://github.com/huggingface/transformers.js) and [ONNX Runtime](https://onnxruntime.ai/) | Whisper speech-to-text inside the app | Apache-2.0 / MIT |
| OpenAI Whisper model (ONNX conversion `onnx-community/whisper-base`) | Local speech-to-text model | MIT / Apache-2.0 (check the model card before redistributing) |
| [Chatterbox / Chatterbox Turbo](https://github.com/resemble-ai/chatterbox) by Resemble AI | Local text-to-speech and voice cloning | MIT (output carries Resemble's Perth watermark) |
| [FastAPI](https://fastapi.tiangolo.com/), [PyTorch](https://pytorch.org/) | TTS service | MIT / BSD-3 |

## Sounds
The "needs you" notification is synthesised by the app (`desktop/src/renderer/chime.ts`). The "done" sound and the recording cue are short sound effects from [Freesound](https://freesound.org) released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (no attribution required; credited here anyway):
- `desktop/src/renderer/assets/sounds/done.mp3`: "WaterDrop" by [NoisyRedFox](https://freesound.org/people/NoisyRedFox/sounds/868240/).
- `desktop/src/renderer/assets/sounds/recording-cue.mp3`: "Message Notification 4" by [AnthonyRox](https://freesound.org/people/AnthonyRox/sounds/740423/).

The full dependency list, with exact versions, is in `desktop/package-lock.json` and `services/*/requirements.txt`.
Model weights are downloaded at setup time from their publishers and are not part of this repository; check their licenses before
redistributing them.

## Trademarks
Claude and Claude Code are trademarks of Anthropic. Codex and OpenAI are trademarks of OpenAI. Kiro is a product of Amazon Web
Services. Gemini is a trademark of Google. uTerm is an independent project and is **not affiliated with, endorsed by, or sponsored
by** any of them; these names are used only to say which tools it works with.
