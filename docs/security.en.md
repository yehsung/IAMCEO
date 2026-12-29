# Security overview

[한국어](security.md)

What IAMCEO trusts, what it blocks, and what it does not block. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

In one line: **the ways into the server on your Mac from outside are guarded. The AI sessions that run on your Mac as you are not confined.**

## The shape of it

- The IAMCEO server runs on your Mac as your macOS user. The only server the developer runs is the iPhone notification relay (used only when your Mac has no push key of its own), and the relay cannot reach your Mac.
- The assistant, the PM, the staff and the HQ AI are the official Claude Code, Codex and Antigravity (Gemini) CLIs, running as the **same macOS user** as the server.
- The app on this Mac and any device you connect by typing the code use the shared access code. A device connected with a QR code gets a key of its own. The iPhone connects over Tailscale.

## What is trusted

| Trusted | Why, and how far |
|---|---|
| Devices on the same tailnet | The server accepts requests from Tailscale addresses. A device that is in your tailnet is assumed to be able to reach the server's port. What stands behind that is the access code. |
| The same macOS user | The server, herdr-core (which holds the terminals), the AI CLIs and the Mac app all run as one user. Any program running as that user can read IAMCEO's data folder (`~/.iamceo`). |
| The AI providers' CLIs, Tailscale, Apple | The CLI handles command permissions and approval prompts, Tailscale handles encryption between devices, Apple handles app signing and notification delivery. |
| The notification relay (run by the developer on Google Cloud) | Hands iPhone notifications to Apple when your Mac has no push key. It can: send a fixed-sentence notification to a registered iPhone, and see when notifications go and your Mac's IP address. It cannot: reach your Mac, read conversations or run commands. |

## What is blocked

**Ways into the server**

- By default the server listens only on this Mac itself (`127.0.0.1`) and on its Tailscale address. The setup command (`iamceo setup`) refuses a value that would listen on every address (`0.0.0.0`). If you write that value into `~/.iamceo/config.json` yourself, the server does listen on every address, but even then a request is accepted only when the peer address is this Mac or in the confirmed Tailscale range.
- An address is not taken for Tailscale just because it is in Tailscale's range (100.64.0.0/10); carriers and routers hand out the same range. The server listens on such an address only when it sits on Tailscale's tunnel interface or the `tailscale` command confirms it. If neither does, the server opens on this Mac only and accepts no request from that range.
- Three things are checked on every request before anything else: that the peer address is this Mac or in the Tailscale range (or a range you set yourself), that the name the request was sent to (Host) is an allowed one, and that the origin a browser reports (Origin) matches that name. If any of them fails, the request is refused before authentication is even looked at.
- Authentication is the access code in the request header (Bearer) and nothing else. Cookies and codes in the URL are not accepted. That is why a web page you happen to open cannot quietly send requests to your server.
- The access code is 16 characters without look-alike letters (80 bits), compared in a way that leaks no timing. It is stored in `~/.iamceo/config.json`, readable only by you (0600).
- A device connected with a QR code gets a key of its own (256 bits). The server keeps only a hash of the key in its database, never the key itself, and compares it without leaking timing. Every place that checks the access code (requests, the live connection, terminal views, attachments) uses the same check.
- Before the app and the command line on this Mac send the access code to an address on this Mac, they check that what answers on that port is your server (0.5.0). The server returns an answer only someone who knows the code can make, and the code itself is never sent for this. So another user of this Mac who opens the same port while the server is off does not receive the code. With an older server that lacks this check, they look at whether a program of your account opened the port.
- Attempts with a wrong code or with the key of a device you disconnected, new device connections, disconnections and code changes are recorded. The record holds addresses, times and device names, never a code or key. Entries older than 90 days are deleted. You can see it in Settings → **Connection** → **Connected devices**.

**Connecting an iPhone**

