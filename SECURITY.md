# Security

Report suspected vulnerabilities privately to a repository maintainer. Include the affected build, Windows version, reproduction details and relevant sanitized logs. Keep private prompts, credentials, model files and workspace databases out of reports.

LocalLLM runs with a sandboxed, context-isolated renderer. A named IPC bridge reaches main-process services. The bundled CPU runtime binds to loopback and uses a per-process credential for inference endpoints. The optional starter download connects to Hugging Face when requested and validates the pinned checksum.
