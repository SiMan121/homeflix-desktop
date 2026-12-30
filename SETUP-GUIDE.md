# HomeFlix 2.0 setup guide: your own media server, reachable from anywhere

What you end up with:
- Your laptop at home runs **HomeFlix** all day, hidden in the system tray.
- Your **iPhone app** logs in to it from anywhere (home Wi-Fi, school, cellular) and streams your movies, shows, home videos and photos.
- Connections go through **Tailscale** (free). It is a private, encrypted link between your own devices. You do **not** change any router settings and nothing is open to the public internet.

Do the parts in order. Total time: about 45 minutes the first time (most of it is waiting for downloads and the iPhone build).

---

## Part 1. Install HomeFlix 2.0 on the laptop

1. Unzip `homeflix.zip` somewhere permanent, for example `Documents\homeflix`.
2. Make sure **Node.js (LTS)** is installed (https://nodejs.org). If you built HomeFlix before, it already is.
3. Double-click **`build.bat`**. Wait for it to finish (a few minutes). A `dist` folder opens.
4. Run **`HomeFlix Setup 3.3.0.exe`** and finish the installer. It installs over the old version; your folders, settings and Continue Watching are kept.
5. Open **HomeFlix** from the Start menu.
6. If your folders are not set yet: click the **⚙** icon, add your Movie, TV, Home video and **Music** folders, paste your TMDB key if you have one, click **Save & scan**.

You will now see a small HomeFlix icon in the system tray (bottom-right of the taskbar; it may be under the **^** arrow). **Closing the window does not stop HomeFlix.** It keeps running. To really quit, right-click the tray icon and choose **Quit**.

## Part 2. Make the laptop stay on and reachable

1. Open the folder where you unzipped HomeFlix.
2. Right-click **`Server setup (run as administrator).bat`** and choose **Run as administrator**. Click **Yes**.
3. It does two things and prints "Done" for each:
   - lets phones reach HomeFlix **only** through Tailscale and your home Wi-Fi (not the public internet);
   - stops the laptop from sleeping while it is plugged in, and makes closing the lid do nothing while plugged in.
4. **Keep the laptop plugged in** and leave it logged in to Windows. (If it is on battery, Windows may still sleep it.)
5. In the HomeFlix tray menu, make sure **Start with Windows** and **Keep this computer awake** are both ticked (they are by default).

Tip: after a Windows update restarts the laptop, HomeFlix starts by itself once you sign in to Windows.

## Part 3. Tailscale on the laptop

1. Go to **https://tailscale.com/download** and download **Tailscale for Windows**. Install it.
2. When it opens, click **Log in**. Pick a way to sign in (Google, Microsoft, Apple or GitHub). **Remember which one you used. Your phone must use exactly the same account.**
3. A Tailscale icon appears in the system tray. When it says it is connected, you are done.
4. Open Tailscale's menu (click its tray icon) → **Preferences** (or **Settings**) and turn on **Run unattended** if you see it. This keeps it connected even when nobody is logged in.
5. **Important, so it never drops after 6 months:** open **https://login.tailscale.com/admin/machines** in a browser, find your laptop in the list, click the **⋯** (three dots) at the right → **Disable key expiry**.

## Part 4. Make your account and turn on remote access

1. In HomeFlix on the laptop click **⚙ Settings** and scroll down to **Remote access (phone, anywhere)**.
2. Under **Accounts**, type a **name** (for example `Silas`) and a **password of 8 or more characters** (use something nobody can guess; this is what protects your videos). Leave **Administrator** ticked for yourself. Click **Add account**.
3. Click **Turn on remote access**. It now says **✅ Remote access is ON**.
4. HomeFlix lists addresses to use, for example:
   - `Anywhere (Tailscale name): http://your-laptop.tail1234.ts.net:38245`
   - `Anywhere (Tailscale address): http://100.101.102.103:38245`
   - `At home only (same Wi-Fi): http://192.168.1.20:38245`
   The first two work from anywhere. **Click the copy button next to the Tailscale name** and send it to yourself (or write it down).
5. Optional: add accounts for family (leave Administrator unticked). Each person gets their own Continue Watching.

## Part 5. Tailscale on the iPhone

1. Open the **App Store**, search **Tailscale**, install it.
2. Open it, tap **Log in**, and sign in with the **same account** as the laptop.
3. Tap **Allow** when it asks to add a VPN configuration, and enter your passcode.
4. Turn the big switch **on**. You will see your laptop in the device list. A small **VPN** badge shows at the top of the iPhone screen when it is on. Leave Tailscale on whenever you want to watch.

Quick test: open **Safari** on the iPhone and go to `http://YOUR-ADDRESS:38245` (the Tailscale name or address from Part 4). You should see the HomeFlix login page. If you do, the connection works. You can even use this as your player: tap Share → **Add to Home Screen**.

## Part 6. Build the iPhone app (GitHub)

You only need this part for the real app. (The Safari page from Part 5 works in the meantime.)

1. Unzip `homeflix-iphone.zip`.
2. Go to **https://github.com** and sign in. Open your existing `homeflix-iphone` repository (or make a new **Private** one called `homeflix-iphone` if you deleted it).
3. Click **Add file → Upload files**.
4. Open the unzipped `homeflix-iphone` folder, press **Ctrl+A** to select everything inside it (including the `.github` and `HomeFlix` folders and `project.yml`), and **drag it all onto the GitHub page**. Wait for every file to finish.
   - If the `.github` folder did not upload: click **Add file → Create new file**, type `.github/workflows/build-ios.yml` as the name, paste in the contents of that file from the download, and commit.
5. Scroll down and click **Commit changes**. (This replaces the old files with the new ones.)
6. Click the **Actions** tab. A build called **Build HomeFlix iPhone app** starts (if not, click it and **Run workflow**). Wait 5 to 10 minutes for a **green check**.
7. Click the finished run, scroll to **Artifacts**, click **HomeFlix-ipa**, and unzip the download. Inside is **HomeFlix.ipa**.
8. If the run shows a red X: click it, copy the red error text, and send it to me. I will fix it.

## Part 7. Put the app on the iPhone (Sideloadly)

If you already did this for the old HomeFlix, the steps are the same; installing over the old app keeps its data.

1. On the PC, install **iTunes** and **iCloud** from apple.com (the Apple website versions, not the Microsoft Store ones) and **Sideloadly** from https://sideloadly.io.
2. Plug in the iPhone, unlock it, tap **Trust**.
3. Open Sideloadly, drag **HomeFlix.ipa** into it, type your Apple ID, click **Start**.
4. On the iPhone: **Settings → Privacy & Security → Developer Mode → On** (the phone restarts), then **Settings → General → VPN & Device Management →** your Apple ID **→ Trust**.
5. **With a free Apple ID the app stops opening after 7 days.** Plug in and press **Start** in Sideloadly again to renew it. Your login and settings stay.

## Part 8. Connect the app to your server

1. Make sure **Tailscale is ON** on the iPhone (VPN badge at the top).
2. Open **HomeFlix**. The first screen is **Connect to your HomeFlix server**.
3. **Server address:** the Tailscale name from Part 4, for example `your-laptop.tail1234.ts.net` (or the `100.…` address). If you leave out the `:38245` the app adds it for you.
4. **User name** and **Password:** the account you made in Part 4. Tap **Connect**.
5. You are in. There are tabs for **Home, Movies, TV, Music and Videos** (Photos sit inside Videos), with Continue Watching on Home. Tap anything to play. You stay logged in; the app checks the login each time it opens.

Using it:
- **Music** tab: albums, artists, songs and playlists. A player bar stays above the tabs, and music **keeps playing with the screen locked**, with lock-screen and AirPods controls. Missing covers and artist photos fill in automatically when the artist and album name are recognised; your own covers always win, and on the PC you can switch it off per album or for everything (see README).
- **Continue Watching** is the same on your phone and your laptop.
- **Shuffle Vertical Videos** on the Home tab plays reels from your whole server. Inside any Videos folder, **Play as Reels** and **Shuffle** do the same for just that folder.
- The **gear on the Home tab** opens Settings: **Data saver** (plays at 720p, good for cellular), **Look for new files**, **Log out**, and **Use videos stored on this iPhone** (the old mode, which still works).
- New movies you add on the laptop show up by themselves within 20 minutes, or tap **Look for new files**.
- Not supported on the phone yet: subtitles and choosing a different sound track.

## What to expect

- Files that play natively (.mp4 with H.264/H.265 and AAC) start instantly and can be skipped anywhere.
- Files an iPhone cannot play (.mkv, AC3/DTS sound, etc.) are converted on the laptop as you watch. The first seconds take a moment, and jumping far ahead pauses briefly. Converting uses the laptop's processor; it handles one or two streams at once.
- Upload speed matters: the laptop's home internet **upload** speed is what limits quality away from home. Roughly 5 Mbit/s upload is fine for 720p, 10+ Mbit/s for 1080p. Use **Data saver** on a slow connection.

## Troubleshooting

| Problem | Fix |
|---|---|
| The app says it can't reach the server | Check **Tailscale is ON** on the phone (VPN badge at the top). Check the laptop is on, plugged in, and the tray icon is there. Check the address and the `:38245`. |
| "Wrong name or password" | Passwords are case sensitive. After 6 wrong tries the phone is locked out for 15 minutes. You can reset a password in Settings → Remote access (🔑 button). |
| Works at home but not away | You are using the `192.168…` address. Use the Tailscale name or `100.…` address instead. |
| Safari page loads but the app doesn't | Open the app → Settings → check the address has no spaces. Log out and in again. |
| The laptop went to sleep | Run `Server setup (run as administrator).bat` again. Check Windows **Settings → System → Power**: Screen and sleep → "When plugged in, put my device to sleep after" = **Never**. |
| Windows asked about the firewall | Allow **Private** and **Public** networks, or just run the setup `.bat`, which sets it up safely. |
| Picture but no sound | Wait a few seconds: HomeFlix converts the sound by itself. |
| A new movie is missing | Phone: Settings → Look for new files. Laptop: click ⟳. |
| App stops opening after a week | Free Apple ID limit. Reconnect the phone to the PC and press Start in Sideloadly. |

## Keeping it safe

- Only people with a name and password can get in. Passwords are stored scrambled (not readable) on the laptop.
- Do **not** forward port 38245 on your router. Tailscale makes that unnecessary, and without it strangers could try passwords.
- Settings, folders and accounts can only be changed from the HomeFlix window on the laptop itself, never from a phone.
- To stop all remote access at any time: Settings → Remote access → **Turn off**, or Quit from the tray.
