# LocalLLM

LocalLLM is a Windows desktop application for running local AI models. The project is in active development.

The Windows package includes the llama.cpp CPU runtime. First-run setup measures free space, lets you choose a model library, and tests an imported GGUF with real inference. The model library can keep a managed copy or reference the original file. Local chat streams replies and supports cancellation. Settings and the model inventory persist in SQLite. Chat messages currently live in memory for the session.

The current package is unsigned. Windows may identify its publisher as unknown or display a SmartScreen warning.

## Build on Windows x64

Use Node.js 22.12 or later and PowerShell. The build downloads dependencies and verifies the pinned llama.cpp archive against the SHA-256 published by its maintainers.

```powershell
npm ci
powershell.exe -NoProfile -File scripts/fetch-runtime.ps1
npm run typecheck
npm run package:win
npm run test:desktop
```

The per-user NSIS installer and unpacked test executable are written to `release/`. To start chatting, import an existing compatible GGUF. For the installed-app inference test, download the optional 105 MB development model and run the per-user installer test:

```powershell
powershell.exe -NoProfile -File scripts/fetch-test-model.ps1
powershell.exe -NoProfile -File scripts/test-installed.ps1 -WithModel
```

See [third-party notices](docs/THIRD_PARTY_NOTICES.md) for details about the bundled runtime.
