# Drum Chart Hero PC
**QUICK DOWNLOAD** Click the green code button, then click download as zip -  unzip and open the bat file to launch it**

A drum play-along app for laptops and desktops (16:9). It runs in Chrome or Edge, with nothing to install and no account. Your songs stay in a folder on your own computer. Features: Clone Hero / Rock Band song folders, `.zip`/`.sng` import, playlists, metronome, sync settings, WAV export and MP4 export. The layout is built for a wide screen:

- **The note highway is as tall as the screen allows.** It runs from the top edge down to a strike line placed just above the kick bar and drum names.
- **Everything else sits in two side panels**, so nothing covers the highway:
  - **Left:** back to library, album art, title/artist/charter, current section, play/pause, seek bar (with section ticks), drums-in-mix slider, ⏭ Next (in playlists).
  - **Right:** ⚙ Settings, hide-panels and full-screen buttons, difficulty, note speed, highway width, metronome, a clickable **Sections** list, and keyboard shortcuts.
- While a song plays, the side panels fade back. Move the mouse to bring them up.
- Songs open with the panels hidden, so the highway gets the whole screen. Press **H** to show or hide them. With panels hidden the highway draws its own song info and progress bar (the same view a 16:9 video export uses), and the top right has **← Library**, **⛶ Full screen** and **⤡ Panels** buttons.
- **4-lane Rock Band Pro highway** by default: 5-lane (Guitar Hero style) charts are folded onto 4 lanes (orange cymbal becomes green cymbal; only the kick is orange). Settings has a checkbox to show them with 5 lanes instead.
- Dark carbon theme, with a brushed-stripe wallpaper behind the library.
<img width="1125" height="626" alt="image" src="https://github.com/user-attachments/assets/bb3ae249-3920-44ce-b735-3ed0bdff9619" />
<img width="1119" height="620" alt="image" src="https://github.com/user-attachments/assets/b9eabeae-0af3-4d72-8658-347fc6233f7f" />


## Opening it (recommended: the launcher)
Double-click **Start Drum Chart Hero.bat**. It starts a tiny local web server (built into Windows; nothing to install) and opens the app at **http://localhost:47615/**. Keep the small black window open while you play; close it when you're done.

Why: when `index.html` is opened directly as a file, Chrome won't list your audio output devices (needed for the drumless backing track on a second output) and forgets permissions. On the localhost address it behaves like a normal website.

Note: settings, playlists and the remembered Songs folder are stored per address, so the first time on the launcher you'll pick your Songs folder again. Your songs and notes are files, so nothing is lost.

