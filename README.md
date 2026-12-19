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

## Read on another device over Wi-Fi

Optional: enable a separate HTTPS listener on one private IPv4 address. It accepts only devices on that interface's subnet. Anyone with the reader password on that subnet can **read and export every synced account**, but cannot sync. Keep the extension pointed at `127.0.0.1`.

Stop the manager. Set `LAN_HOST` to this computer's Wi-Fi address, then create a self-signed certificate with OpenSSL and restart:

```sh
export LAN_HOST=192.168.1.42
dir="${CHATGPT_MANAGER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/chatgpt-tree-manager}"
(umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 365 \
  -subj "/CN=$LAN_HOST" -addext "subjectAltName=IP:$LAN_HOST" \
  -keyout "$dir/lan-key.pem" -out "$dir/lan-cert.pem")
npm start
```

Allow TCP port 4520 only from your trusted subnet in the host firewall. Don't forward it on your router. Open the printed HTTPS address on the other device. **Verify the certificate's SHA-256 fingerprint against the terminal before entering credentials** or use a certificate trusted by that device. Sign in as `reader` with the contents of `lan-password` in the data directory, not the extension pairing code.

Reuse the certificate until it expires or your IP changes. To rotate the password, remove `lan-password` and restart. To stop sharing, restart without `LAN_HOST` and remove the firewall rule.

## Read over Tailscale instead

On Linux with `tailscale0`, you can limit the HTTPS reader to this computer and one other Tailscale device. Connect both devices to the same tailnet. No Wi-Fi firewall opening, Tailscale Serve, or public Funnel is needed. Stop the manager and remove any previous Wi-Fi firewall exception.

Generate a certificate once for the host's Tailscale IP:

```sh
ip=$(tailscale ip -4)
dir="${CHATGPT_MANAGER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/chatgpt-tree-manager}"
(umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 365 \
  -subj "/CN=$ip" -addext "subjectAltName=IP:$ip" -addext "basicConstraints=critical,CA:FALSE" \
  -keyout "$dir/tailscale-key.pem" -out "$dir/tailscale-cert.pem")
```

Use `tailscale status` to find the **other device's** IPv4 address. Replace the example address below and start the manager:

```sh
unset LAN_HOST
TAILSCALE_PEER=100.64.1.2 npm start
```

Open the printed HTTPS URL on that device. Verify the certificate fingerprint and use `reader` and the `lan-password` file as above. The reader can browse and export all accounts. Sync stays on localhost. Restart without `TAILSCALE_PEER` to stop sharing.

## Privacy and limits

- The extension uses your existing ChatGPT session. The access token stays in the ChatGPT tab. Chrome stores the manager address and pairing code locally. Treat the code as a secret.
- By default the manager listens only on `127.0.0.1:4520`. Pairing protects sync requests, **not local reading**. Use a trusted machine and don't expose the loopback listener through a proxy or tunnel. Set `PORT` to change the port for both listeners and update the extension's manager address to match.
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
