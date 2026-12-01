# LocalLLM

LocalLLM is a Windows desktop application for running local AI models. The project is in active development.

The Windows package uses a sandboxed Electron renderer, stores workspace settings in SQLite, and includes the llama.cpp CPU runtime. The current package is unsigned. Windows may identify its publisher as unknown or display a SmartScreen warning.

## Build on Windows x64

Use Node.js 22.12 or later and PowerShell. The build downloads dependencies and verifies the pinned llama.cpp archive against the SHA-256 published by its maintainers.

```powershell
npm ci
powershell.exe -NoProfile -File scripts/fetch-runtime.ps1
npm run typecheck
npm run package:win
npm run test:desktop
```

The per-user NSIS installer and unpacked test executable are written to `release/`. Model weights are distributed separately. The optional development model download is about 105 MB.

See [third-party notices](docs/THIRD_PARTY_NOTICES.md) for details about the bundled runtime.
