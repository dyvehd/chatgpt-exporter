# ChatGPT Exporter

Save ChatGPT conversations locally, search across accounts, and browse replies as a tree. A Chrome extension syncs from your signed-in tab to **ChatGPT Tree Manager**, a local Node.js app backed by SQLite. Export a few turns as Markdown or take a whole conversation tree offline as a ZIP.

![Turn tree with alternate versions on the left, an assistant reply in the center, and its table of contents on the right](docs/reader.png)

## Install and sync

You'll need Git, **Node.js 22.13 or newer** with npm, and Chrome signed in to [ChatGPT](https://chatgpt.com/). No OpenAI API key is required.

```sh
git clone https://github.com/dyvehd/chatgpt-exporter.git
cd chatgpt-exporter
npm ci
npm start
```

1. Leave the terminal running. Open [the local manager](http://127.0.0.1:4520). The terminal prints the **path to the pairing-code file**. Open that file and copy its contents, not the path.
2. In Chrome, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the cloned repository's `extension/` directory.
3. Switch to a signed-in `chatgpt.com` tab and click **ChatGPT Tree Manager** in Chrome's extensions menu. Paste the code into **Pairing code** and click **Save pairing**.
4. Click **Sync now**. Keep the ChatGPT tab and the sync tab open. For a faster first import, uncheck **Retrieve available attachments**. You can enable it on a later sync.
5. Click **Open manager** or **Reload local data** in the existing manager tab. Open a chat title to read it.

**Sync is manual.** Reloading the manager only reads the local database. Repeat the sync from each account and workspace you want to archive.

| Extension action | What it does |
| --- | --- |
| **Sync now** | Lists active and archived chats, fetches new or changed conversations, and rechecks a batch of older ones. |
| **Reconcile account** | Rechecks every listed conversation in the signed-in workspace. Use this if an older edit is missing. |
| **Sync and export open chat** | Runs an account sync, explicitly checks the open conversation, then offers **Download ZIP**. This is **not** a single-chat import. |

## Find a reply

Search starts across all synced accounts. For example, type `night sky` to find matching titles and messages, or `"night sky"` to match the phrase. Select a workspace to narrow the results. Check **Include archived** to search archived chats too. Results are ranked locally with SQLite FTS5 and BM25.

![Local search results for night sky across two fictional accounts](docs/search.png)

Open a message result to jump to the matching turn, including alternate replies. Inside a conversation, press `/` or `Ctrl+F` (`Cmd+F` on macOS) to search all saved paths.

## Read and export

- **Follow a branch.** A turn groups a prompt with its replies. **Version** marks alternatives in the same chat; **New chat** marks a separate conversation branched from it. Choose **Full path** to read from the beginning of the selected branch.
- **Navigate a long answer.** Click the list icon at the top right to open **Contents**. The vertical line marks all sections currently in view. Click a heading to jump, or fold a section with its chevron. **Reading** controls font, size, and text width.
- **Make a Markdown excerpt.** Check two turns, or Shift-click to select a range. Choose **Export… → Picked turns**, adjust **Markdown format**, then copy the preview or download the `.md` file. The token estimate uses `o200k_base`, not ChatGPT's billing calculation.
- **Keep an offline copy.** Click **ZIP** beside a chat in the library. Extract the archive and open `tree.html` in a browser with JavaScript enabled. `tree.json` contains the saved graph, and `attachments/` contains available files. Start from the parent chat to include its saved descendant chats.

## Privacy and limits

- The extension uses your existing ChatGPT session. The access token stays in the ChatGPT tab. Chrome stores the manager address and pairing code locally. Treat the code as a secret.
- The manager listens on `127.0.0.1:4520`. Pairing protects sync requests, **not local reading**. Use a trusted machine and don't expose the port through a proxy or tunnel. Set `PORT` to change the port and update the extension's manager address to match.
- The database and pairing code default to `$XDG_DATA_HOME/chatgpt-tree-manager` or `~/.local/share/chatgpt-tree-manager`. Set `CHATGPT_MANAGER_DIR` to choose another directory. Keep it outside the repository. Stop the manager before copying the directory for backup.
- Local data and exports are not encrypted by the app. A ZIP can include alternate branches, raw records, and files you don't see in the current reply. Review it before sharing. Chats missing from a later catalog retain their last saved copy.
- This is an unofficial tool that uses ChatGPT's web endpoints. They can change or omit records. Only branches exposed in the saved data can be reconstructed. File retrieval is limited to 16 MiB per file. Check **File issues** for unavailable files. Interactive artifact previews use a sandbox and may fall back to readable text.

## Development

```sh
npm test              # Node.js tests
npm run test:browser  # Playwright tests using installed Chrome
```

Set `CHROME_BIN` to a Chrome executable if automatic discovery fails. After updating the checkout, run `npm ci`, restart the manager, and reload the unpacked extension at `chrome://extensions`. Regenerate old HTML exports to get reader updates.

## License

[MIT](LICENSE) © 2026 Dat Huynh. The bundled artifact renderer retains its [original MIT notice](viewer/dil/LICENSE). The screenshots use fictional conversations.