## Opening it directly (also works)
Double-click **index.html** and open it in **Chrome or Edge** (Firefox can't do folder access or video export).
1. Click **📁 Songs folder** and pick your songs folder (e.g. `Documents\Drum Songs`). Next time it offers **↻ Reopen**.
2. Click a song, then press **Space** (or click the highway) to play.
3. Press **F** for full screen.

Song folders can be nested (Enchor zips often extract as `Song\Song\…`). Each one needs `song.ini`, a `notes.mid` or `notes.chart`, and audio (`song.opus`, `drums.opus`, `guitar.opus`…).

## Adding songs (.zip / .sng from enchor.us)
Click **＋ Import**, or drag .zip / .sng files onto the library window. Each song is saved into your **Songs folder as one `.sng` file**, Clone Hero's single-file song format. Clone Hero can play it too, and you can move or delete it in File Explorer.
- A `.sng` is copied as-is. A `.zip` is packed into a `.sng`; its `song.ini` becomes the song details inside it.
- Why not unzip into a folder? Chrome lists `.ini` as a dangerous file type and won't let any web page create one on your disk, and every song folder needs a `song.ini`.
- The first time, it asks you to choose your Songs folder. When Chrome asks, allow it to **edit files** there. After a browser restart, Chrome may ask for that permission again.
- A file that already exists is left untouched (never overwritten).
- The library shows song folders and `.sng` files from your Songs folder (including subfolders).
- No songs are stored in the browser. Chrome only remembers *which* folder you picked. Next time the library shows **Reconnect your Songs folder**: click it and choose **Allow on every visit**, and from then on it opens by itself (works best with the launcher).

If you open both the phone and PC versions from files on the same PC in the same browser, they share playlists and per-song sync offsets. Display settings are kept separately.

## Keys (player)
| Key | Action |
|---|---|
| Space | Play / pause (clicking the highway while playing also pauses) |
| ← / → | Seek 5 s |
| ↑ / ↓ | Drums in mix ±10% |
| Page Up / Page Down | Previous / next section (starts 1.5 s early) |
| [ / ] | Nudge this song's sync by 5 ms |
| Home | Back to the start (3 s count-in) |
| M | Metronome on / off |
| H | Hide / show the side panels |
| F | Full screen (library or player) |
| Backspace | Back to Library (also works in full screen; ignored while typing a note) |
| Drag highway | Scrub (pauses) |
| Wheel or , / . | Step one beat (paused) |
| Click the highway (paused) | Add / edit a note at that beat |
| Click / drag the bottom bar (panels hidden) | Jump / scrub through the song |
| N | Add a note at the strike line |
| R | Read notes aloud on / off |
| Esc | Close the note box, leave full screen, or back to Library |
| Ctrl+F (library) | Search |

## Your notes on the chart
Mark things the chart can't show, e.g. “splash, not crash” or “open hi-hat on the &”.
1. **Pause** (Space or ⏸).
2. **Drag the highway** up or down to scrub (or use the mouse wheel / **,** and **.** to step one beat). Dragging while playing pauses first.
3. **Click a beat or note** on the highway. It snaps to the nearest beat or note and shows where it is, like *Bar 27 · 3&*. Type your note and press **Enter**. **N** adds a note at the strike line instead.
4. Click a note bubble (or a note in **Your notes** on the right) to edit or delete it.

While the song plays, each note rides up the highway as an amber bubble to the right, with a dashed line across the highway at its beat, and lights up as it reaches the strike line. Notes also show as amber ticks on the seek bar, and in exported videos (untick *Show my notes in the video* to leave them out).

**Bigger text:** ⚙ Settings → *Your notes* → **Note text size** (100–300%, default 180%). The highway makes room on the right for bigger notes.

**Read aloud:** tick **Read notes aloud** in the right panel (or press **R**). Each note is spoken by your computer's built-in voice shortly before its beat (1 s by default, adjustable in Settings along with the voice, volume and speed). Spoken notes are live only and can't be recorded into exported videos.

Notes are saved next to the song: as `drum-notes.json` inside a song folder, or as `<Song name>.drum-notes.json` beside a `.sng` file. Either way they travel with the song. If Chrome can't write there, they're kept in the browser until it can.

## Rock Band 3 songs (Rhythmverse)
Rhythmverse has two kinds of downloads; both work:
- **Clone Hero zips**: imported like any other zip (packed into a `.sng`).
- **Rock Band 3 files** (Xbox "CON" files, usually named `..._rb3con` with no extension): imported **as-is** into your Songs folder; the app reads them directly. You can also just copy them into the Songs folder and click **⟳ Rescan**. Packs with several songs show up as separate songs.
  - The audio is a multitrack: when the drum channels really contain drums, you get the drums-in-mix slider and a true drumless backing track. Many customs put the whole song on one pair of channels; those play as **full mix only** (the app checks the channels and tags them).
  - Album art, sections, all difficulties and Pro Drums cymbals/toms come from the file. Notes are saved next to it as `<file>.drum-notes.json`.
  - Full-mix songs whose two channels are both centred are played back in stereo again (left/right).
  - Not supported: official Rock Band DLC with encrypted audio (you'll get a clear message), and PS3 `.pkg` files.

## Metronome on songs recorded without a click
Some charts (often Rock Band customs) use one fixed tempo while the band speeds up and slows down. The notes still match the music, but the chart's beat grid, and so the metronome, drifts off.
When a song opens, the app compares the chart's grid with the band's real beat (found from the drum notes and the audio). If the grid is more than about 35 ms off, the metronome, the beat lines and note snapping follow the band instead; where a kick or snare lands right on the beat, the click lands exactly on it. A message says so when this happens. Charts with a good tempo map (most Enchor/Harmonix charts) are left alone.
Turn it off in Settings → Metronome → "Follow the band when a chart's beat grid drifts".

## Drumless backing track on a second output (for recording covers)
While you hear the normal mix (song + drums at your level + metronome + spoken notes), the app can send the **song without drums, metronome or voice**, in sync, to another output. Plug that output into your mixer (e.g. a spare stereo pair on a USB mixer) and record it next to your drum mics.

⚙ Settings → **Audio outputs**:
- **Main output**: where your in-ear mix goes (e.g. the headphone jack → your mixer).
- **Drumless backing track**:
  - **More jacks on main output**: uses extra channels of the same sound card. Sync is sample-exact. Set the card to 5.1 or 7.1 in Windows first: *Control Panel → Sound → Playback →* select the card *→ Configure → 5.1 / 7.1 Surround*, then reload the page. **Outputs 5–6 = rear (black jack)**, 7–8 = side (grey). Avoid 3–4 (center/sub).
  - **Another output**: any other output device (a second sound card, a USB interface, or Realtek's separate front/rear devices). The app lines both up and keeps them in sync automatically; *Fine-tune sync* nudges the backing in ms if needed.
- **Backing level** sets its volume (it doesn't follow the overall volume or drum slider).
- Click **🔎 Find audio outputs** to list device names (Chrome asks for microphone permission just to show the names; nothing is recorded).
- Spoken notes always go to the Windows default output, so make that your in-ear output. Turn off "Speaker fill" / room-correction effects so nothing leaks onto the backing jack.
- Songs without a separate drum track can't make a drumless version: the backing output then plays the clean full mix (still no metronome or voice).
- If the sound ever drops out (USB hiccup, Windows switching devices), the app notices within a couple of seconds, rebuilds its audio and carries on from the same spot. **🔄 Reconnect audio** (right panel or Settings) does the same by hand. Settings shows a short log of what happened.

## Settings (⚙ in the player)
- **Overall volume** 0–150% (soft-limited above 100%; doesn't affect exports).
- **Metronome**: on/off, volume, accent on beat 1. Follows the chart's tempo map and counts you in.
- **Difficulty**, **note speed**, **highway width** (as a % of screen height; it never goes under the side panels), drum names, measure numbers, Expert+ double kick, whether panels dim while playing, and whether 5-lane charts keep 5 lanes.
- **System latency** (this computer) and **song sync offset** (this song): if notes cross the line before you hear them, raise it; if after, lower it.

## Exporting
In the player, **⚙ Settings → Export**:
- **Video (MP4)**: choose **16:9** (1920×1080 or 1280×720) for a laptop/TV, or **9:16** (1080×1920 or 720×1280) for your phone. 60 or 30 fps, H.264 + AAC, 3 s count-in. 16:9 files are named `Artist - Title (16x9).mp4` so they don't clash with your existing phone videos. 9:16 files keep the old names.
- **Audio as heard / Clean audio / Clean audio, no drums (WAV)**: same as the phone version.

In the library, tick songs and use **⬇ Export selected** to batch-export into one folder. It skips files that already exist, and the format you pick applies to the whole batch.

## Library
- Sort by **Newest**, **Artist**, **Title**, **Difficulty** (drum difficulty, easiest first) or **Drum stem** (songs with a separate drum track first, then full-mix-only songs).
- **⛶ Full screen** in the top bar, or press **F**. Arrow keys, Enter and Space pick songs; **/** searches.

## Playlists
The left column of the library lists **All songs** and your playlists. Use **＋ New playlist** to make one, and **＋** on a song to add it. Inside a playlist, **−** removes a song from that playlist only. **⏭ Next** in the player moves through the playlist.

## How sync works
- Chart timing comes from the MIDI/chart tempo map, plus `delay` from song.ini, plus your per-song nudge.
- Live playback removes the browser-reported output latency, then your system latency setting.
- Exports render each frame at an exact timestamp, and the audio codec delay is measured and compensated on every export.

## Installing as an app (optional)
Served over https (e.g. Netlify Drop or GitHub Pages, same as the phone version), Chrome/Edge show an **Install** icon in the address bar. It then runs in its own window and works offline. Opening `index.html` directly works fine without installing.

## Song files
No songs are included. Charts are made by the community; get them from sites such as [Enchor](https://www.enchor.us/) or [Rhythmverse](https://rhythmverse.co/) and keep them in your own Songs folder. Don't add song files to this repository (the `.gitignore` blocks the common types).
