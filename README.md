# HomeFlix

Your own private "Netflix": a media server for the movies, TV shows, home videos and photos on your computer.
Leave it running on a laptop at home, and watch from your phone anywhere (secure, through Tailscale).
Nothing is uploaded to any company. Your videos stay on your computer and are streamed to you.

**Start with `SETUP-GUIDE.md`** (very detailed, step by step). It covers the laptop, Tailscale, accounts and the iPhone app.
(The iPhone app is the separate `homeflix-iphone` download. It can also play videos stored on the phone itself.)

## 1. Make the Windows app (.exe)  ·  one time, about 5 minutes

1. Install **Node.js** (the LTS version) from https://nodejs.org if you don't have it.
2. Unzip this folder somewhere (like your Documents).
3. Double-click **`build.bat`**. It downloads what it needs and builds the installer.
   The first run takes a few minutes and downloads a few hundred MB.
4. When it finishes, a `dist` folder opens. Run **HomeFlix Setup 3.3.0.exe** inside it.
5. Open **HomeFlix** from your Start menu or desktop.

Updating from an older version? Run `build.bat` again and install over the old one. Your folders, settings and "Continue Watching" are kept. (Version 1.4.0 removes the old Wi-Fi/PIN phone feature.)

Notes:
- Windows may show "Windows protected your PC" because the app isn't from a registered publisher.
  Click **More info → Run anyway**. It's your own app that you just built.
- If `build.bat` says **"Cannot create symbolic link"**, turn on Developer Mode
  (Windows Settings → System → For developers) and run `build.bat` again.
- ffmpeg is bundled inside the app. You do not need to install it separately.

## 2. First launch

Click the **⚙** (Settings) icon at the top right:
1. **Add folder…** under Movies and under TV Shows, and pick the folders with your files.
2. (Optional) paste a TMDB API key for posters, descriptions and ratings (see below).
3. **Save & scan.**

Added new files later? Click the **⟳** button. (Shift+click re-fetches all info.)


## Server mode (watch from anywhere)

HomeFlix 2.0 is built to stay on:
- Closing the window keeps HomeFlix running in the **system tray** (bottom-right of the taskbar, maybe under the ^ arrow). Right-click the tray icon for **Open**, **Start with Windows**, **Keep this computer awake** and **Quit**.
- It starts with Windows by default and keeps the computer awake (the screen may still turn off).
- It looks for new files by itself every 20 minutes.
- **⚙ Settings → Remote access** is where you make accounts and turn remote access on. Until you do, HomeFlix only answers on this computer.
- Every person has their own login and their own "Continue Watching", shared between that person's phone and computer.
- Phones connect through **Tailscale** (free): no router changes, nothing exposed to the internet.
- Accounts marked *administrator* can also fix matches and delete photos from a phone. Settings and folders can only be changed on the computer itself.
- Remote streaming converts only what a device cannot play, and sound stays smooth. On a phone, the app's **Data saver** plays at 720p.
- `Server setup (run as administrator).bat` does the one-time Windows setup: allows phones in through Tailscale and your home Wi-Fi only (nothing else), and stops the laptop sleeping while plugged in.

## Music

Songs live in their own **Music** tab, on the computer and on the phone.
1. **⚙ Settings → Music folders → Add folder…** and pick your music folder (subfolders are included). Save & scan.
2. The first scan reads every song's tags (title, artist, album, track number, year) and can take a few minutes for a big collection. It happens once; after that only new songs are read. You can use the tab while it works.
3. Browse by **Albums, Artists, Songs or Playlists**. Click an album to open it, **▶ Play** or **🔀 Shuffle**. Use the buttons beside a song for **play next**, **add to queue** and **add to playlist**.
4. The **player bar** stays at the bottom while you browse other tabs. Keyboard media keys work. The queue (☰) shows what is next. It remembers your queue if you close the window.
5. **Covers** come from the picture inside the song files, or a `cover.jpg` / `folder.jpg` in the album folder.
6. Works with mp3, m4a, aac, flac, wav, ogg, opus, wma, aiff. If a device cannot play a format (for example .ogg on an iPhone), HomeFlix converts that song on the fly.
7. Songs with no tags are filed by their folders: `Music/Artist/Album/01 Song.mp3`.
8. **Playlists belong to your account**, so your phone and computer share them.

