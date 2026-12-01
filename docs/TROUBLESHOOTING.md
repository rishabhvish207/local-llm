# Troubleshooting

- **Model storage unavailable.** Reconnect the drive at the recorded Windows path. If the library marker has changed, recover the original marker and its matching library together.
- **Library move interrupted.** Reconnect the original and destination drives, then choose **Resume library move**. The journal preserves the active library and records whether copying or cleanup is pending.
- **CPU runtime missing.** Use the Windows x64 installer to reinstall the application. The installer includes the CPU executable and its DLLs.
- **Model fails to load.** Verify that the file is a complete GGUF supported by llama.cpp. Try the starter model or free more RAM before loading a larger model.
- **Download stopped or checksum failed.** Check the connection to Hugging Face and retry. The pinned checksum is checked before the file is registered.
- **`app.asar` locked during a build.** Close the corresponding unpacked LocalLLM executable before rebuilding. Make sure any test runner releases its own app and helper processes.
