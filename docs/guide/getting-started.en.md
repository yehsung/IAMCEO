# Getting started

[한국어](getting-started.md) · [All user guides](README.md)

IAMCEO is a server that runs on your Mac plus native Mac and iPhone apps. The server starts the official Claude Code, Codex and Antigravity CLIs as an assistant, a PM and staff, and you give instructions and make decisions in the app. The only server the developer runs is the iPhone notification relay.

> The app's screens are in English or Korean (see [App language](#app-language)). This guide uses the English labels. If your app is in Korean, you can switch it to English there.

## Before you start

- [ ] **An Apple Silicon Mac on macOS 14 (Sonoma) or later.** Intel Macs are not supported.
- [ ] **At least one AI, installed and signed in.** Any one of the three is enough. Without a sign-in, staff stop right after starting.
  - **Claude Code:** install it from [claude.com/claude-code](https://claude.com/claude-code), then run `claude` once in Terminal and sign in.
  - **Codex CLI:** [install it](https://github.com/openai/codex), then run `codex` once in Terminal and sign in.
  - **Antigravity CLI (Gemini):** [install it](https://antigravity.google/docs/getting-started), then run `agy` once in Terminal to sign in and finish the first-run setup (terms). You do the sign-in and accept the terms yourself; IAMCEO never does it for you.
  - If you have several, HQ and the PM start on Claude Code and the assistant in a new project starts on Gemini. You can change this per project. A few features depend on the AI → [What differs by AI](#what-differs-by-ai)
- [ ] **(For the iPhone) Tailscale.** Install [Tailscale](https://tailscale.com) on the Mac and the iPhone and sign in with the same account. See [Connecting an iPhone](iphone.en.md).
- [ ] **You understand the permission mode.** By default the assistant, PM and staff run commands without stopping at approval prompts ("don't ask"). You pick one of three modes on first start. What is blocked and what is not is in [Security](../security.en.md).

You keep using the AI subscription and sign-in you already have. AI usage counts against your own account and usage limits for each CLI.

## Install

```sh
brew install --cask yehsung/tap/iamceo
```

Without Homebrew, use the install script:

```sh
curl -fsSL https://raw.githubusercontent.com/yehsung/IAMCEO/main/install.sh | sh
```

Or download the DMG from the [latest release](https://github.com/yehsung/IAMCEO/releases/latest) and drag the app into Applications.

The install script checks the download against the release's SHA-256, then checks that the app carries the IAMCEO publisher's signature and Apple's notarization. Only then does it install; if a check fails, the app you already have is left untouched. Its messages follow your terminal's language (`LANG`); set `IAMCEO_LANG=en` or `IAMCEO_LANG=ko` to choose.

If your account is not an administrator and cannot write to Applications, install into the Applications folder in your home instead:

```sh
curl -fsSL https://raw.githubusercontent.com/yehsung/IAMCEO/main/install.sh | IAMCEO_INSTALL_DIR="$HOME/Applications" sh
```

## First start

1. **Open IAMCEO and press Start on this Mac.** The server registers as a login item and the app connects. The server starts on its own whenever the Mac starts.
2. **Choose how staff run commands.** **Don't ask** (preselected), **Ask only when risky** or **Ask every time**. Change it later in **Settings → General → Permissions**. A change applies to sessions opened after it.
3. **Create a project.** Press **New project** and pick a project folder; you can also make a new folder or bring in a GitHub repository. You also choose the AI for the assistant (**AI for the assistant**) and the AI for the PM here. With "Trust this folder and let the AI run commands in it" on, which is the default, the server answers the folder-trust prompt that the CLI shows the first time in that folder.
   - You can pick folders inside the home folder of the Mac that runs the server. External disks, folders outside your home folder and the home folder itself can't be picked. iCloud Drive is at the top of the list.
   - HQ works in your home folder. If HQ uses Claude Code and you have never opened Claude Code there, it asks whether to trust the home folder the first time you message HQ. If you trust it, the HQ AI can read and change files and run commands there. You answer once. Until you do, your other projects work as usual.
4. **Tell Aing, your assistant, what you want.** Aing passes it to the PM, the PM hands it to the right staff, and Aing tells you when work is done or stuck → [Working with the assistant](#working-with-the-assistant)
5. **Decisions and your own to-dos collect in Inbox, and deliverables in Files.** **Team** shows each staff member as working, idle, at an approval prompt or asleep, and opens their real terminal so you can type into it.

To look around before setting up a Mac, press **Explore the sample** on the iPhone app's first screen. In an example company you can talk to the assistant, answer decisions and open files. Changes stay on this iPhone and reset when you leave the sample, and the sample connects to no server. Things that need a real Mac, such as new projects, adding staff and the terminal, are not available in the sample. The sample company appears in English or Korean, following the app's language.

## Working with the assistant

From 0.4.0 every project has an assistant, Aing. Aing takes what you say, answers right away and passes the work to the PM. The PM hands it to the right staff, and Aing tells you when work is done or stuck. By its instructions the assistant does not read files or run commands (nothing blocks it). Your chat with it goes to the company behind the AI it uses.

If you updated from a version without the assistant, see what changes in the [upgrade guide](upgrade-backup-uninstall.en.md#coming-from-a-version-without-the-assistant).

- **AI for the assistant:** you pick it when you create a project. Gemini (the Antigravity CLI) is selected at first, or the same AI as the PM if Gemini isn't ready to use. To change it later, press **Edit** on the project in **Settings → General → Project**. The CLI you pick has to be installed and signed in on this Mac.
- **When the assistant's AI reaches its usage limit:** another AI can keep answering until the limit resets. You're asked the first time a limit is reached, and you turn it on or off with **Switch the assistant's AI automatically** under **Settings → AI models**. Only AIs you agreed to are used, and meanwhile your chat with the assistant and your project's progress go to the company behind that AI. Both the app and the Mac server must be 0.5.0 or later. HQ, the PM and staff don't switch; they wait for the reset.
- **When no AI is available:** the chat shows the card **The assistant needs an AI to run on**. What you write in the meantime is kept, and reaches the assistant once you sign in to an AI on the Mac. If no AI is installed at all, messages to HQ and the PM wait the same way: install one of the three and sign in, and they start on it. Once HQ or a PM has spoken, its AI is never changed for you.
- **Talk to the PM directly:** to skip the assistant, press this button under the PM in Team (the **Team** tab on iPhone, **Team** on the right on Mac).

| | iPhone | Mac |
|---|---|---|
| Chat with the assistant | The first tab, **Aing** | In the middle, always open |
| Current work | Tap Aing at the top | **Aing** on the right |
| Decisions | Cards in the chat, or **Inbox** | Cards in the chat, or **Inbox** on the right |
| Your to-dos | **Inbox** | **Inbox** on the right |
| Staff status and terminals | **Team** | **Team** on the right |
| AI limits | **Status**. Tap a limit to see exactly when it resets | **Status** on the right. Clicking works the same way |
| Other projects | The menu at the top left | The list on the left |

On Mac the right side shows one of **Aing**, **Inbox**, **Team**, **Files** and **Status**, and you switch between them with ⌘1 to ⌘5. ⌘6 takes you to the message box.

- Short questions the assistant asks to understand your request appear in the chat with quick replies. Decisions and approvals from the team appear as cards.
- If you tell the assistant your answer to an open decision, it answers the card with your words. The card says so, and you can answer again. For decisions that are hard to undo, such as a deploy or a deletion, pressing the card yourself is safer.
- To change how the assistant looks on iPhone, tap Aing at the top, then tap the big Aing or the pencil. **Change character** in the left menu opens the same page. On Mac, use **Change character**. Set what it calls you in **Settings → General → What to call me**.
- When web work needs a sign-in, a sign-in card appears in the chat. Enter your username and password, and a separate browser on your Mac signs in for you and the work picks up again. The password isn't saved. You stay signed in on the Mac, and every project shares the sign-ins. Remove them under **Settings → General** ([Security](../security.en.md)).

Project settings also has these options. Some rows may be missing, depending on the server version. In projects updated from a version without the assistant, the morning briefing and suggestions are off.

| Name | What it does | At first |
|---|---|---|
| **Morning briefing** | On days when there is something to tell you, sums up once what finished overnight and what needs a decision | On, 10 AM |
| **Suggestions** | The assistant suggests something useful at most once a day and starts nothing until you answer | On |
| **Deliver messages while working** | Claude staff read your message as soon as the current step ends | On |
| **Start with the recommendation** | With no answer by the time you set, starts reversible work on the recommended option. Only Claude or Gemini staff in their own work folder do this. It is not an approval: merging, pushing and deploying are blocked until you answer, as a guard against mistakes rather than a complete wall ([Security](../security.en.md#what-is-not-blocked)) | Off |
| **Save restore points** | In a git repository, lets you restore files a staff member changed to how they were before an earlier instruction. Restore points are kept for 14 days and leave out files over 5 MB and commit history | On |
| **Keep programs running** | The team keeps programs such as a dev server running. They stop after 24 hours without use | On |
| **GitHub** | Pushes a branch or opens a pull request only when you press the card. Uses the `gh` sign-in on this Mac. If you aren't signed in, a card in the chat lets you connect your GitHub account | Off |

**Commit without asking** in Project settings decides whether staff ask before they commit. In a new project they commit the work you gave them without asking; in a project updated from a version without the assistant they still ask first. When it's off, they also always ask before merging finished work into your project. Pushing and deploying are always asked about.

To schedule work, tell the assistant, for example "sort the support questions every morning at 9". The Mac has to be awake; a task missed by more than two hours is not run until you say so.

## What differs by AI

Instructions, reports, decisions and files work with any of the three. A few things work only as far as the CLI supports them.

| | Claude Code | Codex | Gemini (Antigravity CLI) |
|---|---|---|---|
| Deliver messages while working | Yes | No. Read when the current turn ends | No. Read when the current turn ends |
| Start with the recommendation | Yes | No. Waits for your answer | Yes |
| Take turns with heavy builds | Yes | Only builds the staff member hands to IAMCEO. Builds run straight from its shell do not wait their turn | Yes |
| Answer tool approvals in the app | Allow or deny card | A card with the choices shown in the terminal | Allow or deny card |
| Sign in from the app | Yes | Yes | Sign-in only. The first-run setup (terms) is done in Terminal |
| Add a session you opened yourself (`iamceo join`) | Yes | No instructions provided | No instructions provided |

## Chat: who has your message

After you send a message, a line at the bottom of the chat (under your last message) names who has it and what they are doing. The server decides it from the delivery records, the staff member's turn starting and ending, and the conversation; the app only shows it. In the chat with the assistant, the same place shows whether the assistant is replying. The lines below appear when you write to the PM or a staff member directly.

| The line | What it means |
|---|---|
| (three dots) **Checkout is replying…** | That staff member received your message and their turn is running on it. After a minute the time is added, as in **is working on it · 3 min**. The line goes away when the reply arrives. |
| **Checkout is reading…** | The CLI has the message and the turn is about to start. |
| **is finishing earlier work** | They are busy with earlier work unrelated to your message; yours goes in when that finishes. They have not read it yet. |
| **Waking …** · **Checking that … got it** | A sleeping staff member is being opened, or IAMCEO does not know yet whether your message got through. It never sends the same message twice. |
| **is waiting at an approval prompt** · **is waiting for the usage limit to reset** · **stopped with an error**, and so on | Stopped. An approval prompt continues once you answer it in the Inbox or the terminal; a usage limit or an internet outage continues by itself when it clears. |
| **Read, but no reply** under your message | Their turn ran on your message but ended without writing anything in Chat (even after the server asked once more for the result). It stays while they go on to other work, such as reading another staff member's report, and what they write then does not count as the reply. To ask again, send a new message with Reply. |
| **Stopped before replying** under your message | That turn was cut off by an error or the session ending. Check that staff member in Team. When the server has them pick up the cut-off turn (after a usage limit lifts, the internet comes back, or the Mac restarts), it shows "replying" again. |

If you wrote to several staff members, each gets their own line. When the PM hands your request to a staff member instead of answering and ends its turn, that counts as a reply, and the chat shows "the PM handed it to …". The line appears in the chat only. With Reduce Motion (Accessibility) on, the dots stay still. Servers on 0.2.5 or earlier do not show it.

## Staff work folders

When several staff edit the same files in one folder, their work gets mixed up. So in projects that use git, IAMCEO gives each staff member a copy of the project at `.worktrees/<name>`. There is no setting to turn this on or off.

- **Small finished work is merged without asking, and you're told when it is.** What a staff member changes in their folder goes into the project folder only when the work is done. If you want it undone, tell the assistant.
- **You're asked first when something needs a look.** If the work deletes files, changes the database structure, environment or deployment settings, contains a secret or a large file, or is a large change, you get a card asking whether to merge it. Press **Merge**, or say so in the chat, and it goes into the project folder. You're also asked when the project folder doesn't have GitHub's latest changes or has moved to another branch, when the work includes something you canceled or another staff member's unmerged work, or when you answered an earlier card with **Something needs fixing**. To be asked every time, turn off **Commit without asking** in Project settings; it starts off in projects updated from a version without the assistant. Pushing and deploying are asked separately. If the same place was changed in two different ways, nothing is merged; that staff member sorts it out and brings it back.
- **Staff who were already there keep their conversation.** They get a folder the next time they need to change files.
- **Folders are cleared for you.** After the work is merged and the staff member has been idle for a long time, the folder is cleared, and made again in the same place when they wake. A folder with unmerged work is never deleted. If you change the project's folder in settings, cleared folders move along; only unmerged work stops the change, and you're told whose it is.
- **When folders can't be separate, staff share the project folder.** Work goes on as usual and the screen shows why ([Troubleshooting](troubleshooting.en.md#a-staff-member-does-not-get-their-own-work-folder)).
- A copy doesn't include uncommitted changes or build results from the project folder, so the first build in a new folder can take a while.

| Where | What you see |
|---|---|
| Project settings → **Staff work folders** | Whether folders are separate, why not if they're shared, and the branch finished work goes into |
| Project settings → **Work folders** | Each staff member's folder, marked **Has work that isn't in your project yet** when something is waiting. **Kept** is a folder with unmerged work from staff you closed: ask to have it merged, or use **Archive and clear**. Reports, screenshots and temporary files left by staff you closed are one row: clear them with **Delete output files**. Anything added to Files stays |
| Staff details → folder | The folder that staff member really works in, and its state |

If you had turned on merging without asking in an earlier version, that stays on, and you aren't asked even when files were deleted or something else needs a look. Large changes are still asked about. If you turn off **Merge without asking** in Project settings and save, that project always asks first, even for small work.

## Terms

| Here | Korean label | What it is |
|---|---|---|
| Assistant (Aing) | 비서(아잉이) | The one you talk to, one per project. Passes requests to the PM and brings you news. |
| PM | PM | One per project. Splits the work, hands it to staff and gathers their reports. It does not edit code itself. Up to 0.3.4, projects without an assistant called it the lead (총괄). |
| Staff | 팀장 | A session that does the actual work, one per kind of job. |
| Work folder | 작업 폴더 | The copy of the project each staff member gets in projects that use git. Also called a worktree. |
| Sub-agent | 서브에이전트 | A helper a staff session starts inside its own CLI. It reports to that staff session only. |
| HQ | 본사 | The space that belongs to no project. Its AI (HQ AI) creates projects and handles one-off jobs. Its working folder is your home folder. |
| Inbox | 결재함 | Where questions and approvals wait for your answer. |

## App language

Choose the language of the app's buttons and screens in **Settings → General → This device → Language**. It works before you connect to a server, too. On the iPhone, before you connect, use the **Language** menu at the bottom of the first screen.

- **Automatic** (the starting setting): the first time you open the iPhone app from the App Store, it opens in Korean if your App Store country is Korea and in English otherwise. The Mac app, and an iPhone whose App Store country can't be read, follow the device language (Korean on a Korean device, English otherwise). A device updated from 0.2.4 or earlier keeps the language it already shows. The hint under the row says which one Automatic follows: if it follows your App Store country, the language stays the same even if you later change the device language; if it follows the device, it changes with the device language.
- **한국어** or **English**: that language, whatever the device language is.
- The new language shows when the app opens again. On the Mac, press **Reopen now**, which appears in the same place; the app closes and opens again (the server and staff keep working). On the iPhone, swipe the app up in the app switcher to close it, then open it again.
- It is the same setting as iPhone Settings → IAMCEO → Language and, on the Mac, System Settings → General → Language & Region → Applications. Whichever you change last wins.
- It is saved on this device only and never sent to the server; the App Store country is read on the device only, too. The language the assistant and the team write in is chosen separately in Report language below.

## Report language

You can choose the language the assistant, PM and staff write to you in — replies, reports, decision cards and to-dos. In **Settings → General → Operations → Report language**, pick 한국어 or English.

- The choice applies to sessions opened after it. A session that is already open switches once you put it to sleep and wake it.
- This changes only what the assistant and the team write. The app's buttons and screens follow [App language](#app-language) above.
- The source labels the server puts on what agents receive (`[대표]`, `[총괄]` and the like) stay as they are in either language. With English, a line explaining what each label means goes into the role instructions.
- The row appears only on a server that has this setting; connected to an older server, it is hidden.

## Language of what the server writes

Some text is written by the server itself rather than by the assistant or the team: system lines in the chat (for example "The PM handed Checkout a task", or a notice that a run was cut off), the decision cards the server posts (tool approvals, usage limits) and their choices, staff activity lines, the delivery notes under your messages, a staff member's error line, and iPhone notification text (from 0.2.6).

- The server records this text in the report language at the time it is written. When that differs from the app language, the app shows it again in the app language. So with Report language set to Korean and the app in English, this text shows in English.
- What staff write, conversation content, project and staff names, and the original error text a CLI reported are shown as they are.
- iPhone notification text follows that iPhone's app language. After you change the app language and open the app again, the server learns the new one when the app registers the device for notifications again.
- Older apps (0.2.5 and earlier) show the text as the server recorded it.
- A few rare lines (for example error notes that mix in a name or the CLI's own words) still show as the server recorded them.

On a newly installed server, the names it creates first — the HQ project and its AI — and the starting Report language follow the app language when you press **Start on this Mac** in the Mac app (or the terminal's language if you start it from the command line first). Names and settings of a server you already use do not change. On the command line, the PM of a project called Checkout can appear as 'Checkout Lead'.

## Usage

See how much the assistant, PM and staff have used in **Settings → AI models → Usage**.

- **Period and unit**: pick today, 7 days or 30 days, and whether to see tokens or cost. All the charts and rankings below follow.
- **By day**: bars stacked by AI, one color each. Tap a bar (iPhone) or point at it (Mac) to see that day's numbers. When you look at today only, a band split by AI appears instead.
- **Where the tokens went**: cache reads, cache writes, new input and output. **Cache reads** are the earlier conversation read again to carry on with the work. They are usually over 90% of the total, but cheap.
- **By member, by project, by day**: members and projects are listed most used first, days most recent first. Each bar is split by AI color. Staff you have closed stay in the list, marked as closed.
- **AI usage limits**: how much of your account's limits (5-hour and weekly) the CLI last reported as used, and when they reset. These are account-wide, so they don't depend on the period and are not split by member.
- Only the AI that works in IAMCEO is counted. Apps that also count your terminal or other apps may show different numbers.
- Costs are exactly what the CLIs reported, and tokens are added up from the AI's own conversation records. IAMCEO never fills in a guess.
  - Claude Code reports a cost (in US dollars) and tokens. On a subscription plan, that amount differs from what you actually pay.
  - Codex reports tokens only, so it is missing from the charts when you look at cost.
  - Gemini (the Antigravity CLI) reports a cost the CLI estimates, and tokens.
- Up to 0.3.4, tokens were counted far too low. When you update to 0.4.0, the last 30 days are counted again from the conversation records that remain. The screen says so while it is counting, and earlier days show cost only.
- Usage older than 90 days is deleted.
- This group appears only on a server that collects usage; connected to an older server, it is hidden.

## File links in reports, and opening in your editor

A file path in what the assistant or the team writes (`docs/spec.md`, `~/Downloads/a.mp4` and so on) opens a preview when you press it. From 0.2.13:

- **file:line**: a line number after a path with an extension, like `server/http.ts:120` or `ChatView.swift:842:7`, is part of the link too. The preview scrolls to that line and highlights it, on the iPhone as well. Text such as `12:30` (a time), `16:9` (a ratio), `a:b` or `localhost:3000` does not become a link. If the line is beyond the part the preview shows (the first 5,000 lines), the preview says so. A Markdown file opened with a line shows its source so the line can be pointed at.
- **The writer's folder first**: a relative path in a report, an approval card or a document is looked up first in the working folder of the staff member who wrote it. Press `src/pay.ts` in a report from a staff member working in a worktree and you get their version, not the one in the project folder (main). If it is not there, the lookup goes on as before: the project folder, then the other staff folders. An older server looks paths up as before.
- **Editor for opening files (Mac)**: in **Settings → General → This device → Editor for opening files**, pick VS Code, Cursor, Windsurf, Zed or Xcode, whichever is on this Mac. It starts as **Finder / default app** (as before). Once picked, the file preview gets **Open in (editor)**, which opens the file at that line. If the editor cannot open it, the file opens in the default app and a line says so. Saved on this device only.
- **Open folder (Mac)**: a staff member's details (**Run settings → Folder**) and each row of **Settings → General → Project** have **Open folder**. It opens that folder in Finder, the editor you picked, or a terminal app on this Mac (Terminal, iTerm, Ghostty, Warp). Copying a session's terminal command stays in the **⋯** menu.
- The editor, Finder and Open folder appear only when the server runs on this Mac (connected through localhost). Connected to a server on another Mac, they are hidden, since that folder is not on this Mac.

## The command-line tool

A command-line tool ships inside the app. With the app installed, it is here:

```sh
/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo help
```

For everyday use, add a short name to your shell settings (`~/.zshrc`):

```sh
alias iamceo=/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo
```

`iamceo` in these guides means this tool. Its messages follow `LANG`; set `IAMCEO_LANG=en` or `IAMCEO_LANG=ko` to choose. The commands you are most likely to use:

| Command | What it does |
|---|---|
| `iamceo doctor` | Checks this Mac's setup item by item, with a one-line fix for each → [Troubleshooting](troubleshooting.en.md) |
| `iamceo diagnose` | Makes a diagnostic file to attach to a question (no conversation content) |
| `iamceo status` | Server and project status |
| `iamceo open` | Connection address and access code |
| `iamceo send "text"` | Send a message to the assistant from the terminal. With `--to <name>` it goes straight to that staff member (use the PM's name for the PM); the project comes from the current folder (or `--project`). Use `-` as the text to read it from standard input. It is delivered and recorded as if sent from the app |
| `iamceo inbox` · `iamceo inbox answer <cardID> <number>` | See and answer the decisions waiting for you (`--note` adds a memo, `--json` for scripts). Tool approval and usage limit cards are answered in the app |
| `iamceo backup` | A backup right now, with the server stopped (while it runs, use the backups it makes every day) → [Upgrade, backup and uninstall](upgrade-backup-uninstall.en.md) |
| `iamceo upgrade` · `iamceo rollback` | Move to a new version, go back to the previous one |
| `iamceo uninstall` | Stop IAMCEO completely on this Mac |
| `iamceo auth rotate` | Replace the access code (with `--all-devices`, also disconnect every device paired by QR code) → [Security](../security.en.md#if-you-lose-a-device) |
| `iamceo auth revoke-devices` | Disconnect every device paired by QR code (the shared access code stays) |
| `iamceo auth devices` · `iamceo auth revoke-device <ID>` | List the devices paired by QR code with their IDs, and disconnect one of them (other devices can only be disconnected on the Mac that runs the server) |

## Good to know: your terminal environment does not carry over

The server runs as a login item, so it does not get the environment variables and PATH that your shell startup files (`~/.zshrc` and the like) set. An MCP server or hook that works in your terminal can fail here. Put such values in the `env` of the CLI's settings file, and write commands as absolute paths. The details are in [What is different](../../README.md#what-is-different) in the README.

## Next

- Stuck: [Troubleshooting](troubleshooting.en.md)
- On the iPhone: [Connecting an iPhone](iphone.en.md)
- New versions, backups, removal: [Upgrade, backup and uninstall](upgrade-backup-uninstall.en.md)
