# FreeAI Desk

<img src="assets/freeai-desk.png" width="72" alt="FreeAI Desk logo">

**Free AI. Your desktop.**

An independent, local-first desktop AI client for free cloud inference through OpenRouter and locally hosted models through Ollama or LM Studio. No mandatory subscription to the application.

## Development preview

The previous free-only desktop build and OpenRouter free-router chat were tested on Windows. The installer, full regression suite and local-server integrations still need end-to-end testing. This is a development preview, not a released installer.

- Local conversation history, projects and search.
- Markdown, mathematical notation, file attachments and existing chat features inherited from the base project; advanced features have not all been revalidated.
- Free OpenRouter text-model catalogue, including the automatic free router and manually selected free model IDs.
- Local loopback inference endpoints for Ollama and LM Studio.
- Paid model providers and optional paid OpenRouter chat routing blocked by the fork's inference policies.
- Upstream automatic updates disabled. The fork uses its own title, startup screen, icon and default colours.

Free cloud inference depends on provider rate limits and availability. OpenRouter requests send the submitted conversation content to cloud providers; local history does not mean cloud inference is offline or confidential. Third-party tools and services may have independent charges or data policies. Ollama/model servers must be configured to run locally (not as proxies to cloud services). The application does not guarantee account-wide billing or entirely offline operation.

## Windows development

Use Node.js 22.x (22.13 or newer within the 22.x line), Git, and pnpm 10.33.0.

```powershell
pnpm.cmd install
pnpm.cmd run dev
```

Open **Settings → Model Provider → OpenRouter**, enter your own key, and fetch available free models. Choose **Automatic Free Router** or an eligible explicit free model. Never commit your API key. For local inference, start your local model server and connect using its loopback URL.

To test production bundles without the installer:

```powershell
pnpm.cmd run build
New-Item -ItemType Directory -Path .\out -Force | Out-Null
Copy-Item -Path .\release\app\dist\* -Destination .\out -Recurse -Force
$env:NODE_ENV = "production"
Remove-Item Env:ELECTRON_RENDERER_URL -ErrorAction SilentlyContinue
pnpm.cmd exec electron .
```

### Windows profile and key handling

The desktop preview creates a separate profile under `%APPDATA%\\FreeAI Desk\\Profile-v1`. Existing Chatbox data stays in its original folder. No automatic import is performed. Enter your own OpenRouter key in Settings. Use **Forget key** or fully quit from the tray to clear it. Closing the window alone may leave the process running.

The Electron configuration replaces API key fields with temporary references. Do not paste credentials in chats or share personal backups. The packaging check rejects recognisable OpenRouter tokens in the output. Test the installer with a fresh Windows account before distributing it.

## Credits and licence

FreeAI Desk is a modified fork of [Chatbox Community Edition](https://github.com/chatboxai/chatbox), based on upstream commit [4d524f2](https://github.com/chatboxai/chatbox/commit/4d524f2636a9ee6698013b4c821d9e6a23aa9b6e).

The original desktop architecture, chat functionality and substantial source code were created by Chatbox's maintainers and contributors. Their work is gratefully acknowledged. The free-only provider restrictions, independent onboarding and branding are modifications made for FreeAI Desk. The [original upstream README](README.upstream.md) is preserved for historical attribution; its product links and build instructions describe upstream Chatbox, not this fork.

The project retains the upstream [GNU General Public License, version 3](LICENSE). Original copyright and licensing notices must be retained, and distribution must comply with the applicable licence terms, including provision of corresponding source. FreeAI Desk is not affiliated with or endorsed by Chatbox AI, OpenRouter, Ollama or LM Studio.
