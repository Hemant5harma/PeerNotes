# AI writing help

AI writing help can clean up or summarise a note, find tasks, and suggest a title or folder. You can fix grammar or translate a note or selection, or shorten or expand selected text. Review the suggestion before applying it.

On desktop and Android, PeerNotes checks [AI privacy](mcp.md#protect-private-notes-first) before sending text. A private note or folder blocks writing help, including for a selection. Private folders are omitted from folder suggestions. Text containing internal links or attachment references is blocked to avoid sending hidden titles or identifiers. Select a passage without those links to use writing help on an allowed note.

## Use it on desktop

Open **Settings → AI writing**, enable it, and choose a provider. Save your settings or use **Load models** or **Test** to save and check them together. The key stays on this device and is protected by the operating system when secure storage is available. PeerNotes forgets a temporary key when the app closes. **AI access** in Settings is for connecting outside tools.

Use **AI writing** in the note toolbar or open the command palette. Select text first to shorten or expand it. The Translate menu remembers your last language. In a view-only space, use the command palette to get and copy a suggestion.

Review the result before applying it. **Changes** shows the lines added or removed by Clean up and Fix grammar. A summary goes below any front matter, and a task list goes at the end. PeerNotes saves a version before the first Apply to a note in each session. You can also use **Undo** in the confirmation. If the note changes while you wait, run the action again.

PeerNotes asks the first time you send text from a shared space with other members. It remembers your choice on this device for each space and provider.

## Use a ChatGPT plan

On desktop or Android, open **Settings → AI writing**, turn it on and choose **ChatGPT**. Select **Continue with ChatGPT**. In the system browser, check the account, workspace and plan permissions before approving PeerNotes. Return to PeerNotes and select a model available to that account. Save your choice if prompted. An eligible ChatGPT plan works without a separate API key, Codex installation or MCP connection.

<img src="../assets/android/chatgpt-signin.png" width="280" alt="Android AI writing settings with ChatGPT selected and Continue with ChatGPT available" />

Use **Manage usage** to check your consumption. Requests can use your ChatGPT plan or credits. OpenAI controls eligibility, available models and limits. Selecting **OpenAI** instead uses the existing API-key setup and its separate billing. PeerNotes does not fall back to another provider when a request fails.

**Handwriting.** Open a saved handwritten page, choose **Transcribe page** and review the send prompt. Use a model that accepts images. Approving sends an image of the current page to OpenAI. Check the returned text before copying it. This leaves the ink unchanged. AI privacy marks block page transcription as well as text actions.

Each device signs in separately. Secure device storage is required. Signing out stops requests and removes the active session's credentials. PeerNotes retains the account registration so you can sign in again. If remote revocation fails, review the connection in ChatGPT settings. Signing in does not grant access to your ChatGPT conversation history or authorize other assistants to read your notes. See [OpenAI’s guide to ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source).

## Choose a provider

Choose ChatGPT for plan access or use your own API key for other hosted providers. Choose a model from the list or enter its ID. A connection test checks the list. If your server has no model list, enter a model ID first so the test can send a short prompt.

| Provider   | Setup                                                                                                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT    | [Continue with ChatGPT](#use-a-chatgpt-plan) and choose an available model.                                                                                                                                                                                         |
| OpenAI     | Create an OpenAI API key and use `https://api.openai.com/v1`.                                                                                                                                                                                                       |
| Claude     | Create an Anthropic API key and use `https://api.anthropic.com`. Choose `claude-opus-5-5` if it is available to you.                                                                                                                                                |
| Gemini     | Create a Gemini API key in Google AI Studio and use `https://generativelanguage.googleapis.com/v1beta/openai`.                                                                                                                                                      |
| DeepSeek   | Create a DeepSeek API key and use `https://api.deepseek.com/v1`.                                                                                                                                                                                                    |
| OpenCode   | Enter your OpenCode API key and choose a [model](https://opencode.ai/docs/console/models/) that supports `/inference/openai/v1/chat/completions`. Models that require Responses or Messages are incompatible with this preset.                                      |
| OpenRouter | Create an OpenRouter API key and use `https://openrouter.ai/api/v1`.                                                                                                                                                                                                |
| Ollama     | Start Ollama, download the model you want using `ollama pull <model>`, and enter that model name. Use `http://localhost:11434/v1` on the same device. From another device, use the Ollama host's private LAN address and allow local HTTP. Ollama needs no API key. |
| Custom     | Enter the base address of an OpenAI-compatible server, including its API path such as `/v1`. Add a key if the server requires one. Use HTTPS unless you explicitly allow HTTP on a local device or private LAN.                                                     |

For Ollama on another device, the Ollama server must listen on its LAN interface and be reachable from your device. Local HTTP sends requests without transport encryption. Keep access to the Ollama server on a network you trust.

## Android

Open **Settings → AI writing** to turn writing help on and choose a provider.
Ollama and Custom require an HTTPS address on Android. Ollama over HTTP is
unavailable, including on a home network.

<img src="../assets/android/providers.png" width="280" alt="Android AI writing settings with the provider list open, including OpenCode" />

Saved API keys are encrypted on this device. If secure storage is unavailable,
the key lasts until the app closes. Logging out or erasing this device removes
the saved key.

Open **AI writing** from a note’s menu. To work on only part of the note, select
text in the editor before opening the menu. Review the suggestion before
applying it. Use the editor’s Undo action to undo changes to the note body.
PeerNotes saves a version before applying the first suggestion to a note in
the current app session. In a shared space with other people, PeerNotes asks
before first sending text to each provider and address. If you leave the note
or send the app to the background while a request is running, PeerNotes cancels it.

## What is shared

The server you choose receives the note or the selected text, the writing instructions, and the model ID. Folder suggestions also send the list of folder names and IDs you offer. Translation sends the target language. If your note begins with a YAML block, that block stays on the device. The writing request leaves attachment files, recovery phrases, and PeerNotes encryption keys on your device. Links or sensitive information you wrote into the note can be part of the text you send.

If your provider requires an API key, PeerNotes sends it to that provider to authenticate. When Ollama runs on the same device, the request stays on that device. Hosted providers handle prompts and replies under their own policies and may charge for writing requests or a connection test. Those charges are billed to your own provider account.
