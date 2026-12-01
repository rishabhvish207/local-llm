# User guide

## Model library

Choose **Copy GGUF into library** to give LocalLLM a separate copy it can manage. Choose **Reference original GGUF** to keep using the file in its existing location. When you remove a model, the confirmation dialog identifies its path and ownership. Removing a managed model deletes its registered file. Removing a reference preserves the original.

Use **Move library** to change the storage location. LocalLLM checks the copied files before switching the model index, then removes the originals it verified. If the move is interrupted, reconnect both locations and choose **Resume library move**. External references keep their original locations.

The starter model is a small CPU demonstration model. It downloads only when requested. If you stop a download, select the download button again to retry. LocalLLM can resume when the host confirms it is serving the same file. Downloads are checked against the pinned SHA-256 before registration.

Use **Find GGUF models** to send a search to Hugging Face. Open a repository’s model card to review its publisher and terms. The app displays available file variants and sizes. It asks before downloading a variant and checks its published SHA-256. Select results or file details display the date of the cached copy when Hugging Face is unavailable.

## Chat and appearance

Select a model, type a message, then choose **Send**. Use **Stop** to cancel an ongoing generation. Open a saved conversation from **Chat history**, or use **Temporary chat** to keep one in memory. You can search messages, rename chats, and pin frequently used conversations. Use **Settings** to choose dark, light, or Windows appearance, or reopen the setup tools.

Use Enter to send and Shift+Enter for a new line. The model and profile pickers are in the composer. Assistant replies support Markdown and code copying. A Thinking section appears when the model sends separate reasoning. When the output limit is reached or generation is interrupted, the app keeps the partial reply and offers a follow-up.

Adjust context, maximum output, sampling and CPU threads in **Generation defaults**. Context and thread changes take effect by reloading the runtime for the next request. The model's supported context can reduce the configured window.

## AI profiles

Create a profile from a template or enter your own system instructions. A profile can suggest an imported model and set a generation temperature. Select the profile in Chat to send its instructions with each prompt. Profiles can be duplicated and exported as JSON. Importing creates a new profile and retains its model binding when that registration exists in the current workspace.

Uninstalling removes the app binaries. The installer is configured to preserve workspace and model-library files.
