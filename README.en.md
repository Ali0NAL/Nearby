# ⚡ Nearby

[Türkçe](README.md) · **English**

Send files and folders between computers on the same network — at home, at school or at work — **without the internet**, **encrypted** and **fast**.
Computers on the same Wi-Fi or Ethernet find each other automatically. Drop a file on a person, they accept, and the transfer starts.

The app follows your system language (Turkish or English); you can change it in **Settings → Language**.

## Features

- **Automatic discovery.** Everyone who opens Nearby shows up in the list within seconds. No IP addresses to type. If discovery can't reach a network, add a device by its address.
- **Drag and drop.** Drop files or folders on a person's card. Folder structure is kept as is.
- **Accept or decline.** Every incoming transfer shows who sent it, the file list and the total size. Devices you mark as trusted skip the question.
- **End-to-end encryption.** Connections use mutual TLS 1.3. Every device has its own certificate and identity is checked by certificate fingerprint. There is no server.
- **Speed.** Disk and network work in parallel; compressible files (text, logs, CSV, source code) are compressed with zstd on the fly. Gigabit Ethernet runs at line speed (~110 MB/s).
- **Resume.** If the connection drops (Wi-Fi gone, laptop asleep) the sender reconnects and continues where it left off. Transfers can also be paused and resumed, even after a restart.
- **Integrity.** Every file is hashed with BLAKE3 on both sides; a corrupted file is sent again.
- **Chat.** One-to-one and group chats with replies, reactions, pins, search and offline delivery (messages are delivered when the person comes online).
- **Shared folders.** A folder that stays in sync between members, optionally password-protected.
- **Polls**, **send to many**, **send clipboard** (Ctrl+V), **screenshot → draw → send**, **screen sharing**, **draw on screen**, a **3D view** of everyone on the network, a **phone link** (send files to and from your phone's browser via QR code), **status** (Available, Busy, Focus, Away), a weekly and yearly **recap**, and an **edge drop zone** for sending from any app.
- **App lock.** Optional 4-digit PIN at startup and auto-lock.
- **Tray and autostart.** Keeps running in the tray so it can receive files while the window is closed.
- **Peer-to-peer updates.** When one computer on the network gets a new version, it spreads to the others. Packages are signed with the publisher's Ed25519 key and are never installed unless the signature checks out.

## Install

Download the installer from [Releases](https://github.com/Ali0NAL/Nearby/releases/latest):

| System | File |
|---|---|
| Windows 10/11 | `Nearby_<version>_x64-setup.exe` |
| macOS (Apple Silicon and Intel) | `Nearby_<version>_universal.dmg` |
| Linux (Ubuntu/Debian) | `.deb` |
| Linux (other) | `.AppImage` |

**First run**

- **Windows says "Windows protected your PC":** the installer isn't code-signed yet (signing certificates cost money). Click **More info → Run anyway**. You can check that the file was built from this repository in the [release workflow](https://github.com/Ali0NAL/Nearby/actions/workflows/release.yml) runs.
- **Windows Firewall asks:** allow **Private networks**, otherwise other computers can't see you.
- **macOS says the developer can't be verified:** right-click the app and choose **Open** (first time only).

Incoming files are saved to `Downloads/Nearby` by default; you can change this in Settings.

## Troubleshooting

| Problem | Fix |
|---|---|
| Other computers don't show up | Is Nearby open on both? Was the firewall allowed for **Private** networks? The network profile must be Private, not Public. |
| A Wi-Fi computer can't see Ethernet ones | Turn off "AP/client isolation" on the router. On different subnets, use **Add by IP**. |
| Transfers are slow | Large files are limited by the network (~110 MB/s on gigabit, much less on Wi-Fi). Thousands of small files are limited by how fast the disk creates files. |

## Development

Nearby is a [Tauri 2](https://tauri.app) app: Rust backend (`src-tauri/`) and a plain HTML/CSS/JS UI (`ui/`, no build step).

```
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo test          # unit and end-to-end tests
cargo tauri dev     # run the app
cargo tauri build   # installer
```

To preview the UI in a browser with sample data: `python -m http.server 5178 --directory ui`.

The UI is written in Turkish; English comes from a dictionary keyed by the Turkish text (`ui/i18n/`). See [ui/i18n/README.md](ui/i18n/README.md) to fix or add translations.

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

Nearby is released under the [GNU General Public License v3.0](LICENSE) (GPL-3.0-only). You can use, change and share it; if you distribute a modified version, you must publish its source under the same license.

Bundled third-party components keep their own licenses (e.g. Three.js: MIT, `ui/vendor/`).