### Album covers and artist photos (new in 2.2)
HomeFlix fills in missing pictures automatically, but only when it is sure.
- **Your own pictures always win:** art embedded in the song files, `cover.jpg`/`folder.jpg` in the album folder, and `artist.jpg` in the artist folder are used first. Auto-fill never replaces them. If you add your own later, the downloaded one is removed.
- It only downloads a picture when **both the artist and the album name match exactly** (ignoring capitals, punctuation and things like "(Deluxe Edition)") in Deezer's catalogue. Anything it is not sure about is left alone, so your own recordings and albums stay as they are. Albums called "Unknown Album", "Various Artists" etc. are skipped.
- **Per album / artist off switch:** open an album or artist page on the PC (as admin) and click **Don't auto-fill this cover** (or **photo**). **Look up again** retries; **Allow auto-fill again** undoes the switch.
- **Everything off:** Settings → Music pictures → untick *Look up album covers and artist photos online*.
- Privacy: only the artist and album **names** are sent to Deezer (no key, no account). Your files are never uploaded.
- Needs the computer to be online. Misses are retried after 30 days.

Starting a video pauses the music. Music only plays while the app is open on the PC; on the phone it keeps playing with the screen locked.

## Home videos (the "Videos" tab)

Home videos get their own tab, separate from Movies and TV Shows. They never show up on Home, in search, or in Continue Watching on the other tabs, and they are **never looked up online**, so they can't be mistaken for old movies.

1. **⚙ Settings → Home video folders → Add folder…** and pick your main videos folder. Save & scan.
2. Open the **Videos** tab. Each subfolder is a tile; click it to go inside (a breadcrumb at the top takes you back).
3. Each folder has its own sort menu: **Newest first, Oldest first, A–Z**. HomeFlix remembers the choice per folder.
4. Covers are the same preview picture Windows Explorer shows (for .mp4, .mov, .wmv, .avi, .mpg). If Windows has none, or for other types like .mkv, HomeFlix grabs a frame from the video.

Hover your mouse over a video for a moment and it flips through snapshots taken across the whole video, with a bar along the bottom showing how far through you are, so you can tell which video is which. This needs ffmpeg, which is bundled in the app.

In each folder, horizontal and vertical videos are listed in separate groups, each video has a small **Horizontal** or **Vertical** tag, and vertical ones are shown as tall tiles. (HomeFlix works this out in the background the first time, so the tags can take a moment to appear.)

**Photos:** photos (.jpg, .png, .webp, .gif, .bmp, .avif) inside your video folders are found too, and kept apart from the videos. If a folder has subfolders called **Videos** and **Photos** (also "Pictures", "Images", "Clips"), those two show up first under **In this folder**, so videos and photos never get mixed together. Click a photo to open it full screen, then use the **← and → arrow keys** to go to the previous or next photo (Home/End jump to the first or last, **F** is fullscreen, **Esc** closes). The order follows the sort menu. **Deleting photos:** while viewing a photo, press **Delete** (or click **🗑 Delete** at the top left). HomeFlix asks once: **Enter** confirms, **Esc** cancels. The photo goes to the **Windows Recycle Bin**, so you can restore it from there, and HomeFlix jumps to the next photo so you can keep going. If Windows has no Recycle Bin for that drive (some USB or network drives), the photo is moved into a folder called `_HomeFlix Deleted` inside your video folder instead, and HomeFlix tells you. You can empty that folder yourself. Only photos inside your video folders can be deleted this way.

iPhone **.heic** photos can't be shown, so save or export them as .jpg first.

**Photos while a video plays:** while a video is playing, click **🖼 Photos + video** at the top (or press **P**). The video shrinks to a small window in the bottom-right corner and keeps playing, and the photos from that video's folder (for example the Photos folder next to its Videos folder) open full screen so you can use the arrow keys. Press **Esc** to close the photos and browse the Videos tab with the video still playing in the corner, and click any other photo to view it. In the small window, **⤢** makes the video full screen again, **✕** closes it, and **Space** pauses it while you look at photos.

On the Videos page, the **Continue Watching** row has a **Clear** button that empties it. Your videos are not touched.

A folder added as a video folder is skipped when scanning Movies and TV Shows, so nothing is listed twice.

## 3. Posters, descriptions, ratings (free)

