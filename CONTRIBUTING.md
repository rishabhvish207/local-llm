# Contributing

Build on Windows x64 with Node.js 22.12 or later using the commands in [README.md](README.md). Keep user data, model weights, build output and credentials outside Git.

Run `npm run typecheck`, `npm run package:win`, and `npm run test:desktop` for shell changes. Run `powershell.exe -NoProfile -File scripts/test-installed.ps1 -WithModel` for changes to inference, setup, or import. The installed workflow uses a fresh application profile and a real GGUF, with native dialog choices supplied by the test. CI builds and launches the desktop package without downloading model weights.
