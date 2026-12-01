# User guide

## Model library

Choose **Copy GGUF into library** to give LocalLLM a separate copy it can manage. Choose **Reference original GGUF** to keep using the file in its existing location. When you remove a model, the confirmation dialog identifies its path and ownership. Removing a managed model deletes its registered file. Removing a reference preserves the original.

The starter model is a small CPU demonstration model. It downloads only when requested. If you stop a download, select the download button again to retry. LocalLLM can resume when the host confirms it is serving the same file. Downloads are checked against the pinned SHA-256 before registration.

## Chat and appearance

Select a model, type a message, then choose **Send**. Use **Stop** to cancel an ongoing generation. The current chat remains in memory until the app closes. The SQLite workspace stores settings and model registrations. Use **Settings** to choose dark, light, or Windows appearance, or reopen the setup tools.

Uninstalling removes the app binaries. The installer is configured to preserve workspace and model-library files.
