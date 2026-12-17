# Design Studio build

This branch adds Design Studio to T3 Code. You build the app on your own machine and install it.
It is a separate app named **T3 Code (Design Studio)**. It does not replace official T3 Code.

## 1. Prepare your machine

Install [Vite+](https://viteplus.dev/guide/). It gives you the `vp` command and the right Node version.
Then install the build tools for your system:

- **Mac:** Xcode Command Line Tools (`xcode-select --install`) and [Rust](https://rustup.rs).
- **Windows:** Rust, Python 3, and Visual Studio Build Tools.
  See [Windows prerequisites](docs/operations/00_development.md#windows-installer-prerequisites).
- **Linux:** Rust, C/C++ build tools, libsecret headers, and ImageMagick.
  See [Linux prerequisites](docs/operations/00_development.md#linux-appimage-prerequisites).

If a tool is missing, the build stops and names it.

## 2. Get the code

```sh
git clone https://github.com/swarnaMaden/t3code.git
cd t3code
git checkout design-studio
vp i
```

On Windows, clone with long paths turned on:

```sh
git clone -c core.longpaths=true https://github.com/swarnaMaden/t3code.git
```

## 3. Build the installer

Build on the system you will install on. Run one command:

| System              | Command                                         |
| ------------------- | ----------------------------------------------- |
| Mac (Apple silicon) | `vp run dist:desktop:dmg:arm64 --design-studio` |
| Mac (Intel)         | `vp run dist:desktop:dmg:x64 --design-studio`   |
| Windows             | `vp run dist:desktop:win:x64 --design-studio`   |
| Linux               | `vp run dist:desktop:linux --design-studio`     |

Do not forget `--design-studio`. Without it, the installer replaces official T3 Code.

The installer appears in the `release/` folder. Its name starts with `T3-Code-design-studio-`.

## 4. Install and open

- **Mac:** Open the `.dmg` and drag the app to Applications. An app you build yourself normally opens
  without a warning. If macOS blocks it, open **System Settings → Privacy & Security** and select
  **Open Anyway**.
- **Windows:** Run the `.exe`. The app is not signed, so SmartScreen may warn you. Select
  **More info → Run anyway**.
- **Linux (Ubuntu, Debian):** Run `sudo dpkg -i release/T3-Code-design-studio-*.deb`. The app appears in
  your app menu.
- **Linux (other):** Run `chmod +x` on the `.AppImage`, then open it.

## 5. Turn on Design Studio

1. Open **Settings → Labs** and select **I understand**.
2. Turn on **Design Studio**.
3. Add your React project and open a thread in it.
4. Open the command palette (`Ctrl+K`, or `Cmd+K` on Mac) and choose **Open Design Studio**.

## Update

The app does not update itself. Pull the code, build again, and install over the old copy:

```sh
git pull
vp i
```

Then repeat steps 3 and 4.

## What it shares with official T3 Code

Both apps can be open at the same time. This app keeps its own data in `~/.t3-design-studio`.
Official T3 Code keeps using `~/.t3`. Your projects and threads do not carry over, so add your
projects again.

Both apps use the same agent sign-ins, for example Claude Code and Codex.

`t3code://` links and the `t3` command stay with official T3 Code.

To remove the app, uninstall it and delete `~/.t3-design-studio`.
