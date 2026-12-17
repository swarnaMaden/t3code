# Design Studio setup

This branch adds Design Studio to T3 Code. You build the app on your own machine and install it.
It is a separate app named **T3 Code (Design Studio)**. It does not replace official T3 Code.

Follow the guide for your system, then go to [Turn on Design Studio](#turn-on-design-studio):

- [Mac](#mac)
- [Linux](#linux)
- [Windows](#windows)

## Mac

### 1. Install the tools

Run these in Terminal. The first command opens a window. Wait for that install to finish.

```sh
xcode-select --install
```

Then install [Vite+](https://viteplus.dev/guide/) (the `vp` command, which also manages Node) and
[Rust](https://rustup.rs). Accept the default choices.

```sh
curl -fsSL https://vite.plus | bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

**Open a new Terminal window**, then check that both work:

```sh
vp help
cargo --version
```

### 2. Get the code

```sh
git clone https://github.com/swarnaMaden/t3code.git
cd t3code
git checkout design-studio
vp i
```

### 3. Build the installer

Run `uname -m` to see which Mac you have, then run one command:

| `uname -m` prints | Your Mac      | Command                                         |
| ----------------- | ------------- | ----------------------------------------------- |
| `arm64`           | Apple silicon | `vp run dist:desktop:dmg:arm64 --design-studio` |
| `x86_64`          | Intel         | `vp run dist:desktop:dmg:x64 --design-studio`   |

### 4. Install and open

1. Run `open release` and open the `.dmg` file that starts with `T3-Code-design-studio-`.
2. Drag the app to **Applications**.
3. Open **T3 Code (Design Studio)** from Applications.

An app you build yourself normally opens without a warning. If macOS blocks it, open
**System Settings → Privacy & Security** and select **Open Anyway**.

## Linux

These steps are for a 64-bit Intel or AMD machine.

### 1. Install the tools

Install the build packages for your distribution:

```sh
# Ubuntu 24.04, Debian 13
sudo apt-get install git curl build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Ubuntu 22.04, Debian 12
sudo apt-get install git curl build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0 libnss3 libasound2 libgbm1

# Fedora
sudo dnf install git curl gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S git curl base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

Then install [Vite+](https://viteplus.dev/guide/) (the `vp` command, which also manages Node) and
[Rust](https://rustup.rs). Accept the default choices.

```sh
curl -fsSL https://vite.plus | bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

**Open a new terminal**, then check that both work:

```sh
vp help
cargo --version
```

### 2. Get the code

```sh
git clone https://github.com/swarnaMaden/t3code.git
cd t3code
git checkout design-studio
vp i
```

### 3. Build the installer

```sh
vp run dist:desktop:linux --design-studio
```

This makes a `.deb` and an `.AppImage` in the `release/` folder.

### 4. Install and open

**Ubuntu and Debian:** install the `.deb`, then open **T3 Code (Design Studio)** from your app menu.

```sh
sudo apt-get install --reinstall ./release/T3-Code-design-studio-*.deb
```

**Other distributions:** run the `.AppImage`. You can move it to any folder first.

```sh
chmod +x release/T3-Code-design-studio-*.AppImage
./release/T3-Code-design-studio-*.AppImage
```

## Windows

1. Install [Vite+](https://viteplus.dev/guide/), Rust, Python 3, and Visual Studio Build Tools. See
   [Windows prerequisites](docs/operations/00_development.md#windows-installer-prerequisites).
2. Get the code with long paths turned on:

   ```sh
   git clone -c core.longpaths=true https://github.com/swarnaMaden/t3code.git
   cd t3code
   git checkout design-studio
   vp i
   ```

3. Run `vp run dist:desktop:win:x64 --design-studio`.
4. Run the `.exe` in the `release` folder. The app is not signed, so SmartScreen may warn you. Select
   **More info → Run anyway**.

## Turn on Design Studio

1. Open **Settings → Labs** and select **I understand**.
2. Turn on **Design Studio**.
3. Add your React project and open a thread in it.
4. Open the command palette (`Cmd+K` on Mac, `Ctrl+K` on Linux and Windows) and choose
   **Open Design Studio**.

## Update

The app does not update itself. Quit it, then run this in the `t3code` folder:

```sh
rm -rf release
git pull
vp i
```

Then build and install again (steps 3 and 4 for your system). Your data stays.

## If something goes wrong

| Problem                                   | What to do                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `vp` or `cargo` is not found              | Open a new terminal.                                                             |
| The build says a tool is missing          | Install the tool it names, then build again.                                     |
| `Unexpected positional argument`          | Remove the extra `--`. Put `--design-studio` directly after the task name.       |
| The app you built is named T3 Code (Beta) | You left out `--design-studio`. Do not install it: it replaces official T3 Code. |
| **Open Design Studio** is not in the list | Check that the Labs switch is on and that a thread in a project is open.         |

## What it shares with official T3 Code

Both apps can be open at the same time. This app keeps its own data in `~/.t3-design-studio`.
Official T3 Code keeps using `~/.t3`. Your projects and threads do not carry over, so add your
projects again.

Both apps use the same agent sign-ins, for example Claude Code and Codex.

`t3code://` links and the `t3` command stay with official T3 Code.

## Remove it

- **Mac:** move **T3 Code (Design Studio)** from Applications to the Trash.
- **Ubuntu and Debian:** run `sudo apt-get remove t3code-design-studio`.
- **Other Linux:** delete the `.AppImage`.
- **Windows:** uninstall it in **Settings → Apps**.

To delete its data too, delete the `.t3-design-studio` folder in your home folder.
