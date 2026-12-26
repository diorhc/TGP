https://github.com/user-attachments/assets/8e9cafae-8e3a-4c88-a308-565657b1b8e4

<p align="center">
  <a href="https://greasyfork.org/scripts/537433-telegram"><img alt="Downloads" src="https://img.shields.io/badge/downloads-1%2C148-3390ec?logo=tampermonkey&logoColor=white&style=for-the-badge&labelColor=17212b" /></a>
  <a href="https://greasyfork.org/scripts/537433-telegram"><img alt="Version" src="https://img.shields.io/badge/version-3.0.0-3390ec?logo=telegram&logoColor=white&style=for-the-badge&labelColor=17212b" /></a>
  <a href="https://github.com/diorhc/TGP/releases/latest/download/telegram.user.js"><img alt="Install" src="https://img.shields.io/badge/release-install-2ea44f?logo=github&logoColor=white&style=for-the-badge&labelColor=17212b" /></a>
</p>

Telegram + is a userscript for Telegram Web (K and A). It saves the media of a
whole chat into a folder or a ZIP, adds download buttons and video hotkeys, and
hides what you do not want to see. Every feature can be toggled in one settings
panel.

## Features

- Media of a whole chat in one grid: photos, videos, voice notes, music and
  files, with filters by type, date and size.
- Saving into a folder (Chrome, Edge) with an `index.json`: date, author,
  caption and SHA-256. If the tab closes, continue later; files that are already
  there are not downloaded again.
- ZIP archives with a SHA-256 manifest, written to disk while they download.
- Download queue with pause, resume, retries, speed and time left.
- Download buttons in the media viewer, video player, stories and voice notes.
- Works in chats and channels where saving and forwarding are turned off.
- File name patterns: `{name}`, `{chat}`, `{date}`, `{time}`, `{index}`.
- Picture-in-picture, seeking, volume and mute from the keyboard.
- Message filters by word or regular expression, for all chats or one.
- Streamer mode that blurs names, avatars and previews.
- Hiding of ads, stories and reactions.
- A question before a sticker, GIF or voice message is sent (optional).
- Message details on Alt + click (optional).
- Themes: Convex and Island styles, Acrylic surface, Auto/Dark/Light.
- Interface in 25 languages, settings export and import, update checker.

Nothing leaves your browser: the only outside request is the update check on
Greasy Fork. View-once photos and videos are never saved.

Voice notes and scanning without scrolling need Web K. Saving into a folder
needs a Chromium browser; Firefox saves files and ZIP archives.

## Hotkeys

<p align="center">
  <img src=".github/assets/hotkeys.svg" width="880" alt="Player: Space play or pause, left and right arrows seek 5–30 s, up and down arrows volume, M mute, P picture-in-picture, Home start of the video. Panel and files: Alt + comma quick controls, Ctrl + comma or ? settings, Ctrl + C copy the open photo, Shift + click select a range, Alt + click message details." />
</p>

## Installation

1. Install [Violentmonkey](https://violentmonkey.github.io/) (Recommended) or
   [Tampermonkey](https://www.tampermonkey.net/).
2. Install the script from
   [GreasyFork](https://greasyfork.org/scripts/537433-telegram) or
   [GitHub Releases](https://github.com/diorhc/TGP/releases/latest/download/telegram.user.js).

Feature suggestions go to
[discussions](https://github.com/diorhc/TGP/discussions), bugs to
[issues](https://github.com/diorhc/TGP/issues), or use the Report section in
the settings panel.

<p align="center">Made with ❤️ by <a href="https://github.com/diorhc">diorhc</a></p>
