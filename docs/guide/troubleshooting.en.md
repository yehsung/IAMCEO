# Troubleshooting

[한국어](troubleshooting.md) · [All user guides](README.md)

`iamceo` below is the command-line tool inside the app (`/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo`) → [Getting started](getting-started.en.md#the-command-line-tool)

## Start with the self-check

IAMCEO checks its own setup and shows, for each item, its state and a one-line fix.

- **In the app:** **Settings → AI models → Runtime**. From 0.4.0 only what needs your attention is shown first; the rest is folded into one line. It says "Everything is fine" only when there are no problems, no notes and nothing left unchecked; otherwise it tells you how many there are. Tap it to see every item, notes and unchecked items first. Technical details such as folder paths are under **Details**.
- **On the command line:** `iamceo doctor` (works while the server is down; `iamceo doctor --json` for a machine-readable result; exits with code 1 if any item failed; one usable AI out of the three is enough to pass)

| Item | What it checks | When it is a problem |
|---|---|---|
| Server | Whether the IAMCEO server on this Mac answers | Open the IAMCEO app and press **Start on this Mac**. |
| Engine (herdr-core) | Whether the engine that holds the staff terminals is there and answers | If it stays that way, restart the Mac. If the engine is missing, reinstall the app (`brew reinstall --cask yehsung/tap/iamceo`). Homebrew stops the server and removes the login item when it reinstalls, so afterward press **Start on this Mac** in the app once (staff sessions continue). |
| Claude Code | Installed, and signed in (fine to leave out if you use another AI) | Install it, then run `claude` in Terminal and sign in. From 0.2.8 you can also sign in from **Settings → AI models → AI accounts** in the app. If it says IAMCEO can't find Claude Code on this Mac, do not reinstall it: press **Let staff use Claude Code** → **Add and restart now** (this happens with nvm and similar tools; Codex and Gemini work the same way; if there is no restart button, press **Add**, then restart the Mac or run `iamceo service install --restart` in Terminal; 0.4.0 and later). |
| Codex | Installed, and signed in (fine if you do not use it) | Run `codex` in Terminal and sign in. From 0.2.8 you can also sign in from **Settings → AI models → AI accounts** in the app. |
| Gemini | Whether the Antigravity CLI (`agy`) is installed. Shown only when it is installed or a staff member uses Gemini | Install it, then run `agy` once in Terminal to sign in and finish the first-run setup (terms). From 0.2.10 you can also sign in (or switch accounts) from **Settings → AI models → AI accounts** in the app; the first-run setup is Terminal only. If a Gemini staff member is stopped at **Sign-in or setup needed**, you can also open that member's terminal in Team and finish it there. If you already finished it in another terminal, put that member to sleep (**Put to sleep anyway**) and wake them again. |
| CLI versions | Whether IAMCEO has been tested against the installed CLI versions | Nothing to do now. See "Unverified CLI version" below. |
| Tailscale | Whether there is a Tailscale address the iPhone can reach | Turn on Tailscale from the menu bar. |
| Start at login | Whether the server is registered as a login item | Press **Start on this Mac** in the app again. |
| Backup | When the last daily backup was made | Keep the Mac and server on; a backup is made once a day. If it keeps failing, check free space. |
| Disk space | Free space on the disk that holds the data folder | Free up space in System Settings → General → Storage. Staff who stopped because the disk was full carry on by themselves once more than 3GB is free. If they run out of space again, they try again an hour later or once more than 25GB is free. If you message them before that, they also start working again. |
| Developer tools | git and GitHub CLI (`gh`) versions and sign-in. Shown only when git or `gh` is installed | If `gh` is signed out, connect it on the **Import from GitHub** screen when you create a project, or run `gh auth login` in Terminal. |
| Commit checks | Projects whose commit checks (git hooks) are off. Shown only when there are any (0.4.0 and later) | Press **Turn back on**. |
| Tools that only work in Terminal | Tools (such as Java) that work in Terminal but staff may not find. Shown only when there are any (0.4.0 and later) | You can leave them as they are. When you give staff work that needs one, press **Choose tools for staff** (or **Let staff use Java** when there is only one) and restart the server. The tools already in use don't change. |

The sign-in check looks for the sign-in record a CLI leaves, so it can say "Couldn't check". In that case the sign-in is checked when a session starts.

## Common problems

### A staff member stops right after starting

- **Check the sign-in.** See the account in **Settings → AI models → AI accounts** in the app and sign in there if needed (0.2.8 and later, also from your phone). Running `claude` (or `codex`) in Terminal and signing in works too.
- **Check for settings that only work in your terminal.** The server does not get the environment variables and PATH from your shell settings (`~/.zshrc`). An MCP server or hook that relies on a variable such as `${GITHUB_TOKEN}`, or on a command installed through pyenv or mise, fails here. Put values in the `env` of the CLI's settings file and write commands as absolute paths. Pick a tool on the **Tools that only work in Terminal** row of the check list to add its folder to the end of the server's PATH (for conversations opened after the server restarts). The folder paths are under **Details** on that row; commands (`node`, `python3` and the like) where Terminal and staff use different copies are under **Details** on the **Developer tools** row.
- **Open that staff member's terminal from Team.** See what is really on screen, and type into it if needed.

### Git hooks such as pre-commit do not run in a repository imported from GitHub

Up to 0.2.12, **Import from GitHub** on a Mac with `gh` left `core.hooksPath=/dev/null` and `protocol.file.allow=never` in the repository's `.git/config` (the protection used while importing stayed behind). From 0.2.13 the import removes them when it finishes. A project imported earlier shows at the top of Runtime as "Some projects have their commit checks turned off", and **Turn back on** removes just those two values. A repository that uses `.husky`, `pre-commit` or `lefthook` may need its hooks installed again afterward (as the repository says, for example `npm install` or `pre-commit install`).

### "Couldn't read the folder trust prompt"

The folder trust prompt the CLI showed did not match the text IAMCEO knows, so nothing was pressed. Press **Open the terminal and answer** on the card and answer with the arrow keys and Enter. This often follows a CLI update (see "Unverified CLI version").

### "The start is taking long"

More than 60 seconds have passed since the staff member was started and the CLI has not reported ready. It is not waiting for an approval. Open the terminal and see what is there; a sign-in screen, an update notice or an unfamiliar prompt are the usual causes.

### Unverified CLI version

When it starts, the server reads the installed Claude Code, Codex and Antigravity CLI versions, records them with the time it first saw each in `~/.iamceo/cli-versions.json`, and checks whether IAMCEO has been tested against each one. For a version it has not been tested against, the CLI versions item in the self-check shows "Unverified CLI version" as a note. Most things keep working. But if the CLI changed the text of a prompt, the server may not recognize it and the staff member can stay blocked. Open the terminal and answer it yourself, and update IAMCEO when a new version is out.

### A tool-approval card closed

When a staff member stops at a prompt, the prompt appears in **Inbox** as a "Tool approval" card. This can happen even in "don't ask" mode, because Claude Code stops on its own and asks before a command that might delete something. The card shows the command or the change as it is, says whether it deletes something or is hard to undo, and counts the places hidden because they look secret.

There are two kinds of card.

- **Allow or deny** (Claude Code and Gemini): **Allow** runs it this one time; **Deny** does not run it and tells the staff member, with your note. A note sent without choosing counts as **Deny**. The card closes when you have not answered within 10 minutes, when the prompt was answered in the terminal first, or when the server stops or restarts.
- **Screen card** (any other prompt, from any CLI including Codex): the choices in the terminal appear as buttons, and the server presses the one you pick. There is no time limit; the card closes when the prompt closes or changes. If the prompt takes text, what you write in the note field is typed into the terminal. That text is not stored.

A closed card cannot be reopened. If the prompt is still there, a new card appears shortly. The cases below can't be answered in the app, or can be answered only in part, so open that staff member's terminal from Team and answer there.

- **A card that says part of it isn't visible:** the command or change is too long to show in full. In the app you can only deny it.
- **A prompt where you tick several items, a prompt that keeps changing, or a terminal whose input is held because the result of an earlier answer is unknown:** you get an approval-wait notification instead of a card.
- **A card that says the result of your earlier answer is unknown:** the server could not confirm that your answer went through, and the same prompt is still showing. Checking the terminal is the safer way to answer.

### A usage limit was hit

A usage-limit card arrives in **Inbox**. If you wait, work continues on its own once the limit clears.

- **A limit on one model only:** pick another model on the card, or change the staff member's model, to continue now. The same conversation continues on the new model.
- **The 5-hour and weekly limits** are shared by every model, so the card offers no model choice. Wait and it continues on its own.
- **Gemini (the Antigravity CLI)** has separate 5-hour and weekly limits per model group. When one group runs out, the card offers the models of a group that has not reached its limit (for example, a model in the Claude and GPT models group). The reset time is the one Antigravity reports for that group. IAMCEO does not change Antigravity's AI credits setting (continuing on credits).
- **When the assistant's AI reaches its limit,** another AI can keep answering. You're asked the first time, and you turn it on or off with **Switch the assistant's AI automatically** under **Settings → AI models** → [Working with the assistant](getting-started.en.md#working-with-the-assistant)

### It says a model isn't available to this account

This appears after you downgrade your plan, switch accounts, or a model is retired.

- **If you never picked a model,** IAMCEO starts with one your account can use and tells you once. There is nothing to do. Your CLI settings file is not changed. The checklist line for that AI stays at "needs a look". To clear it, change the model in the settings file (for Codex, `model` in `~/.codex/config.toml`) to an available one, or pick a model under **Settings → AI models**.
- **If you picked the model yourself,** it is not changed. Work stops and a message says which model to switch to. Change models by rank under **Settings → AI models**, or one person's model in **Team**. The message you sent is kept and delivered once you change it.
- **If you upgraded your plan or signed in again,** press **Check again** on the waiting message. Signing in with a different account retries on its own.
- **If it happened partway through work,** it stops there so nothing is done twice. Tell it to continue and it picks up with an available model.

### The network or the AI service is down

The app shows a waiting banner. Nothing you sent is lost; it is delivered once the outage clears. While the server believes an AI service is down, it sends an empty check request to see whether it is back. For a Gemini (Antigravity CLI) staff member, Antigravity first retries on its own for a little over two minutes. Meanwhile that member shows "Retrying network", and if it lasts over a minute or finally fails, the same waiting banner follows.

If the Mac's Wi-Fi stays connected but keeps dropping data, the server turns Wi-Fi off and on to reconnect. The app loses its connection for a few seconds and comes back. It leaves Wi-Fi alone if the Mac is on a cable or you turned Wi-Fi off yourself. If the router is fine and only the internet is down, turning Wi-Fi off and on wouldn't help, so check the router or your provider. Turn this on or off with **Reconnect Wi-Fi automatically** under **Settings → Connection**.

### A delivery is left at "Delivery needs checking"

The server could not confirm whether your message reached the CLI. Press **Check again** first. When unsure, the server never types the same message twice. To resend anyway, accept the duplicate risk and resend.

### A notice that the engine has a problem

The engine that holds the staff terminals is not answering or has the wrong version. If it stays that way, restart the Mac. When the server is back, it reopens the sessions that were switched off one at a time, the assistant and PM first, in the same conversations.

### A staff member does not get their own work folder

In a git project each staff member gets a work folder at `.worktrees/<name>`. When that isn't possible they share the project folder, and the reason appears under **Staff work folders** in project settings or in that staff member's activity: the project isn't a git repository, isn't the top folder of the repository, has no commits yet, has submodules, git is older than 2.38, less than 15 GB of storage is free, or too many work folders are in use (up to 16 per project and 24 on this Mac). Once it's fixed, folders are used again within about 10 minutes.

If making the folders is itself the problem, restart the server with the environment variable `IAMCEO_WORKTREES=0` to stop making new folders for now. Existing folders, and the staff working in them, stay as they are.

### The website sign-in card says the browser could not be downloaded

The first time you use website sign-in, your Mac downloads a separate browser (Chrome for Testing, about 200 MB) from Google. If that fails, the card shows why, and the download starts again by itself once the problem is solved.

- **Not enough storage**: keep at least 3 GB free on the Mac.
- **Could not download**: check the Mac's internet connection. On a company network, it must be able to reach `googlechromelabs.github.io` and `storage.googleapis.com`, and for the team's web work also `github.com` and `release-assets.githubusercontent.com`. If the Google addresses are blocked, download [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) elsewhere, put it on the Mac, set the `IAMCEO_BROWSER_PATH` environment variable to the app's executable (`….app/Contents/MacOS/…`), and restart the server. The path of the Chrome or Edge you normally use is not accepted.
- **A site refuses the sign-in**: some sites block sign-in from automated browsers. Under Settings → General → "Browser for web tasks", you can switch to Aside or a browser you name yourself.

Chrome and Edge are not listed under "Browser for web tasks" because recent versions of Chrome don't let other programs control your everyday profile. If you use an extension such as Claude in Chrome, enter its name under "Choose your own".

### The app and the server do not match

The app shows a notice only when the two really do not match, and it tells the two cases apart:

- **Update the app:** the app is older than the server. Update the iPhone app in the App Store, or install the new Mac app.
- **The server is an older version:** the server is older than the app. Update IAMCEO on the Mac that runs the server.

If you replaced the Mac app with a new version through the install script or a DMG and the server is still running the old one, the app asks once whether to restart the server on the new version. The staff sessions continue through the restart, because the engine holds them. After a Homebrew upgrade or reinstall there is no such question: the server is down, so press **Start on this Mac** in the app once. → [Upgrade, backup and uninstall](upgrade-backup-uninstall.en.md)

### The iPhone does not connect

First check that Tailscale is running on the Mac; the Mac app tells you when it is off. The rest is in [Connecting an iPhone](iphone.en.md#when-it-does-not-connect). If a **Last seen · n min ago** line shows at the top while it is not connected, what you see is the last state the server confirmed, and it is read-only. Messages you send meanwhile go out once connected → [While it is not connected](iphone.en.md#while-it-is-not-connected)

If the iPhone app says "Tailscale is off on this iPhone, so nothing was sent", turn Tailscale on in the iPhone's Tailscale app; it reconnects by itself. If the Mac app says the **HTTPS address** cannot be turned on, follow the row's message (usually: turn on HTTPS certificates in the Tailscale admin console) → [Connecting an iPhone](iphone.en.md#https-address-optional)

## Making a diagnostic file

A diagnostic file attached to a question or an issue makes the cause much easier to find.

- **In the app:** **Make a diagnostic file** under **Settings → AI models → Runtime** (when connected on this Mac; if nothing is wrong, open "Everything is fine" and look at the bottom)
- **On the command line:** `iamceo diagnose`

It creates a folder `~/.iamceo/diagnostics/<time>/` and a `.zip` of the same name. The five most recent are kept.

| Included | Not included |
|---|---|
| Server, engine, CLI and macOS versions (and the app's version when made from the app), the versions of apps that connected | The text of conversations, reports, decisions, to-dos and files |
| The self-check result and the service state | Attachments |
| The end of the server logs (known secrets masked) | The access code, staff keys and push tokens |
| Stall and restart records, the names of crash reports | Environment variable values |
| Backup state; a status summary of the database (IDs, states, times, counts); setting values | |
| The connection addresses (including the Tailscale address) and port; the paths of the data folder and the executables (which include your user name) | |

The logs and the summary can still contain file paths with your user name, the Tailscale address and project names. Open the file once before posting it anywhere public. For a vulnerability, do not open a public issue; follow [SECURITY.md](../../SECURITY.md).

## Logs

The server logs are `~/.iamceo/logs/server.log` and `server.err.log`. Each line carries the time it was received, and when a file is full, it is set aside as an older log and a new one starts.

## Changing the role instructions

You can add rules to the role instructions the assistant, PM, staff and HQ AI receive, or replace them entirely. In file names the assistant is `secretary`, the PM is `pm`, staff is `worker` and the HQ AI is `root`.

**If you edited the lead's instructions (`conductor`) in an earlier version,** check two things.

- Rules you added (`conductor.extra.md`): if there is no `pm.extra.md`, the PM keeps reading this file in projects updated from a version without the assistant and in projects created after that. In projects that already had an assistant in 0.3.x the PM does not read it, so to use the rules there, put them in `pm.extra.md` as well. When `pm.extra.md` exists, only that file is read.
- Instructions you replaced entirely (`conductor.md`): they don't fit the PM's job and are not used. Move what you still need to `pm.extra.md`. `iamceo doctor` tells you when this file is there.

**Standing rules in conversation.** For a way of working that applies to one project only, you don't need a file. Tell that project's assistant (the HQ AI at HQ) something like "from now on, use only the browser tool I picked": the assistant records it as a standing rule with your exact words and tells you it did. It goes at the end of the instructions of every session that opens in that project, and staff already at work get it with their next task. Ask the assistant what rules there are, or ask it to drop one. You can also see and remove them in the app: open the project's "Standing rules…" menu (on the Mac, right-click the project in the sidebar; on iPhone, the project name at the top) or the "Standing rules" row in the project settings. Each rule shows the words of yours it came from and when, and "Remove" takes it out after you confirm. The assistant, PM and staff stop following a removed rule from their next task. (With a server older than 0.2.13 this screen doesn't appear.) The app shows rules and decisions together under "Decision record". To apply the same rule to every project, use the files below.

**Add rules (recommended).** Write only the rules you want to add in `~/.iamceo/roles/<kind>.extra.md`. They go at the very end of the rules (without a heading of their own they go under a heading that means "rules added on this Mac"), and you keep getting improvements to the defaults when IAMCEO updates. With the report language set to English, these rules still apply as written.

```sh
mkdir -p ~/.iamceo/roles
printf '%s\n' '## Our team rules' '- Run the tests before opening a PR.' > ~/.iamceo/roles/worker.extra.md
```

**Replace them.** Copy the defaults out, edit one, and save it under the name the server reads:

```sh
iamceo roles export
cd ~/.iamceo/roles
cp worker.example.md worker.md   # pm for the PM, secretary for the assistant, root for the HQ AI
# edit worker.md, keeping its first line
```

- An edited file (`worker.md`) **replaces the default rules entirely**; they are not merged. Start from the exported default. Improvements to the defaults in later IAMCEO versions do not reach an edited file.
- The first line of an exported file is a marker that records which defaults it came from. When an update changes the defaults, the self-check in Settings (`iamceo doctor`) shows "Edited role instructions" as needing attention, and the server log says so too. Export again, carry your edits over, and replace the first line with the new file's to clear it. If you only added rules, move them to `worker.extra.md` and drop `worker.md` instead.
- `worker.extra.md` is added to the end of `worker.md` too when both exist.
- No server restart is needed. Sessions already running keep the old rules; put one to sleep and wake it to load the new ones.
- Rules the server enforces (source labels, checking quotes of your words, file path checks) stay in force whatever the file says.
- If a replacement file contains neither "approval" (or "approve") nor its Korean equivalent, 승인, the server log and the self-check show a warning.
- With the report language set to English, the line asking for English is added at the very end of edited rules too.
- Edited instructions (`~/.iamceo/roles`) are not in backups. Copy that folder yourself when you move to a new Mac or restore. → [Upgrade, backup and uninstall](upgrade-backup-uninstall.en.md#starting-a-new-mac-from-a-backup)

The placeholders (`{{PROJECT}}`, `{{NAME}}` and the rest) and the full rules are in the [operating model](../operating-model.md#역할-템플릿-고치기) (Korean).
