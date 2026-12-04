# User guide

## Model library

Choose **Copy GGUF into library** to give LocalLLM a separate copy it can manage. Choose **Reference original GGUF** to keep using the file in its existing location. When you remove a model, the confirmation dialog identifies its path and ownership. Removing a managed model deletes its registered file. Removing a reference preserves the original.

Use **Move library** to change the storage location. LocalLLM checks the copied files before switching the model index, then removes the originals it verified. If the move is interrupted, reconnect both locations and choose **Resume library move**. External references keep their original locations.

The starter model is a small CPU demonstration model. It downloads only when requested. If you stop a download, select the download button again to retry. LocalLLM can resume when the host confirms it is serving the same file. Downloads are checked against the pinned SHA-256 before registration.

Use **Find GGUF models** to send a search to Hugging Face. Open a repository’s model card to review its publisher and terms. The app displays available file variants and sizes. It asks before downloading a variant and checks its published SHA-256. Select results or file details display the date of the cached copy when Hugging Face is unavailable.

## Chat and appearance

Select a model, type a message, then choose **Send**. Use **Stop** to cancel an ongoing generation. Open a saved conversation from **Chat history**, or use **Temporary chat** to keep one in memory. Use **Search chats** in the sidebar to search titles and messages. The three-dot menu beside each chat handles rename, pin, export, and delete. Use the keyboard to open a menu, move with the arrow keys, and close it with Escape. Use **Settings** to choose dark, light, or Windows appearance, or reopen the setup tools.

Use Enter to send and Shift+Enter for a new line. The model and profile pickers are in the composer. Assistant replies support Markdown and code copying. A Thinking section appears when the model sends separate reasoning. When the output limit is reached or generation is interrupted, the app keeps the partial reply and offers a follow-up.

Adjust context, maximum output, sampling and CPU threads in **Generation defaults**. Leave **Sampling seed** blank for random sampling. Context and thread changes take effect by reloading the runtime for the next request. The model's supported context can reduce the configured window.

Choose **Auto** for automatic GPU placement with CPU fallback, **Hybrid CPU + GPU** to keep some layers on each processor, **Maximum GPU** to offload as much as fits safely, or **CPU Only** to disable accelerator use. **Advanced** adds CUDA or Vulkan selection, a manual layer limit, and a VRAM reserve. Chat reports the backend and layer placement observed by the running engine, along with free memory before loading. A warning identifies fallback when a requested GPU cannot load the model.

The last model chosen in the composer is remembered across restarts. A bound profile can change the model for the chat. Opening a saved chat restores its model and profile where both remain available.

Use **Configure** in the model library to keep model-specific generation defaults. An active profile can override temperature for a chat. The storage panel reports logical file sizes and snapshots of disk capacity and availability.

Use the composer’s attachment button to attach up to three UTF-8 text, Markdown, or code files totaling 8 KiB. Word `.docx` files up to 4 MiB can also be attached. LocalLLM extracts the main document text on Windows and counts it toward the same 8 KiB limit. PDF extraction is unavailable. Open each attachment to preview it before sending. The app sends its contents as reference material and saves the attached text with a saved chat. Edit and regenerate create separate saved branches. Conversations can be exported as Markdown or JSON.

To attach a PNG image, open **Configure** for a vision GGUF in the model library, choose its matching projector, and select the vision model in the composer. Use the image picker, paste a PNG, or drop a PNG into the composer. The limit is one image per message, 2 MiB, and 2048 pixels per side. LocalLLM scales the image to at most 640 pixels on its longest side and checks whether the loaded runtime reports vision support. Saved chats retain the prepared image alongside the prompt.

## Wikipedia research

Open **Wikipedia research** in the composer and enter a separate query. Selecting **Search Wikipedia** sends that query to Wikipedia. Preview the returned excerpts and attach the ones you want to use. Your prompt and other attachments remain local. Saved chats keep the attached excerpts, source links, and retrieval dates.

## Benchmarks, backups, and voice

**Benchmarks** measures the selected model using a local fixed prompt and seed. Results include the runtime, device, and context used. Run CPU Only, Hybrid CPU + GPU, and Maximum GPU on the same model to compare layer placement, prompt and generation throughput, and time to first token. The prompt and generation rates come from llama.cpp. The first-token time starts when the app sends the generation request.

In **Settings**, export selected chats, profiles, generation and appearance settings, and benchmark runs. Preview a restore before applying it. Restore makes copies of chats and profiles. Applying backed-up settings requires a separate selection in the preview. Model weights, paths and runtime logs remain outside the backup.

In **Voice playback**, choose an installed Windows desktop voice and adjust its speed. Use **Read aloud** on an assistant reply or **Test saved voice** in Settings. The app generates audio locally with the Windows speech engine.

If Windows has a desktop speech recognizer, the composer offers **Record local dictation**. Choose the language, start recording, and select **Transcribe recording** to put the text in your draft. Recording stops after 30 seconds. You can discard it before sending. The app processes the recording locally and keeps it in memory during transcription.

## AI profiles

Create a profile from a template or enter your own system instructions. A profile can suggest an imported model and set a generation temperature. Select the profile in Chat to send its instructions with each prompt. Profiles can be duplicated and exported as JSON. Importing creates a new profile and retains its model binding when that registration exists in the current workspace.

Uninstalling removes the app binaries. The installer is configured to preserve workspace and model-library files.