Make a free account at https://www.themoviedb.org, open Settings → API, copy the **API Key**,
and paste it into HomeFlix Settings. Covers download in the background.
Without a key you still get a working library with colored placeholder covers.
You can also use your own art: put `poster.jpg` next to a movie (or `Moviename.jpg`), or `poster.jpg` in a show's folder.

This product uses the TMDB API but is not endorsed or certified by TMDB.

### Wrong movie or show? Pick the right one

If HomeFlix shows the wrong cover or info (say the 2024 *Beetlejuice Beetlejuice* instead of the 1988 *Beetlejuice*), open the movie or show, click **✎ Fix match**, search, and click the right one. HomeFlix remembers your choice. **Use automatic match** undoes it. This needs your TMDB key.
Putting the year in the file name, like `Beetlejuice (1988).mkv`, also helps.

## 4. How to name your files

Movies, anywhere under a movie folder:

    Movies/Inception (2010)/Inception.2010.1080p.mkv
    Movies/The Matrix (1999).mp4

TV shows, one folder per show:

    TV Shows/Breaking Bad/Season 1/Breaking.Bad.S01E01.mkv
    TV Shows/Severance/Severance - S01E02 - Half Loop.mp4

Titles come from the names, so accurate names (with the year for movies) match best.
A `.srt` file with the same name as a video is loaded as subtitles.

## 5. About video formats

HomeFlix plays a file directly whenever the device can, which is fastest. Otherwise it converts the video on the fly in small
6-second pieces, so **any file plays and you can still skip anywhere**.
- Converted playback uses your computer's processor while you watch. Starting a converted movie, or skipping far ahead, takes a few seconds.
- For the smoothest experience, you can convert files once to `.mp4` (H.264 video + AAC audio) with HandBrake.

**No sound on a file?** Some .mkv files (often Blu-ray rips) use a sound format the player can't decode (AC3, DTS, E-AC3, TrueHD), so you would get picture but silence. HomeFlix notices after a few seconds and switches to a converted stream by itself, keeping your place. The sound is converted continuously, so there is no popping. You can also click **🔇 No sound?** to do it by hand. Converted playback uses your computer's processor (a few seconds to start; jumping far ahead takes a moment). If you would rather convert a file once for good, drag it onto `Fix sound (drag a movie onto me).bat`.

## Extras

- Player keys on the computer: Space = pause, ←/→ = 10 s, ↑/↓ = volume, F = fullscreen, M = mute, Esc = back. F11 = fullscreen window.
- Your settings and downloaded covers live in `%APPDATA%\HomeFlix`.

## Developer notes

- `npm start` runs the desktop app without building an installer.
- `start.bat` / `start.command` (or `node server.js`) run the browser version, configured by `config.json`.
- Third-party code in `public/`: hls.js (Apache-2.0, see `LICENSE-hls.js.txt`) and qrcode-generator (MIT, header inside the file).

## New in 3.0
- **Phone playback fix:** files an iPhone cannot show (HEVC tagged `hev1`, 10-bit H.264, DivX/XviD) are now converted automatically instead of showing the QuickTime logo with sound only.
- **People & permissions (admin):** Settings → People. For each person choose Movies, TV, Music, Videos, Photos and Downloads, reset passwords, make or remove admins, disable or delete accounts. Works from any device when you are signed in as admin.
- **Files (admin):** a Files tab to browse your library folders, make folders, rename, move, delete (goes to a `.homeflix-trash` folder inside that library folder; "Empty trash" removes it for good) and upload files from any browser or the phone app. Only video, audio, picture and subtitle files can be uploaded.
- **Downloads for offline use:** the phone app can save movies, episodes, videos and songs. Files the phone cannot play are converted on the laptop first (one at a time; results are kept 7 days in `cache/dl`).

### Home and Away on the phone (3.0.3)
The phone app opens on a screen with two big buttons. **Home** uses the laptop's Wi-Fi address (no VPN needed while you are on your home Wi-Fi). **Away** uses the Tailscale address. Both are listed on the laptop under HomeFlix → Settings → Remote access (the first is labelled "Home address", the second "Away address"). Remote access must be switched on for either to work. Your sign-in is kept when you switch between them.

