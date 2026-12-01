# Getting started

Run the Windows x64 installer available from your build or private Actions artifacts. The installer runs per user and bundles Electron and the llama.cpp CPU runtime. It is unsigned, so Windows may show an unknown publisher or a SmartScreen warning. Use an installer from a source you trust and follow Windows and organizational security guidance.

1. Start LocalLLM and review the reported available storage.
2. Pick an existing folder and confirm it. LocalLLM creates `LocalLLM Models` under that folder. Aim for the size of your GGUF plus at least 128 MiB of free space.
3. Copy a local GGUF into the library or register its existing location. The optional starter download connects to Hugging Face and uses approximately 105 MB of network transfer before verification.
4. Select the model and run the inference test. A successful test takes you to local chat.

You can finish without a model and import one later. Local inference with an imported model uses the bundled runtime and connects to it over loopback.
