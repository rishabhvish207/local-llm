# Changelog

## 0.3.0

- Added CPU-only, hybrid, maximum GPU, automatic and advanced execution with CUDA and Vulkan device probes, observed layer placement and safe CPU fallback.
- Added comparable per-mode benchmarks and persistent model preferences with chat and profile precedence.
- Replaced top navigation with a collapsible workspace sidebar, searchable history and keyboard-accessible conversation menus.
- Moved profile creation to an explicit editor, made GGUF variants collapsible, and selected the dictation language automatically.
- Added versioned Windows release packaging, checksum assets and a separate Linux AppImage verification gate.

## 0.2.0 development builds

- Configurable output limits and token-aware context budgeting, with explicit completion states and recoverable partial replies.
- Streaming Markdown, code highlighting and copying, and separate model-provided reasoning.
- Near-black workspace, collapsible history, and a bottom composer with model and profile selection.
- Real model configuration, storage counters, and local CPU benchmark history.
- Bounded text attachments, edit and regenerate as separate branches, and Markdown or JSON conversation export.
- Selective workspace backups with checksum verification and restore preview, plus Windows desktop voice playback.
- Local PNG input with a verified vision model and projector, plus offline Windows desktop dictation into the message draft.
- Optional sampling seeds in workspace defaults and per-model settings.
- Local DOCX body text extraction with a source preview and attachment budget.
- Opt-in Wikipedia source search with previews and citations saved with locally generated chats.
- Workspace recovery after a renderer crash, with saved partial output and a recovery notice.

## 0.1.0 development builds

- Windows x64 per-user NSIS packaging with a bundled llama.cpp CPU build and SQLite workspace settings.
- First-run storage configuration, GGUF import and references, model deletion, and local inference verification.
- Streaming local chat with cancellation and a checksum-verified starter download.
- Live Hugging Face GGUF discovery and download of compatible single-file variants with published checksums.
- GGUF architecture, quantization, and model context metadata when available, plus resumable library relocation with checksum verification.
- SQLite chat history, temporary chats, and reusable AI profiles with JSON import and export.
- Unsigned distribution. Windows may show an unknown publisher or a SmartScreen warning.
