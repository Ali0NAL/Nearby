<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" alt="">
</p>

<h1 align="center">Nearby</h1>

<p align="center">
  Fast, encrypted file sharing between computers on the same network, with no internet needed.<br>
  <a href="README.md">Türkçe</a> · <b>English</b>
</p>

<p align="center">
  <a href="https://github.com/Ali0NAL/Nearby/releases/latest"><b>Download</b></a> ·
  Windows · macOS · Linux
</p>

---

Computers on the same Wi-Fi or cable find each other automatically. Drop a file on a person, they accept, and the transfer starts. No server, no account, no internet.

## What's inside

**Sending files**
- Drag and drop; folders keep their structure
- Resumes where it left off if the connection drops; can be paused
- Send to many people at once
- Files left for someone who's offline go out when they come online

**Chat**
- One-to-one and group chats with replies, reactions, pins and search
- Message people who are offline; it reaches them when they're back

**Working together**
- Shared folders that stay in sync on every member's computer
- Polls
- Screen sharing (several viewers, draw on the screen)
- 3D view: everyone in a virtual room, see who's sending what to whom

**Handy extras**
- Quick send from any app: `Ctrl+Shift+Space`
- Take a screenshot, draw on it, send it: `Ctrl+Shift+PrtSc`
- Files to and from your phone (QR code)
- Edge drop zone, "Send with Nearby" in File Explorer
- Weekly and yearly recap, status (Available, Busy, Focus, Away)
- English and Turkish interface

## Install

Download the file for your system from [Releases](https://github.com/Ali0NAL/Nearby/releases/latest):

| System | File |
|---|---|
| Windows 10/11 | `Nearby_<version>_x64-setup.exe` |
| macOS | `Nearby_<version>_universal.dmg` |
| Linux | `.deb` or `.AppImage` |

On first run:

- **Windows says "Windows protected your PC":** the installer isn't code-signed yet. Click **More info → Run anyway**.
- **The firewall asks:** allow **Private networks**, or others won't see you.
- **macOS says the developer can't be verified:** right-click the app and choose **Open**.

Incoming files are saved to `Downloads/Nearby`; you can change this in Settings.

## Security

- Connections use mutual TLS 1.3. Every device has its own certificate and identity is checked by certificate fingerprint.
- Every file is hashed on both sides; a corrupted file is sent again.
- Existing files are never overwritten, and nothing can be written outside the download folder.
- Updates are never installed unless the publisher's signature checks out.
- Chats and history stay on your computer. An optional PIN lock is available.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Troubleshooting

| Problem | Fix |
|---|---|
| Other computers don't show up | Is Nearby open on both? Is "Private network" allowed in the firewall? The network profile must be Private, not Public. |
| A Wi-Fi computer can't see wired ones | Turn off "AP/client isolation" on the router. On different subnets, use **Add by IP**. |
| Transfers are slow | Large files are limited by the network (~110 MB/s on gigabit cable, less on Wi-Fi). |

## Development

A [Tauri 2](https://tauri.app) app: Rust backend (`src-tauri/`), plain HTML/CSS/JS interface with no build step (`ui/`). All you need is [Rust](https://rustup.rs), plus Visual Studio C++ Build Tools on Windows.

```bash
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri dev     # run in development mode
cargo test          # tests
cargo tauri build   # installer
```

On Windows, the branded installer shipped to users lives in `installer/`; it embeds the NSIS installer built above:

```bash
cd installer
cargo tauri build --no-bundle   # installer/target/release/nearby-setup.exe
```

To open the interface in a browser with sample data: `python -m http.server 5178 --directory ui`

The interface is written in Turkish; English comes from `ui/i18n/`. See [ui/i18n/README.md](ui/i18n/README.md) to fix a translation.

## License

[GPL-3.0](LICENSE). You can use, change and share it; if you distribute a modified version, you must publish its source under the same license. Three.js (MIT) lives in `ui/vendor/`.

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/rarelabstudios-light.svg">
    <img src="docs/rarelabstudios-dark.svg" height="36" alt="RareLabStudios">
  </picture><br>
  <sub>Nearby is made by RareLabStudios.</sub>
</p>
