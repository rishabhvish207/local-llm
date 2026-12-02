# LocalLLM

LocalLLM is a Windows desktop application for running local AI models. The project is in active development.

The Windows package includes the llama.cpp CPU runtime. First-run setup measures free space, lets you choose a model library, and tests a GGUF with real inference. The model library supports managed copies, external references, and Hugging Face discovery with verified downloads. Local chat streams Markdown, retains partial replies when stopped, and displays reasoning supplied by compatible models. SQLite stores settings, model registrations, chat history, and profiles. Use Temporary chat for a conversation that stays in memory.

The current package is unsigned. Windows may identify its publisher as unknown or display a SmartScreen warning.

Workspace settings include global and per-model generation options. Local tools support attaching UTF-8 text, Word document text, and PNG images, editing in chat branches, exporting conversations, measuring CPU inference, and backing up selected workspace records. PNG input requires a compatible vision GGUF and its matching projector. Installed Windows desktop speech engines can read replies aloud and transcribe short recordings locally.

## Build on Windows x64

Use Node.js 22.12 or later and PowerShell. The build downloads dependencies and verifies the pinned llama.cpp archive against the SHA-256 published by its maintainers.

```powershell
npm ci
powershell.exe -NoProfile -File scripts/fetch-runtime.ps1
npm run typecheck
npm run package:win
npm run test:desktop
```

The per-user NSIS installer and unpacked test executable are written to `release/`. To start chatting, import an existing compatible GGUF or request the optional 105 MB starter model from within the app. For the installed-app inference test, download the starter into the development cache and run the per-user installer test.

```powershell
powershell.exe -NoProfile -File scripts/fetch-test-model.ps1
powershell.exe -NoProfile -File scripts/test-installed.ps1 -WithModel
```

Add `-WithDownload` to exercise a live download, cancellation, retry, and checksum verification in the actual installer. Add `-WithCatalog` to test live search and an additional small GGUF variant. `-WithVoice` exercises an installed Windows desktop voice. `-WithDictation` uses an installed English recognizer and feeds a generated waveform through Chromium’s test audio input. Add `-WithResearch` alongside `-WithModel` to test a live Wikipedia query, citation persistence, and local inference after the test blocks Wikipedia. See [getting started](docs/GETTING_STARTED.md) for the installed workflow.

See [third-party notices](docs/THIRD_PARTY_NOTICES.md) for details about the bundled runtime.
