# Connecting an iPhone

[한국어](iphone.md) · [All user guides](README.md)

The iPhone app reaches the IAMCEO server on your Mac through [Tailscale](https://tailscale.com). No ports are opened and the connection goes through no relay. The only server the developer runs is the notification relay that hands iPhone notifications to Apple (see [Notifications](#notifications)).

## What you need

- **The iPhone app:** [get it on the App Store](https://apps.apple.com/app/id6831782194). iPhone only, iOS 17 or later; iPad is not supported.
- **Tailscale:** install it on the Mac and the iPhone, sign in with the **same account** and turn it on.
- **MagicDNS:** MagicDNS must be on in the DNS settings of the Tailscale admin console (a new tailnet has it on from the start). The iPhone blocks unencrypted connections to numeric `100.x.x.x` addresses, so the app connects through the `<device name>.<tailnet>.ts.net` name. If Tailscale is off or the name address cannot be found, the QR code window in the Mac app says what to turn on instead of showing a QR code (0.4.0 and later).
- **The Mac server must be running.** Press **Start on this Mac** once in the Mac app and the server starts whenever the Mac does.

## Connecting

1. In the Mac app, open **Settings → Connection → Connect iPhone**. A pairing QR code appears.
2. On the iPhone app's first screen, tap **Scan QR** and point it at the QR code. Pointing the iPhone's own Camera at it and tapping the banner works too.
3. The iPhone app shows the address it is about to connect to. Confirm only when the QR code came from the settings on your own Mac and the address is that Mac. Do not connect with a link you got elsewhere. If it is already connected to another Mac, it says this would replace it.

The pairing QR code does not contain the access code. It holds a one-time code that expires after five minutes, and **a key for that device alone** goes only to the device that used it. When it expires, press **New QR**. The app does not open links that point anywhere other than a Tailscale address.

## Connected devices

**Settings → Connection → Connected devices** lists what is connected to the server. The Mac app and the iPhone app show the same list.

- Each device connected with a QR code has its own row: its name, when it last connected and when it was paired. The device you are using is marked **This device**. **Disconnect** cuts off that device alone, at once; the others stay connected. To use a disconnected device again, connect it with a new QR code.
- **Only the app on the Mac that runs the server can disconnect other devices.** On an iPhone or another Mac, only your own row (**This device**) has **Disconnect**, and the list ends with "Other devices can be disconnected on the Mac that runs the server." Disconnecting your own row removes the key stored on this device and returns to the connection screen (your drafts stay). This keeps one lost or stolen device from disconnecting the rest → [Security](../security.en.md#what-is-blocked)
- The **Shared access code** row is the app on this Mac, any device where the code was typed in, and an iPhone paired before devices had their own keys. That row cannot be cut off one device at a time; changing the access code on the Mac cuts it off. Reconnecting an older iPhone once with a new QR code moves it to a row of its own.
- **Recent failed attempts** counts tries in the last 7 days with a wrong code or the key of a disconnected device. Only the address and time are kept, never the code.

Instead of the QR code you can type the address and the access code (**Enter the address and access code** on the iPhone app's first screen). Copy the command at the bottom of the connection screen and run it in a terminal on the Mac: it prints the address and the access code. When the app knows that Mac's server runs from inside the app (it connected to it before, or it is the Mac app on that same Mac), the command uses that path; when it does not know yet, it also uses the path inside the app (`/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo open`). On a Mac that runs the server from source without the app, run `iamceo open` instead → [Getting started](getting-started.en.md#the-command-line-tool)

To change the app language before you connect, use the **Language** menu at the bottom of the first screen, next to the privacy policy, and pick Automatic, 한국어 or English. The new language shows after you close the app completely and open it again → [Getting started](getting-started.en.md#app-language)

## HTTPS address (optional)

By default Tailscale encrypts the link between the iPhone and the Mac, and the app connects over it with a plain address (`http://<device name>.<tailnet>.ts.net:7878`). If you want the app's own connection encrypted as well, you can use an HTTPS address.

- **Turning it on:** in the Mac app, under **Settings → Connection → Connect iPhone**, press **Turn on** on the **HTTPS address** row and confirm. The server opens HTTPS (port 443) on this Mac's Tailscale with `tailscale serve` and hands it to the IAMCEO server. Only devices in the same tailnet can reach it; nothing is opened to the internet. The first time can take about a minute while the certificate is issued. The server never turns this on by itself, because it changes your Tailscale settings.
- **After that:** the first address in every new pairing QR code is `https://<device name>.<tailnet>.ts.net`, so newly paired iPhones connect over HTTPS. iPhones that are already connected stay connected on their current address; pairing one again with a new QR code moves it to HTTPS.
- **If it says HTTPS can't be turned on:** follow the message. The most common cause is that HTTPS certificates are off for the tailnet. Turn on **MagicDNS** and **HTTPS Certificates** in the [DNS settings of the Tailscale admin console](https://login.tailscale.com/admin/dns) and press it again (the row's **Tailscale admin console** button opens that page). If something else already uses HTTPS (443) on this Mac, IAMCEO leaves it alone and does not turn on the HTTPS address.
- **Turning it off:** press **Turn off** in the same place. Only the Tailscale setting the server made is removed. iPhones connected through the HTTPS address are cut off; pair them again with a new QR code.
- Turning it on and off works only from the app on the Mac that runs the server.

**Nothing is sent while the iPhone's Tailscale is off.** A plain address is encrypted only while Tailscale is on, so before sending a request to a plain address the iPhone app checks that this iPhone's Tailscale is on (by the tailnet address on the Tailscale tunnel; a 100.x address from a carrier or another VPN alone does not count). If it is off, the app sends nothing and says so ("Tailscale is off on this iPhone, so nothing was sent"). It reconnects by itself once Tailscale is on. An iPhone connected through the HTTPS address is protected by HTTPS and does not need this check.

## Notifications

- **Mac:** works. Turn on **Settings → Notifications → Mac notifications** in the Mac app. It tells you about new decisions, prompts waiting for your approval or choice, finished and blocked reports, and to-dos for you.
- **iPhone:** works with the App Store app; turn notifications on in the iPhone app's Settings. When your Mac has no Apple push key for the app, the server hands each notification to the **notification relay** run by the developer, which sends it to Apple. The relay receives only the push token, the notification type (for a tool approval, a fixed category such as "delete" or "push"; for a new version of an AI tool, its name and version; when the assistant's AI changes, a category such as "switched" or "returned" and the names of the two AIs), the text language, random IDs and an expiry time, and stores none of them → [Privacy](../../PRIVACY.md). To turn the relay off, put `"pushRelay": false` in `~/.iamceo/config.json` and restart the server (the App Store app then gets no iPhone notifications). An app you build yourself sends with your own key → [native guide](../../native/README.md#iphone-apns-and-signing)
- **Messages from the assistant:** each one is announced. Most say "Your assistant Aing sent you a message."; one that reports finished or blocked work arrives as a finished or blocked notification instead (not at all if you turned that type off in notification settings). Finished and blocked staff reports are not announced separately, because the assistant passes them on.
- **Preview assistant messages (0.4.0 and later):** when on, notifications show the start of the message your assistant sent. It is off at first and set on each device: on iPhone under **Settings → Notifications → Get notifications on this iPhone**, on Mac under **Settings → Notifications → Mac notifications**. Message content may be visible on your Lock Screen; to hide it while the iPhone is locked, set **Notifications → Show Previews** to When Unlocked in iPhone Settings. You get only the fixed sentence in these cases: a decision or approval prompt was waiting for you when the message was sent; the message is about a decision or approval; it seems to contain a password or access code; you have already replied in that chat; or the iPhone cannot reach your Mac (Tailscale is off or the Mac is asleep).
- **If turning notifications on failed before**, update the server and then turn the notification switch on again in the iPhone app's settings (the first prompt does not come back).
- If notification settings say "The notification service is temporarily unavailable", the relay cannot be reached for now. The server sends again on its own; just wait.

A notification carries a fixed sentence and identifiers only, never conversation content. Even with Preview assistant messages on, the text does not go through Apple or the relay: the iPhone reads it directly from your Mac (if you turn on the Live Activity on the Lock Screen, current work and decision titles come through Apple; see Widgets & Lock Screen below). Tapping a notification never answers, approves or types anything for you. The fixed sentence is in that iPhone's app language, Korean or English. The server learns the language from the app's requests, and when it uses the notification relay it passes along that one language value (`ko` or `en`).

## Widgets & Lock Screen (0.3.4 and later)

Requires Mac server 0.3.4 or later. The app's Settings → Widgets & Lock Screen shows how to add them, with a preview.

- **IAMCEO widget:** your Mac's CPU, memory and storage, how many members are working, and what they are doing. It comes in Lock Screen and Home Screen sizes. For the round Lock Screen widget, you choose which value it shows.
- **AI limits widget:** how much of the 5-hour and weekly limits Claude, Codex and Gemini have used, and when they reset. The server collects what each tool reports while it runs, so a tool that hasn't run for a while keeps its older value, shown with its age.
- **Updates:** iOS decides how often widgets refresh, usually every 15 to 60 minutes. The time of the values is shown with them. Home Screen widgets also have a refresh button.
- **Live Activity on the Lock Screen:** once turned on, it stays on the Lock Screen and in the Dynamic Island and updates as work changes. It is off at first. While it is on, member and project names, current work and decision titles reach your iPhone through Apple's push service. iOS keeps it for up to 8 hours at a time. It is available only when your Mac holds the app's own Apple push key, so installs that use the notification relay don't show the switch.

## Switching or renewing AI accounts (0.2.8 and later)

When a usage limit hits or a sign-in expires, switch accounts from your iPhone without a Mac terminal. The Mac server must be 0.2.8 or later too.

1. In **Settings → AI models → AI accounts**, tap **Switch account** (or **Sign in** when signed out) for Claude Code, Codex or the Antigravity CLI (Gemini, from 0.2.10; its row appears when `agy` is installed on the Mac). Usage limit cards have the same button.
2. **Open sign-in page** opens Safari. Sign in with the account you want (if another account is already signed in, switch accounts on that page).
3. - **Claude Code:** after you sign in, the page shows a long code. Tap its copy button, come back to IAMCEO and tap the paste button, and you're done.
   - **Codex:** enter the one-time code the app shows (it's copied when you tap the button) on the page, and the app sees the sign-in finish by itself. The code works for 15 minutes. If the page says device code sign-in is off, turn on device code sign-in for Codex in ChatGPT settings, or run `codex login` in a terminal on the Mac.
   - **Antigravity CLI (Gemini):** before it starts, the sheet says **This also changes the Antigravity app and IDE account on this Mac** (the CLI, the app and the IDE extensions share one sign-in). Tap **Start sign-in**, pick your Google account on the sign-in page and allow access; the Antigravity page then shows an authorization code. Copy and paste it and you're done (pasting the whole address of the page you land on works too). The first-run setup (terms and data use) can't be done from the app: if the account row says **First-run setup not finished**, run `agy` once in Terminal on the Mac to finish it. If the CLI is set up with a Google Cloud project or an API key, sign in with `agy` in Terminal on the Mac.

After you sign in, every staff member using that CLI on that Mac uses the new account. Staff stopped at the limit reopen the same conversation with the new account right away and continue, and other staff reopen with the new account as soon as they finish their current work (right away if idle). Staff stopped by a sign-in error continue right away even if you sign in again with the same account. Gemini staff stopped at the sign-in or setup screen are left alone: open the terminal and finish that screen, and they reopen with the new account. If you close the sign-in sheet, **Continue sign-in** brings you back within 15 minutes.

## When it does not connect

Check these in order.

1. **Is Tailscale running on the Mac?** If an iPhone has been connecting to the Mac and Tailscale is off for more than a minute, you get a Mac notification and a notice in the Mac app. Turn it back on and the iPhone connects again; the notice goes away.
2. **Is Tailscale running on the iPhone?** Look at the VPN indicator and the Tailscale app.
3. **Are both devices in the same tailnet?** Each should appear in the other's device list in the Tailscale app.
4. **Is MagicDNS on?** See "What you need" above.
5. **Is the Mac awake?** While the server runs, the Mac does not go to sleep on its own when idle, but closing the lid or putting it to sleep makes it unreachable from the iPhone.
6. **Did you replace the access code, or was this device disconnected?** `iamceo auth rotate` disconnects the devices on the shared access code. Disconnecting this device under Connected devices on the Mac that runs the server does the same for it. Connect again with a new QR code.

On the Mac, `iamceo doctor` shows the current state in its Tailscale item → [Troubleshooting](troubleshooting.en.md)

## While it is not connected

**The last seen state.** The app keeps the last state the server confirmed (the project list, and the team, decisions, to-dos, files and recent conversation of the project you were on) on the iPhone. If you open the app and the server is out of reach, you see that state with a **Last seen · 12 min ago** line instead of an empty connection screen. It may be out of date, so it is read-only: you cannot answer decisions or control staff. **Reconnect** on that line tries again, and as soon as the server answers the screen switches to the current state. Tapping a notification also takes you to its screen (the Inbox, for example) and opens the notification properly once connected. To change the server address, choose **Sign out** in Settings and connect again.

**Messages that wait for the connection.** While disconnected, the send button in the input box turns into a clock. Pressing it keeps the message on the iPhone and clears the input box; once connected, the messages are sent one at a time, oldest first. Under the input box, **n messages to send when connected · View** lets you edit or delete them until they go. Send messages with attachments after you reconnect. Messages go out only while the app is open. If you close it with messages still waiting, you get one reminder 30 minutes later (if notifications are on). If some of them won't go out just by opening the app, such as paused messages or messages left in another project, the reminder asks you to check them.

- A message written more than a day ago is not sent automatically when the connection comes back, because an old instruction may no longer fit. The input box shows **n messages over a day old · Need your attention**, and in the list you choose **Send**, **Edit** or **Delete** for each one. Later messages wait and go out in order once the earlier ones are settled. Messages written within a day are sent in order, once each, as before.
- A message belongs to the server it was written for. If you connect to another server, the messages for the previous one are neither deleted nor sent to the new one: they appear at the bottom of the list under **n messages meant for another server**, grouped by server address, where you can only read, **Copy** or **Delete** them. They are sent in order when you reconnect to that server. Reconnecting to the same server through another address (the HTTPS address, its Tailscale name or its 100.x address) is recognized as the same server, and the messages are sent as usual.
- A message is deleted from the device 30 days after it was written. For its last 7 days the list marks it **Will be deleted soon**. Editing it or choosing **Send** starts the count again.

- Only messages that have never been sent wait there. A message leaves the list the moment it starts sending.
- If a message was sent but its result is unknown (the connection dropped before the answer), it stays in the chat marked **Checking** and the app asks the server whether it arrived. If the server confirms it never did, the app sends it once more by itself; the server accepts the same message only once, so it is never delivered twice. If that fails too, or you were already writing something new, the text comes back to the input box or to the unsent messages above it. The next message waits meanwhile.
- If the server does not accept a message, the rest pause. Resend it, put it back in the input box or discard it from "Unsent message" above the input box, then press **Continue sending** in the list.
- While the app is still confirming an earlier message, you can keep writing and press send: the next message goes out in turn once the earlier one is settled. Only a message identical to the earlier one is held back (so the same message is never sent twice).
- Messages left for an archived or deleted project have nowhere to go; they appear separately at the bottom of the list. Copy anything you need, then delete them.
- Up to 50 messages can wait for one server.

Neither the last seen state nor the waiting messages leave the iPhone or go into device backups, and both are kept in files that cannot be read while the iPhone is locked → [Privacy Policy](../../PRIVACY.md#english)

## On a shared tailnet

On a tailnet shared with a company or family, other people's devices can reach your Mac's server port (7878 by default). They cannot use it without the access code, but it is safer to narrow who can reach it to your own devices with Tailscale's access controls (ACLs) → [Security](../security.en.md#on-a-shared-tailnet)

## Leaving and lost devices

**Sign out** in the iPhone app's Settings removes the access code stored on that iPhone, along with that server's last seen state and the messages waiting for the connection (the confirmation says how many; messages meant for another server stay); the server's code and keys stay the same. If you lose the iPhone, remove it from Tailscale and press **Disconnect** next to it under **Connected devices** in the app on the Mac that runs the server (in a terminal on that Mac: `iamceo auth devices` shows the IDs, then `iamceo auth revoke-device <ID>`). A disconnected iPhone gets no more notifications (for a device that turned them on before 0.5.0, also remove its notification registration in Settings). If you cannot tell which row it is, run `iamceo auth revoke-devices` on the Mac to disconnect every device paired by QR code, then pair the ones you keep again with a new QR code. If it is not listed on its own because it uses the shared access code, replace the access code on the Mac. If it may have been in someone else's hands while unlocked, run `iamceo auth rotate --all-devices` → [Security](../security.en.md#if-you-lose-a-device)
