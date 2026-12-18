# NVIDIA NIM setup for Jarvis AI

This guide configures NVIDIA NIM as the desktop inference source and sets up
model fallback. It does not contain or require committing an API key.

## 1. Connect NVIDIA NIM

In the desktop setup screen, choose **NVIDIA NIM** as the server type. The
base URL is:

\`https://integrate.api.nvidia.com\`

Enter the model ID exactly as displayed in NVIDIA Build and paste the API key
into the password field. The desktop stores it in the operating system's
secure credential store. Do not put the key in \`config.toml\`, source files,
screenshots, or Git commits.

The same NVIDIA API key can authenticate requests to multiple NVIDIA NIM
model IDs. It does not authenticate models from other providers.

## 2. Configure fallback model IDs

Open \`%USERPROFILE%\\.openjarvis\\config.toml\` on Windows and edit the
\`[intelligence]\` section. Use model IDs copied from NVIDIA Build.

\`\`\`toml
[engine]
default = "nim"

[engine.nim]
host = "https://integrate.api.nvidia.com"

[intelligence]
default_model = "YOUR_PRIMARY_MODEL_ID"
quick_fallback_models = ["YOUR_FAST_FREE_MODEL_ID"]
quality_fallback_models = ["YOUR_BEST_FREE_MODEL_ID"]
quality_fallback_to_quick = true
fallback_max_attempts = 3
adaptive_routing_enabled = true
\`\`\`

Replace every \`YOUR_...\` value with a real model ID from NVIDIA Build.
The quick list should be ordered from fastest to slower alternatives. The
quality list should be ordered from strongest to less capable alternatives.

Only configure endpoints currently marked **Free Endpoint** unless paid use
has been explicitly approved. NVIDIA can change free quotas and model
availability; this configuration does not verify endpoint pricing.

## 3. How routing behaves

- Quick conversations try the primary model, then the quick list.
- Programming, development, debugging, and complex requests try the primary
  model, then the quality list, then the quick list when enabled.
- Authentication errors do not cause model switching.
- Streaming can switch models only before the first response chunk is emitted.
  It never replays an already-started answer or tool call.
- Each new request tries the primary model again, so it naturally returns to
  the preferred model after a temporary limit or outage clears.

The lists are optional. With both lists empty, the standard engine behavior is
unchanged.