- The pairing QR code does not contain the access code. It carries an 8-character code that works once, for 5 minutes, and a key for that device alone is returned only to the device that presents it. After ten wrong tries from one address within 5 minutes, that address is blocked for a while.
- A connection link opened from outside the app first shows the address it leads to and connects only after you confirm. If a Mac is already connected, it says that this would replace it. The app does not open links that point anywhere other than a Tailscale address.
- The iPhone keeps the access code in a Keychain item that stays on that device. The code is never sent to an attachment on another address or along a redirect.
- A notification carries only a fixed sentence and identifiers. The project name you see in its title does not come through Apple; the iPhone app fills it in from a name saved on the device. On an iPhone where you turned on Preview assistant messages (off at first), the start of the message is read directly from your Mac; the notification extension that does this does not get the access code, only a separate key that can read nothing but the previews of notifications sent to that iPhone. Only Live Activity on the Lock Screen, which you turn on yourself, sends member and project names, what they are doing and decision titles through APNs. Tapping a notification never answers, approves or types into a terminal for you.
- **Other devices are disconnected only on the Mac that runs the server.** Each device can disconnect only itself; on any other device the **Connected devices** list is read-only. A device key works for whoever holds it, so the Mac you actually have in hand is the root of trust: a lost or stolen device cannot disconnect your other devices and lock you out. "The Mac that runs the server" means the request came directly from inside that Mac; a request that arrives through the HTTPS address (`tailscale serve`) does not count. If the released iPhone app 0.2.4 or earlier tries to disconnect another device, it only gets the note "Other devices can be disconnected on the Mac that runs the server" and nothing is disconnected.
- When the notification relay is used, your Mac sends no text: only the push token, the notification type (for a tool approval, a fixed category such as "delete" or "push"; for a new version of an AI tool, its name and version; when the assistant's AI changes, a category such as "switched" or "returned" and the names of the two AIs), the text language, random identifiers and an expiry time. The relay builds the notification from fixed sentences, so it cannot be used to send anything but IAMCEO's fixed sentences. The relay address must be https (plain http only to this Mac, for testing), and redirects are not followed. The installation secret from the relay is sent only to that address, kept in `~/.iamceo/push-relay.json` (readable only by you), and never put into backups or diagnostic files.

**The channel AI sessions use to reach the server**

- This channel accepts requests from this Mac only. Other devices on the tailnet cannot use it.
- A session can call the server's tools only with a token issued for that session, and the token is tied to its own project.
- Each role has its own set of tools. Staff cannot use the tools that hand out work, and only the HQ AI can create a project.
- Only the server writes the source label on the text an agent receives. A line inside the text that imitates a label is turned into a quote.
- When the PM passes on your words, the server compares them with what you wrote and marks the result. Your answer to a decision is delivered by the server straight to the staff member who asked.
- Agents have no tool that presses an approval prompt. That path exists only on your screen.
- The server answers exactly one prompt on its own. If you said "I trust this folder" when creating a project, the server picks "trust" on the folder-trust prompt the CLI shows in that project's folder. It does so only when the prompt's wording and folder path match exactly, and it records the choice in the activity log. A prompt it cannot read exactly, and every other approval prompt, is left alone.
- When a staff member stops at a prompt, a "tool approval" card appears in the Inbox. Even in "don't ask" mode, a command that Claude Code stops on by itself (one that might delete something) becomes a card. Your screen is the only place a card can be answered. Agents have no tool that answers or closes one.
  - **Hook card** (Claude Code and Gemini): posted to this Mac's server by the CLI's official hook. Only the answer you pick (allow this one time, or deny) goes back to the CLI through that hook. With no answer (10 minutes, server off, connection lost) the CLI keeps using its own prompt in the terminal. The hook does not put the staff member's key on its command line; it reads it from that staff member's settings file (mode 0600).
  - **Screen card** (a prompt with no hook): the server reads the terminal screen, posts a card, and presses the choice you pick in the terminal. It reads the screen again just before sending and sends only if the prompt is the same, and it sends nothing while you have control of the terminal. If it cannot confirm the result, it does not send again and tells you. It cannot rule out a prompt that changes in the brief moment between that last read and the key arriving.
  - **What a card carries:** the full command or change (up to 8,000 characters) and the last 30 lines of the screen. These are stored with the card in the database on this Mac. Values that look like tokens or passwords are masked, and the card says how many places were hidden. A part the shell would run is not masked even if it looks secret, so that a command cannot hide behind the mask. Masking goes by the shape of the text, so it does not catch every secret.
  - A card that could not carry everything cannot be allowed from the app. Text you send to the terminal from a card's note field is not stored.

**Files**

- A file an agent uploads is accepted only when its real location, after following symbolic links, is inside the working folder. Secret folders such as `~/.ssh`, `.env` files, private keys, shell history and IAMCEO's own settings and database are refused wherever they are. Hard-linked files are refused too.
- HTML pages made by agents open in an isolated frame inside the app: a web view that keeps no storage, with outside requests, cookies, access to the server and navigation to other pages blocked. Attachment responses carry the same isolation marking, so an uploaded HTML file cannot run as script on the server's address.

**Diagnostic files and project exports**

- Making a diagnostic file and exporting a project are accepted only from this Mac. Other devices on the tailnet, the iPhone included, cannot use them.
- A diagnostic file leaves out the text of conversations, reports, decisions, to-dos and files, attachments, the access code, staff keys, push tokens and environment variable values. From the database it copies only listed columns (IDs, states, times, counts), and from the logs only the end, with known secrets and anything shaped like a key, token or email address masked. The self-check report and the logs can still contain file paths, project names and member names.
- A project export zip contains that project's conversations and original attachments as they are (without the access code, staff keys or internal delivery records). Store and share it with care.

**Git guard for projects that use per-staff work folders (0.3.0)**

Applies to sessions of projects where staff have their own work folders (`.worktrees/` inside the project). Below, such a folder is called a **worktree** and the original project folder the **main copy**. Since 0.4.0 every git project works this way, with nothing to turn on. The guard does not apply to the assistant, or to projects that aren't git repositories or can't use separate folders.

- The decision logic lives in one place in the server (`server/git-guard.ts`); inside each CLI a script carrying that same code runs. When it blocks, the AI gets the reason and what to do instead.
  - Everyone (worktree staff, shared-folder staff, the PM): `git stash` (except list/show), `git worktree` (except list), Claude's EnterWorktree/ExitWorktree and sub-agent `isolation`, cloning this project's repository, `clean -x/-X/-ff`, force/mirror/all/deleting pushes, ref rewriting such as `update-ref`, `filter-branch`, `reflog expire`, `gc --prune`, giving `fetch`/`pull` a destination that changes the base or an `iamceo/` branch, `-c alias.*`/`-c core.*` (except editor and pager), and `rm -r` of `.git` or `.worktrees` (Claude and Antigravity CLI; Codex only checks git commands, see below).
  - Worktree staff: git is read-only in the main copy and other worktrees, and file-writing tools are blocked for project files outside their own worktree and output folder (`.worktrees/.out/<name>`; for a main-copy path the reason names the worktree path). Switching or creating branches, `pull` and merging remote branches, pushing to the base branch, writing `git config`, `add -f` and repository variables such as `GIT_DIR` are blocked too.
  - Shared-folder staff and the PM: writing in worktrees that IAMCEO made (under `.worktrees/`), deleting or moving `iamceo/` and base branches, writing global or shared config keys, and `GIT_DIR`/`--git-dir` pointing at this project are blocked.
- Claude gets a PreToolUse hook (Bash, Edit, Write, MultiEdit, NotebookEdit, Agent, Task, EnterWorktree, ExitWorktree) plus `permissions.deny` (EnterWorktree, ExitWorktree), also in the don't-ask mode. Antigravity CLI gets the command and write checks in its tool hook; Codex gets a git shim at the front of `PATH`, so it only checks git commands; `rm` and file writes (apply_patch) aren't blocked.
- Worktrees that a staff member made on their own (without IAMCEO's lock mark) stay open for editing, committing and pushing. The only remote branch worktree staff can merge is the one its base branch tracks.
- After every turn of a worktree staff member the server compares the main copy's `git status` from before and after the turn and tells that staff member and the PM about main-copy files that changed (it doesn't block them).

**Features you can turn on from 0.4.0**

- **Preview:** the server fetches a screen the team is running from this Mac's loopback only, and opens it only on this Mac and its confirmed Tailscale address, never on the LAN. It opens only with a temporary permit the app gets from the server, which ends after 12 hours. It does not stop what scripts inside the page do, so open screens of projects you trust.
- **Keep programs running:** programs the team starts run with the same rights as staff sessions. They are not isolated.
- **GitHub:** uses the `gh` sign-in on this Mac and never reads or stores the token. When you connect in the app, the server runs `gh auth login --web` and shows the one-time code only in the app; you sign in and allow access at `github.com/login/device`. The code is kept only in the server's memory and is discarded after 15 minutes or when you cancel. An agent's token can't be used to see the code. The access granted is `gh`'s default (`repo`, `read:org`, `gist`), and other programs that use `gh` on this Mac share the same sign-in. A push or pull request happens only when you press the card, for the commits on the card, and it never force-pushes. It does not stop an agent from running `git push` in its own terminal.
- **Website sign-in:** the password and code you enter on a sign-in card go from the server's memory straight to a separate browser and are not kept in the database, logs or files. That browser is Chrome for Testing, downloaded from Google over https the first time it is needed, with a profile separate from the browser you normally use. Only the server can control the browser, and the team cannot see the page while you sign in. While the team works on the web, the open-source agent-browser attaches through a narrow connection that shows only the team’s own tabs (it listens on this Mac only and needs a secret that changes every time). That connection cannot reach the sign-in page. What the browser tool gives the team never includes cookies or the values of password fields. A fixed version of agent-browser is downloaded from GitHub the first time it is needed and used only if its hash matches. The signed-in state (cookies) stays in `~/.iamceo/browser`, readable only by your user account, and is not put in the regular backups. The teams of every project share it. You can remove it all in the app under Settings → General. If you switch the browser for web tasks to Aside, the password goes into Aside, and whether and where it is kept is up to Aside. For a browser you name yourself, IAMCEO never takes or enters a password, and it takes your word that you are signed in because it cannot check.
- **What I remember about you:** the assistant keeps notes such as tone and how you want reports in the database on this Mac and gives them to the assistant of every project, so that text reaches the AI the assistant uses. Delete or turn it off in Settings on the Mac; on iPhone, tap Aing at the top and then its name.

**Install and update**

- The Mac app is signed with a Developer ID and notarized by Apple.
- The install script compares the download with the release's SHA-256 value. It then checks that the app is signed by the IAMCEO publisher and notarized by Apple, and installs nothing if either check fails.
- The bundled herdr-core is used only when it matches the pinned version's SHA-256 value and its maker's signature.
- `iamceo upgrade` uses only an app that passes the same checks as the install script (checksum, publisher signature, Apple notarization). Before replacing anything it rehearses the new version on a copy of the current database, and it returns to the previous version if the new one does not start.
- Once a day the Mac app asks GitHub for the latest release. It only asks; it never downloads or installs.
- The push key (`.p8`) and the notification relay's installation secret (`push-relay.json`) are never put into a backup. A backup restored on another Mac registers with the relay as a new installation.

## What is not blocked

Stated plainly.

- **What you give an AI goes to the company behind it.** What you write, and the file contents a job needs, go through the AI tools on this Mac to the company behind the AI you chose (Anthropic, OpenAI or Google). In a new project the assistant uses Google (the Antigravity CLI) by default, or Claude (Anthropic) or Codex (OpenAI) if that isn't available. In a project updated from a version without the assistant, it starts on an AI already used in that project, and nothing goes to a company that project hasn't used until you choose it. Project settings shows which one is used and lets you switch → [Privacy](../PRIVACY.md)
- **That the assistant does not read files or run commands is an instruction.** It runs in the project folder with the same permission mode as other sessions, and nothing blocks it. What the server blocks is the assistant using IAMCEO features outside its own set of tools, such as assigning work to staff.
- **There is no real wall between a staff session and you.** A staff session runs as the same macOS user as the server, so its shell can read the access code and the database in `~/.iamceo`. A program that has the access code can use the server as if it were you. So the Inbox, the check on quotes of your words and the separation between projects are **guards against mistakes, not isolation.** They catch a PM that misremembers or invents an approval. They do not stop a session that sets out to get around them, including one that has followed instructions hidden in a web page or a file.
- **Website sign-in cookies are where staff sessions can read them.** A shell command running as the same macOS user can read the cookies in `~/.iamceo/browser`, or replace the downloaded browser with something else. The instructions say not to, but nothing prevents it. For sites you would not trust to the team, it is safer not to sign in. While the team works on the web, a program running as the same user could also attach to agent-browser directly and read values from the pages the team has open, including anything already filled in to a password field. The sign-in page can't be seen this way.
- **A sign-in page that redirects to a device in your home is not stopped.** Before opening a sign-in page, IAMCEO checks whether the name points to this Mac or a device on your home network, and does not open it if it does. But if the site then redirects to another address with such a name, that device may receive one request to open a page (the browser blocks numeric home addresses and `.local` names). Intercepting redirects would mean seeing the password too, so IAMCEO does not do it on the sign-in page. The password is entered only when the page matches the https address on the card, and the device's reply goes to neither the site nor the team.
- **The default permission mode is "don't ask".** In that mode the CLI hardly ever asks and uses no sandbox. Apart from Claude Code stopping on its own before a command that might delete something, assume there is no approval prompt. An agent can do what your user can do. The HQ AI's working folder is your home folder. If you want the CLI to hold back, choose "ask only when risky" or "ask every time" in Settings.
- **"Ask before pushing, deploying, deleting or sending anything outside" is an instruction.** Commits follow Project settings. It is a promise the agents follow. The server does not intercept those commands. The only exceptions are the git guard in projects with per-staff work folders and the block on pushing and deploying while work runs on a recommendation, and both are only a safety net.
- **The worktree git guard prevents mistakes; it isn't isolation.** It can't stop git called from inside scripts, commands inside `bash -c`, `eval` or `$(…)`, or main-copy edits made with shell `sed -i`, `>`, `cp` or `mv` (main-copy changes are noticed and reported at the end of the turn). Codex's git shim can be skipped when Codex runs commands in a login shell, because macOS `path_helper` reorders `PATH`. Codex only checks git commands: `rm` (including deleting `.git` or `.worktrees`) and file writes (apply_patch) aren't blocked. Projects without worktrees have no git guard.
- **Devices on the shared access code cannot be cut off one at a time.** That covers the app on this Mac, any device you connected by typing the code, and an iPhone connected with a QR code before devices had their own keys. To cut them off you change the code, which cuts off all of them. To make an iPhone removable on its own, reconnect it with a new QR code so it gets its own key.
- **Device keys do not limit what a device can do.** Any device can read everything, answer decisions and use terminals. Only the app on this Mac (on the shared access code) can make a new pairing QR code; a device key cannot. The device can still type into a terminal, so this does not undo what was done while it was in someone else's hands. Changing the shared access code, revoking every device key and disconnecting another device are limited to this Mac.
- **The default connection is not HTTPS.** Encryption between iPhone and Mac relies on Tailscale. Turn on the **HTTPS address** under Settings → Connection → Connect iPhone in the Mac app (the server makes it with `tailscale serve`) and iPhones paired by QR code after that have the app's own traffic encrypted as well. iPhones already connected move over only when paired again with a new QR code. The iPhone app sends nothing to a plain address while Tailscale is off → [Connecting an iPhone](guide/iphone.en.md#https-address-optional)
- **If another program forwards the port, remote requests look like requests from this Mac.** SSH port forwarding, `tailscale serve --tcp` and Tailscale running without a tunnel interface (userspace) do this. Things limited to "this Mac only" then work from afar as well. Turn on the **HTTPS address** in the app's settings instead.
- **Whoever runs or breaks into the notification relay can send a fixed-sentence notification to a registered iPhone, and can see when notifications go and your Mac's IP address.** A tap still makes the app check the target on your Mac, so nothing runs because of such a notification. If you do not want the relay, put `"pushRelay": false` in `~/.iamceo/config.json` (the App Store app then gets no iPhone notifications).
- **The keys of staff sessions are not protected from other users of this Mac.** Only the app and the command line check that the server is yours before sending the access code. AI sessions and their hooks send their own key without that check. If another user opens the same port while the server is off, they can receive that key and, once the server is back, use the server tools as that session. Don't keep IAMCEO running on a Mac you share with people you don't trust.
- **The iPhone app has no lock of its own.** Someone holding your unlocked iPhone can open the app, give instructions, answer decisions and type into a terminal.
- **Backups contain the shared access code as it is.** Device keys are stored only as hashes. Files in `~/.iamceo/backups` are readable only by you, but file permissions are not encryption. A backup cloned to another Mac (`iamceo restore --clone`) refuses the original devices' keys and uses a new access code.

## If you lose a device

First remove that device from your tailnet in the Tailscale admin console. It can no longer reach the server's port.

**If it was connected with a QR code**, open Settings → **Connection** → **Connected devices** in the app on the Mac that runs the server and press **Disconnect** on that device. Its connections close at once and every other device stays connected. If it tries to come back, the attempt shows under **Recent failed attempts**. A disconnected iPhone gets no more notifications either. Another iPhone or another Mac cannot do this (see "Other devices are disconnected only on the Mac that runs the server" above). You can also disconnect just that device from a terminal on that Mac: list the devices to find its ID, then disconnect it by that ID.

```sh
/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo auth devices
/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo auth revoke-device <ID>
```

If you cannot tell which row it is (for example, every row is called "iPhone"), revoke the keys of every device paired by QR code from a terminal on the Mac that runs the server. The shared access code and the devices on it (such as the app on this Mac) stay connected; pair the devices you keep again with a new QR code from the Mac app. It is safe to run again.

```sh
/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo auth revoke-devices
```

An iPhone that turned on notifications before 0.5.0 may not have a record of which connection it belongs to. Such a device can still get notifications after you disconnect it, so remove its notification registration under **Settings → Notifications** as well.

**If it may have been in someone else's hands while unlocked**, disconnecting that device alone is not enough. They could have read the shared access code in a terminal, so change the code and revoke every device key with `iamceo auth rotate --all-devices` (step 1 below). A terminal could do anything on this Mac, so changing the code does not undo everything. Look through the conversations and terminal history from that time, your login items and `~/.ssh`.

**If it uses the shared access code** (the **Shared access code** row in that list), change the code. **If you think the code has leaked**, whoever has it may have collected a device key without a QR code, so add `--all-devices` in step 1 to revoke every device key as well:

1. Change the access code in a terminal on the Mac that runs the server. The server must be running, and this works only from that Mac.

   ```sh
   /Applications/IAMCEO.app/Contents/Resources/runtime/iamceo auth rotate
   ```

   If you installed from source and have the `iamceo` command, `iamceo auth rotate` is the same thing. The new code is printed. If the code has leaked, run `iamceo auth rotate --all-devices` instead.
2. At that moment every connection made with the old code, and every unused pairing QR code, is cut off. Devices that got their own key from a QR code stay connected (with `--all-devices` they are cut off too). Reconnect the Mac app with **Start on this Mac**, and use a new QR code to reconnect any iPhone that was cut off.
3. If the command fails or the reply is lost, the code may already have changed. Do not rotate again; check the current code on the same Mac. If you used `--all-devices`, also run `iamceo auth revoke-devices` once more to be sure the device keys are revoked.

   ```sh
   /Applications/IAMCEO.app/Contents/Resources/runtime/iamceo open
   ```

**Sign out** in the iPhone app's Settings only deletes the code stored on that iPhone. The server's code and keys stay the same, so it is not a way to cut off a lost device.

## On a shared tailnet

On a tailnet shared with a company or a family, other people's devices can reach your Mac's server port (7878 by default) as well. They cannot use it without the access code, but it is safer to narrow who can reach it in the first place.

- In Tailscale's access controls (ACLs), allow only your own devices to reach port 7878 on this Mac. See the [Tailscale ACL documentation](https://tailscale.com/kb/1018/acls).
- Do not paste the access code into a chat, a screen share or a URL.
- If you have set the server to listen on your local network (LAN) as well, remember that every device on that network can reach the port.