### Using HomeFlix in a web browser from anywhere, without Tailscale on that device (optional)
Tailscale Funnel gives HomeFlix a public https address. Anyone who knows it can reach the sign-in page, so use a long, unique password and turn it off when you do not need it.
1. Laptop: HomeFlix → Settings → Remote access ON (and an account with a strong password).
2. Tailscale admin page (login.tailscale.com/admin/dns): turn on MagicDNS and HTTPS Certificates.
3. Laptop, Command Prompt: `tailscale funnel --bg 38245`. The first time it prints a link to allow Funnel; open it, approve, run the command again. It prints your address, like `https://laptop.tail1234.ts.net`.
4. In any browser open that address and sign in. Turn it off with `tailscale funnel reset`.

## New in 3.1: colours
Black and red is the new default look. To change it: HomeFlix → Settings → **Appearance** (admin only): pick a preset or choose your own Background, Cards, Accent and Text colours. It applies at once in the browser and the phone app copies it the next time it connects. "Back to black & red" resets it. The phone app icon is changed on the phone (Settings → App icon); iOS only allows ready-made icons that are built into the app.

## New in 3.2: equalizer and wishlist
- **Equalizer** (Music tab → 🎚 Equalizer, or the 🎚 button on the player bar): 10 bands, presets and a volume trim. It is saved per device, so the browser and the phone each keep their own settings.
- **Wishlist** (Movies tab and Music tab → ♡ Wishlist): search for a movie or album, tap ♡ Add, and it is kept on your account (the same list on the computer, browser and phone). "Find a copy" opens a web search so you can go buy it. Items you already own show "In your library". Movies are searched on TMDB with the API key you put in Settings; albums are searched on Deezer's free catalogue. The computer needs internet for that.

## Fix match choices are kept (3.2.2)
Covers you fix with "Fix match" are remembered by movie title and year as well as by file, and a second copy is kept in `Documents`-level folder `HomeFlix backup` in your user folder (`%USERPROFILE%\HomeFlix backup\matches.json`). Updating, reinstalling, renaming or moving a movie file no longer resets them.

## New in 3.3: watchlists and "pick one for me"
Every account has its own **movie watchlist** and **TV watchlist**. Open any movie or show and tap **＋ Watchlist**. In the Movies and TV Shows tabs, **🎲 Watchlist** shows your list, and **Pick one for me** chooses something at random (then Watch it, Details or Pick again). The list is saved on the computer, so the browser and the phone share it, and it survives renaming or moving files.

## Apple TV
Open a movie or song on the iPhone app and tap the **AirPlay** button to send it to an Apple TV (or any AirPlay TV). The phone only sets it up; the TV plays straight from your computer. A separate Apple TV app is not included (see the note in the chat).

## Change library folders from your phone (3.3)
iPhone app → Settings → Administration → **Library folders** (admins only). Add or remove the folders HomeFlix scans for Movies, TV, home videos and music. "Add a folder…" lets you browse the folders on the computer and tap **Use this folder**; HomeFlix rescans straight away. Removing a folder never deletes your files. Whole drives and Windows system folders are refused.

## Preview videos on a phone (3.3)
There is no hover on a touch screen, so **touch and hold a video cover** to preview it: it flips through snapshots from across the video until you let go. A quick tap still plays it. This works in the iPhone app (Videos tab) and in a phone browser.


## Updating (3.4 and newer)

HomeFlix updates itself. About 20 seconds after it starts, and every 6 hours after that, it checks GitHub for a newer
version and downloads it quietly. When it is ready, the tray icon's menu shows **Restart to update to X**. If you ignore
it, the update installs the next time HomeFlix quits. Your settings, accounts and covers are kept.

To publish a new version: change `"version"` in `package.json` and push to `main`. GitHub builds the installer
(`.github/workflows/release.yml`) and publishes it as a release. No unzipping, no `build.bat`.

`build.bat` still works if you ever want to build the installer on your own computer.

## New in 3.5

- **Album lists** (Music > Albums): make your own rows of albums, like collections in Steam. Drag the dots next to a list's name to move the whole list, drag albums inside a list or into another one, or press **Rearrange** for arrow buttons. The + on any album adds it to a list. Lists belong to your account and show up on the phone and the TV.
- **Songs flow into each other.** The next song is fetched while the current one plays and starts exactly when it ends.
- **Sleeping drives:** the server reads the next two songs into memory ahead of time, so only the very first song has to wait for a drive to wake up. A sleeping drive no longer holds up the rest of HomeFlix either.
- Every row keeps its space on the left.
