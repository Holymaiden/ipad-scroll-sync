<h1 align="center">iPad Scroll Sync</h1>

<p align="center">
  Scroll one Safari window on your iPad and the window next to it follows.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-iPadOS%2015.4%2B-000000" alt="iPadOS 15.4 or later">
  <img src="https://img.shields.io/badge/browser-Safari-006CFF" alt="Safari">
  <img src="https://img.shields.io/badge/version-1.1.0-3ddc84" alt="Version 1.1.0">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
</p>

<p align="center">
  <img src="docs/demo.gif" width="720" alt="An English article and its Indonesian translation scrolling together in two windows">
</p>

<p align="center">
  <sub>An article and its translation, kept in step. Recorded with two desktop browser windows.</sub>
</p>

Useful for reading a text beside its translation, comparing two versions of a document, or following notes next to their source.

## Features

- **Works both ways.** Whichever window you touch leads, and the other follows.
- **Works across sites.** The two windows can show pages from different websites.
- **Two modes.** Match by percentage for pages of different lengths, or by distance for pages that line up.
- **Syncs Next and Previous.** Optionally, pressing Next in one window presses the matching button in the other, even on a different site or in another language.
- **Handles web apps.** Pages that scroll an inner panel instead of the whole page are supported.
- **Stays out of the way.** One small button, which you can drag anywhere on the screen.
- **No Mac, Xcode or developer account needed.** It runs in a free userscript manager.

The interface is in Indonesian. See [Controls](#controls) for a translation.

## Requirements

- An iPad with iPadOS 15.4 or later
- [Userscripts](https://apps.apple.com/app/userscripts/id1463298887), a free Safari extension from the App Store

## Installation

1. Install **Userscripts** and open it once. Tap **Set Userscripts Directory** and choose a folder in the Files app.
2. Open **Settings > Apps > Safari > Extensions > Userscripts** (on older versions, **Settings > Safari > Extensions**). Turn it on and allow it for **All Websites**.
3. Open [`ipad-scroll-sync.user.js`](https://raw.githubusercontent.com/Holymaiden/ipad-scroll-sync/main/ipad-scroll-sync.user.js) in Safari, open the Userscripts extension from the address bar, and follow the install prompt.

You can also download the file and save it to the folder from step 1. Keep the `.user.js` ending.

## Usage

1. Open two Safari **windows** side by side. Two tabs in one window will not work, because only one of them is visible at a time.
   - **iPadOS 26 or later:** turn on **Settings > Multitasking & Gestures > Windowed Apps**. Touch and hold the Safari icon, tap **New Window**, then tile the windows left and right.
   - **Earlier versions:** touch and hold the tabs button in Safari, then tap **New Window**.
2. Reload both pages if they were already open.
3. Tap **⇅** in either window. Syncing turns on in both.
4. Scroll.

### Controls

| Label | Meaning |
| --- | --- |
| **⇅** | Syncing is off. Tap to turn it on. |
| **Sinkron aktif** (green dot) | Connected to the other window. Tap to turn syncing off. |
| **Menunggu jendela lain** (orange dot) | Waiting for a second window. |
| **Persen** | Percentage mode. Tap to switch to distance mode. |
| **Jarak** | Distance mode. Tap to switch to percentage mode. |
| **Klik: mati** | Click sync is off (default). Tap to sync Next and Previous. |
| **Klik: next** | Only Next and Previous are synced. Tap to sync all buttons. |
| **Klik: semua** | All matching buttons are synced. Tap to turn click sync off. |
| **Tombol tidak ditemukan** | No matching button was found in this window. |

### Modes

| Mode | What it does | Best for |
| --- | --- | --- |
| **Persen** | Halfway down one page is halfway down the other | Translations and pages of different lengths |
| **Jarak** | Both pages move by the same number of pixels | Two versions of the same page |

Distance mode counts from wherever both pages are when you switch it on. To realign them, turn syncing off, scroll each page into place, and turn it on again.

### Click sync

With **Klik: next**, the script looks for the other page's own Next or Previous button, so the two pages do not need the same layout. This is the recommended setting for reading chapters side by side.

**Klik: semua** also mirrors other buttons and links, matched by position on the same page or by label. Use it with care: if both windows are signed in to the same account, actions such as Like or Delete happen twice.

Forms that submit data (POST), downloads and links that open a new tab are never mirrored.

If the windows end up on different chapters, turn click sync off, open the right page in each window, and turn it on again.

## How it works

Windows showing the same site talk through a `BroadcastChannel`. Windows on different sites exchange positions through the userscript manager's storage, listening for changes where possible and polling where not.

Only the window being scrolled by the user sends its position. Each time a window takes the lead it uses a newer timestamp, and older messages are ignored, so the two sides never keep triggering each other.

## Limitations

- Click sync needs a real button or link. Swipes and tap zones on an image are not mirrored.
- Safari does not let extensions arrange windows on iPad, so you have to place them side by side yourself.
- PDFs opened in Safari are not expected to sync.
- On pages that keep loading content as you scroll, percentage mode drifts because the page length changes.
- Use two regular windows. Mixing a Private window with a regular one is not supported.

## Privacy

The script makes no network requests and collects nothing. It stores only its settings, the button position, the latest scroll position and the last synced click (button label and page address), all on your iPad.

## License

[MIT](LICENSE)
