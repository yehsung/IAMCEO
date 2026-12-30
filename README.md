<div align="center">

<img src="docs/assets/icon.png" width="96" alt="IAMCEO icon" />

# IAMCEO

**Your AI assistant. Your dev team.**

Talk to one assistant. Your AI team splits up the work and asks you only for decisions.

Run several Claude Code, Codex and Gemini sessions on your Mac as one team,<br/>
and give instructions and approvals from your iPhone or Mac.

<img src="docs/assets/en/hero.jpg" alt="IAMCEO: chatting with the assistant, Aing, on iPhone, and the assistant and team side by side on Mac" />

[![Latest release](https://img.shields.io/github/v/release/yehsung/IAMCEO?style=flat-square&color=8b5cf6&label=release)](https://github.com/yehsung/IAMCEO/releases/latest)
[![Platform](https://img.shields.io/badge/macOS%2014%2B%20%C2%B7%20iOS%2017%2B-1f1633?style=flat-square&logo=apple)](#install)
[![License](https://img.shields.io/badge/license-Sustainable%20Use%201.0-6d28d9?style=flat-square)](LICENSE)

[Install](#install) · [Quick start](#quick-start) · [User guides](docs/guide/README.md) · [Terms](#terms) · [What is different](#what-is-different) · [How it works](#how-it-works) · [Security](docs/security.en.md) · [Changelog](CHANGELOG.md) · [한국어](README.ko.md)

</div>

## Why use it

Run several AI sessions and you end up with several terminals, checking which one is done and which one is waiting for approval. With IAMCEO you talk to one assistant and answer only what needs a decision. The PM splits up the work and brings the reports together.

- **Just tell the assistant** — Aing, your assistant, turns what you say into a request for the PM, and the PM hands it to the right staff. Aing tells you in the chat when work is done or stuck.
- **Only decisions reach you** — staff questions and approvals collect in the Inbox as cards with background, the outcome of each option and a recommendation. When there are several things to decide, answer them on one card and send them together.
- **It remembers, and looks things up** — ask "How many days did we set for refunds?" and the assistant searches that project's past chats, decisions, reports and files, and shows what the answer is based on. It also remembers your preferred tone and how you like reports.
- **Not only code** — hand over sorting support questions, research or writing documents the same way, and schedule recurring work just by asking.
- **Stop babysitting terminals** — see at a glance in the app who is working, what is done and who is waiting for approval.
- **Open results in the app** — documents, tables, images, videos and HTML pages collect in Files.
- **Keep going away from the desk** — the team keeps working while your Mac is awake, and you instruct and approve from your iPhone.
- **Your records and setup stay on your Mac** — chats, decisions and files live in SQLite on your Mac, and the official CLIs run with your own sign-ins and settings. → [What is different](#what-is-different)

**Keep using the AI subscription you already have.** You only need to be signed in to one of Claude Code, Codex or Gemini. There is no separate API key to create.

## Install

IAMCEO is a pair of native apps for Mac and iPhone, in English and Korean (Settings → General → Language). iPad and the web are not supported. The team can also write its reports and decision cards in English (Settings → General → Report language).

```sh
brew install --cask yehsung/tap/iamceo
```

Or `curl -fsSL https://raw.githubusercontent.com/yehsung/IAMCEO/main/install.sh | sh` · [download the DMG](https://github.com/yehsung/IAMCEO/releases/latest)

**Requires** an Apple Silicon Mac on macOS 14+ and one AI, installed and signed in: [Claude Code](https://claude.com/claude-code), the [Codex CLI](https://github.com/openai/codex) or, for Gemini, the [Antigravity CLI](https://antigravity.google/docs/getting-started). HQ and the PM start on the one you can use on this Mac; if you have several, Claude Code comes first. Each CLI runs under your own account and its usage limits, and what you write, plus the file contents a job needs, goes to the company behind the AI you chose. In a new project the assistant uses Gemini (the Antigravity CLI) by default. If Gemini isn't ready to use, the same AI as the PM is selected instead. You choose when you create the project and can switch later.

**Know this before you start:** by default, the assistant, PM and staff run commands without stopping at approval prompts (Claude Code in `bypassPermissions` mode, Codex with approvals and its sandbox bypassed, the Antigravity CLI with `--dangerously-skip-permissions`). The first time you start on a Mac you choose one of three — don't ask (the default choice), ask only when risky, or ask every time — and you can change it later in Settings. What the server enforces and what is only a promise is in [Who decides](#who-decides); the trust model is in [Security](docs/security.en.md).

**Updating from a version without the assistant?** From 0.4.0 you work with the assistant in every project. Your records and current work carry on, and the assistant starts on an AI you already use in that project. → [What changes and how to go back](docs/guide/upgrade-backup-uninstall.en.md#coming-from-a-version-without-the-assistant)

## Quick start

1. Open IAMCEO and choose **Start on this Mac**. The server registers as a login item and connects right away.
2. The first time you press **New project**, choose whether the AI asks before running commands: **Don't ask** (preselected), **Ask only when risky** or **Ask every time**.
3. Pick a project folder (or make a new one, or bring in a GitHub repository). Every project gets an assistant and a PM.
4. Pick the **AI for the assistant** and the one for the PM. You can change both later.
5. Tell Aing what you want. Aing passes it to the PM, and the PM splits the work among staff.
   > You: Add the support number to the payment-failure screen<br/>
   > Aing: Got it, I've passed it to the PM.
6. Decisions collect in the **Inbox** and results in **Files**. Things only you can do are in **Inbox** too, below the decisions.

**iPhone:** join your Mac and iPhone to [Tailscale](https://tailscale.com), then scan the **Connect iPhone** QR code in the Mac app. Get the iPhone app [on the App Store](https://apps.apple.com/app/id6831782194). If an iPhone that used to connect no longer does, check that Tailscale is running on the Mac; the Mac app tells you when it is off. → [Connecting an iPhone](docs/guide/iphone.en.md)

**When stuck:** Settings → AI models → Runtime checks the engine, the Claude Code, Codex and Gemini sign-ins, Tailscale, start at login and backups, item by item, with a fix for each. `iamceo doctor` does the same from the command line. → [Troubleshooting](docs/guide/troubleshooting.en.md)

### Notifications

- **Mac:** works. Turn on **Mac notifications** in the Mac app's Settings.
- **iPhone:** works with the App Store app. Only Apple's push service (APNs) can wake an iPhone, and only the developer holds the push key for the App Store app, so when your Mac has no key of its own, your server hands each notification to a small **notification relay** run by the developer, which sends it to Apple. The relay receives only the push token, the notification type (for a tool approval, a fixed category such as "delete" or "push"; for a new version of an AI tool, its name and version; when the assistant's AI changes, a category such as "switched" or "returned" and the names of the two AIs), the text language, random IDs and an expiry time — never your chats, commands or file names — and does not store them → [Privacy](PRIVACY.md); its code and how it is run → [relay/README.md](relay/README.md). Your Mac contacts the relay only once you turn on notifications on an iPhone. To turn the relay off, put `"pushRelay": false` in `~/.iamceo/config.json` and restart the server (the App Store app then gets no iPhone notifications). An iPhone app you build yourself can use your own key instead; a Mac with a key never uses the relay → [native guide](native/README.md#iphone-apns-and-signing).
- **Widgets:** see your Mac's state, current work and AI limits on the iPhone Lock Screen and Home Screen → [Widgets](docs/guide/iphone.en.md#widgets--lock-screen-034-and-later)
- **The relay is run by the developer on a best-effort basis.** There is no uptime guarantee, and its limits (currently 200 notifications a day per iPhone and 300 per Mac) may change; changes and any shutdown will be announced on GitHub in advance. Notifications are a nudge: the Inbox and the chat remain the record.

### User guides

| Guide | What it covers |
|---|---|
| [Getting started](docs/guide/getting-started.en.md) | Checklist, install, first project, report language, the command-line tool |
| [Troubleshooting](docs/guide/troubleshooting.en.md) | The self-check, common problems, the diagnostic file, changing the role instructions |
| [Connecting an iPhone](docs/guide/iphone.en.md) | Tailscale and MagicDNS, the pairing QR code, when notifications work |
| [Upgrade, backup and uninstall](docs/guide/upgrade-backup-uninstall.en.md) | Updating and rolling back, backups and a new Mac, retention, exporting and deleting projects, stopping everything |
| [Security](docs/security.en.md) | What IAMCEO trusts, blocks and does not block |

### Uninstall

Moving the app to the Trash alone can leave a running server and AI sessions behind. Stop IAMCEO completely first, then delete the app.

1. In the Mac app, press **Stop completely on this Mac** at the bottom of **Settings → Connection**, or run `/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo uninstall` in a terminal. It puts every session to sleep, removes the login item and stops the engine. Your data (`~/.iamceo`) stays. To delete it too, use `uninstall --purge` (the backups inside it go as well, and it cannot be undone).
2. Delete the app: `brew uninstall --cask iamceo` if you used Homebrew, otherwise move IAMCEO from Applications to the Trash. `brew uninstall --zap --cask iamceo` does step 1, data deletion included, in one go.

The full order is in [Upgrade, backup and uninstall](docs/guide/upgrade-backup-uninstall.en.md#stopping-iamceo-completely-on-this-mac-uninstall).

## Terms

| Name | What it is |
|---|---|
| Assistant (Aing) | The one you talk to, one per project. Passes requests to the PM and brings you news. Reading files and running commands is not its job (a promise in its instructions). |
| PM | One per project. Splits the work, hands it to staff and sums up their reports. Up to 0.3.4, projects without an assistant called it the lead. |
| Staff | A session that does the actual work. A project has several, one per kind of job. |
| Sub-agent | A helper that a staff session starts inside its own CLI for one part of its job. It reports only to that session. |
| Inbox | Where questions and approvals wait for your answer. |
| HQ | The space that belongs to no project. You talk to Aing here too. It creates new projects for you and handles one-off jobs. It has no staff, its working folder is your home folder, and it cannot be archived. |

## Screens

<table>
<tr>
<td width="25%" align="center"><img src="docs/assets/en/iphone-chat.jpg" alt="Chat with the assistant, Aing, on iPhone" /><br/><b>Aing</b> — hands work over, tells you when it is done</td>
<td width="25%" align="center"><img src="docs/assets/en/iphone-aing.jpg" alt="The iPhone screen that opens when you tap Aing" /><br/><b>Now</b> — tap Aing at the top to open it</td>
<td width="25%" align="center"><img src="docs/assets/en/iphone-inbox.jpg" alt="Inbox on iPhone" /><br/><b>Inbox</b> — choose with a recommendation and its reason</td>
<td width="25%" align="center"><img src="docs/assets/en/iphone-status.jpg" alt="Status screen on iPhone" /><br/><b>Status</b> — AI usage limits and your Mac</td>
</tr>
</table>
<table>
<tr>
<td width="33%"><img src="docs/assets/en/mac-chat.jpg" alt="Chat on Mac" /><br/><b>Chat on Mac</b> — the assistant in the middle, and the Aing panel with current work and schedules on the right</td>
<td width="33%"><img src="docs/assets/en/mac-inbox.jpg" alt="Inbox on Mac" /><br/><b>Inbox on Mac</b> — cards to decide, and past ones</td>
<td width="33%"><img src="docs/assets/en/mac-team.jpg" alt="Team on Mac" /><br/><b>Team on Mac</b> — working, idle, at an approval prompt, asleep</td>
</tr>
</table>

The iPhone app has five tabs: Aing, Inbox, Team, Files and Status. On Mac your projects are on the left and the chat with Aing is in the middle, and the right side shows one of Aing, Inbox, Team, Files and Status (⌘1–5). ⌘6 takes you to the message box. Archived projects, and projects without an assistant on a server at 0.3.4 or older, open in the earlier layout: Home, Inbox, Team, Chat and Files.

### Features you can use when you need them

- **Scheduled tasks** — tell the assistant something like "sort the support questions every morning at 9" and the work starts at that time. Your Mac has to be awake.
- **Morning briefing** — on days when there is something to tell you, the assistant sums up what finished overnight and which decisions are waiting.
- **What I remember about you** — up to 12 notes, such as tone or how you want reports, shared by the assistants of all projects. You can see, edit and delete them, or turn this off.
- **Changed files** — in a git repository, read what staff changed, comment on lines and send the comments back.
- **Restore points** — in a git repository, restore files a staff member changed to how they were before an earlier instruction. Files over 5 MB and commit history are not restored.
- **Switch the assistant's AI automatically** — when the assistant's AI reaches its usage limit, another AI keeps answering, and it goes back when the limit resets. It switches only after you agree, and while it is switched your chat goes to the company behind that AI.
- **Progress cards** — tap a progress card in the chat to see who is doing what right now and each step from handoff to finish.
- **Website sign-in** — when web work needs a sign-in, a card appears in the chat. Your password goes only into the browser on your Mac, and IAMCEO does not save it. A separate browser (about 200 MB) is downloaded from Google the first time it is needed.
- **GitHub** — in projects where you turn it on, press a card to push a branch or open a pull request, and hand issues to the team. Uses the `gh` sign-in on your Mac; if you aren't signed in, connect from the card that appears in the chat.
- **Preview** — open a screen the team is running in the Mac app, mark it up and send your feedback.
- **Start with the recommendation** — in git projects, when you turn this on and your answer is late, Claude or Gemini staff working in their own folder start on the recommended option, but only on work that can be undone. Nothing is merged until you answer.
- **Deliver messages while working** — a Claude staff member reads your message as soon as the current step ends, not after the whole job.

## What is different

Only what the code actually does.

- **Decisions do not get buried in the chat.** The team's questions and approvals become cards in the Inbox (short questions the assistant asks to understand your request stay in the chat, with quick replies). When the PM passes your words on to staff, the server compares the quote with what you really wrote and labels it as confirmed or unconfirmed.
- **Delivery is checked, not assumed.** After your message is typed into a CLI, the server looks for it in the session record that the CLI itself writes. When it cannot tell, it does not type the message a second time. If the network drops or a usage limit hits, it continues once that clears.
- **The record stays with you.** Chats, decisions and files are kept in SQLite on your Mac and survive AI account changes.
- **Your CLI setup carries over.** IAMCEO starts the official `claude`, `codex` and `agy` programs in your project folder, as your own user, with your normal configuration folders. It never writes to the CLIs' settings files, and changes only what is listed further down, for its own sessions. The rest loads as usual:
  - your sign-in and subscription
  - your user and project settings (`~/.claude/settings.json`, the project's `.claude/` folder, `~/.codex/config.toml`), hooks included
  - the MCP servers in your settings files — IAMCEO adds one of its own for the session
  - your skills, custom commands, and plugins that do not start an MCP server
  - `CLAUDE.md` and `AGENTS.md` — IAMCEO's role instructions are passed in next to them, not in their place

  One thing does not carry over: your terminal's shell environment. The server runs as a login item, so it does not get the environment variables and PATH that your shell startup files (`~/.zshrc` and the like) set, and the CLIs run with the server's environment. Anything that depends on an environment variable (an MCP server that refers to `${GITHUB_TOKEN}`, a sign-in through `ANTHROPIC_API_KEY`) or on a particular PATH (an MCP server or hook that calls `uvx` or `node` installed through pyenv, mise or cargo) can work in your terminal and fail here. Put such values in the `env` of the CLI's settings file, and write commands as absolute paths. Open Settings → AI models → Runtime: the **Tools that only work in Terminal** row lists the tools only your terminal has, and picking one adds its folder to the end of the server's PATH (from the next server restart; commands it already finds stay the same).

  What IAMCEO sets for its own sessions, each time it starts one:
  - claude.ai connectors and plugins that start an MCP server are off at first, to use fewer tokens; turn them on under **Personal tools loaded for the AI team** in Project settings
  - the permission mode you chose in IAMCEO, and permission to call IAMCEO's own tools without a prompt
  - the model and effort, only if you picked them in IAMCEO; otherwise the CLI's own default
  - Claude Code: the status line is wrapped so IAMCEO can read context usage (your own status line command still runs), and prompt suggestions are off. IAMCEO also sets the size at which automatic compaction starts and a limit on command output, and loads some built-in skills by name only
  - Claude Code: hooks for these sessions only, through which the CLI itself writes session start, prompt received, turn end, error type and compaction to `~/.iamceo/run/events`, one line each and no message text. Another hook turns tool approval prompts into Inbox cards, and some features you turn on add their own, such as the git guard. Your own hooks stay as they are
  - Codex: multi-agent is on, the update check at start is off, and the role instructions go in as `developer_instructions`, which takes the place of one set in your `config.toml` for these sessions
  - Gemini (Antigravity CLI): the role instructions, the connection to IAMCEO's tools and the event hooks live in a per-session folder under `~/.iamceo/run` that is passed with `--add-dir`. The status line of these sessions is replaced by IAMCEO's so it can read context usage and the conversation ID (your own status line command is not shown in them), and tips and surveys are off. Nothing is written to your `~/.gemini` settings or to the project folder

**What it does not do**

- **Separate folders, not full isolation.** In a git project each staff member gets their own work folder at `.worktrees/<name>` inside the project, with nothing to turn on, and folders are cleared once they're no longer needed. Hooks also block risky git commands and writes to the original folder, but they aren't a wall. If the project isn't a git repository, has submodules, or storage is low, staff share the project folder and you're told why. Staff who were already there get a folder the next time they need to edit files → [Security](docs/security.en.md)
- **Risky or large changes are merged only after you say yes.** Small finished work goes into your project without asking, and you're told when it does. If the work deletes files, changes the database structure, environment or deployment settings, contains a secret or a large file, or is a large change, you get a card first, and it is merged into the branch named on the card. Conflicts are returned as a file list, not resolved, and merging never pushes.
- **No sandbox of its own.** Agents run as your macOS user with the permission mode you chose → [Security](docs/security.en.md).

## How it works

**Use what is already good, build only what was missing.** IAMCEO does not ship its own AI model, terminal multiplexer or agent protocol. What it builds is the roles of assistant, PM and staff, the Inbox, delivery checks, Files and the two apps.

```mermaid
flowchart LR
    APP["Mac · iPhone apps<br/>(SwiftUI)"] -- "REST · WebSocket<br/>Tailscale" --> D["IAMCEO server<br/>delivery queue · decisions · files"]
    D --- DB[("SQLite")]
    D -- "holds terminals" --> CORE["herdr-core"]
    CORE --> S["Assistant"] & L["PM"] & W["Staff"]
    S & L & W --> CLI["Claude Code · Codex · Gemini<br/>chosen per session"]
    CLI -- "MCP tools<br/>request · team_assign · ask · post · file" --> D
    classDef own fill:#8b5cf6,stroke:#6d28d9,color:#ffffff
    classDef reuse fill:#f4f1fa,stroke:#b8a9d9,color:#1f1633
    class APP,D own
    class DB,CORE,S,L,W,CLI reuse
```

<sub>Purple is what IAMCEO builds; the light boxes are reused as they are.</sub>

### Reused

| Job | What does it | What you get |
|---|---|---|
| The AI and its coding tools | The official [Claude Code](https://claude.com/claude-code), [Codex CLI](https://github.com/openai/codex) and [Antigravity CLI](https://antigravity.google/docs/getting-started) | The AI subscription and sign-in you already have, with no separate API key to create. New CLI features arrive as soon as the CLI ships them. |
| Holding terminals | [herdr-core](https://github.com/herdrdev/herdr-core) | Sessions stay alive when you close the app or restart the server, so work goes on. |
| Talking to the agents | The [MCP](https://modelcontextprotocol.io) standard | Reports and requests arrive as tool calls, so everything is recorded. |
| Server and data | [Bun](https://bun.sh) and SQLite | No database server to install. Your data sits in one folder on your Mac (`~/.iamceo`: a SQLite database and the attachments), and the server makes a verified backup of it once a day. Only one runtime package. |
| Terminal view | [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) | See a staff member's real terminal inside the app, and type into it. |
| Remote access | [Tailscale](https://tailscale.com) | No open ports and no relay for remote access. The only server the developer runs is the iPhone notification relay, which cannot reach your Mac. |
| Notifications, secrets, always-on | macOS notifications, APNs, Keychain, launchd | The way macOS and iOS already do it. iPhone notifications use the developer's relay or your own key → [Notifications](#notifications). |

### Design rules

- **The official CLIs, unchanged.** Claude Code, Codex and the Antigravity CLI run in interactive terminals under your own sign-ins. IAMCEO only adds role instructions, an MCP connection, and settings and hooks for its own sessions, and never edits the CLIs' global settings.
- **No guessing at state.** Whether a member is working or done comes from the record the CLI writes. The terminal screen is read only for things the record leaves out, such as approval prompts. When that is unknown, IAMCEO stops typing and asks you to check.
- **Reports and requests come in as tool calls.** Reports (`post`), decisions (`ask`), files (`file`) and assignments (`team_assign`) are all recorded. Some confirmation prompts that a CLI shows in its terminal are read from the screen and turned into decision cards.

### Who decides

You do. But part of that is enforced by the server and part is a promise the agents are instructed to keep. The two are not the same.

| Rule | Held by |
|---|---|
| Each role can call only its own tools. Only the PM can assign work to staff; the assistant cannot assign work to staff; only HQ can create a project. | **Server** |
| Every message an agent receives starts with a source label written by the server (you, the assistant, the PM, a report, the system). Text that imitates a label is turned into a quote. | **Server** |
| When the PM quotes you to staff, the server compares the quote with your original words and marks it confirmed or unconfirmed. | **Server** |
| Your answer to a decision goes straight to the staff member who asked. The PM cannot reword it on the way. If you answer in the chat with the assistant, it can answer the card for you with your words; the card says so, and you can answer again. | **Server** |
| A file an agent uploads must be inside its working folder. Secret folders, key files and IAMCEO's own data are refused. | **Server** |
| Pushing, deploying, deleting, sending anything outside and spending money happen only after you have said so in your own words. | **Instructions** — a promise the agents follow, not a block. As a safety net, hooks also block two things: risky git commands such as a force push in git projects, and pushing or deploying before you answer while work runs on a recommendation |
| The assistant passes work to the PM instead of reading files or running commands. | **Instructions** — the assistant also runs in the project folder with the same permission mode as other sessions |

Commits depend on Project settings. In a new project, staff commit the work you gave them without asking. In a project updated to 0.4.0 from a version without the assistant, they still ask first. Staff working in their own work folder commit inside it without asking. Small finished work is also merged into your project without asking, but in projects where staff ask before commits, they always ask before merging too. Pushing and deploying are always asked about.

The server marks what you said; stopping at that mark is up to the agent. An agent that ignores its instructions can still run `git push`, because it runs as your user. Choose "ask only when risky" or "ask every time" if you want the CLI itself to stop first.

Components are in [architecture](docs/architecture.md) and every rule in the [operating model](docs/operating-model.md) (both in Korean). The trust model is in [Security](docs/security.en.md), and the guides for using IAMCEO are in [docs/guide](docs/guide/README.md).

<details>
<summary><b>Build from source</b></summary>

Requires Xcode 26, [XcodeGen](https://github.com/yonaskolb/XcodeGen) and [Bun](https://bun.sh) 1.4.5+.

```sh
git clone https://github.com/yehsung/IAMCEO.git && cd IAMCEO
bun install
bun run build:native            # dist/native/IAMCEO.app
open -n dist/native/IAMCEO.app --args --demo   # sample workspace on an in-app stand-in server, no connection
```

Tests run isolated, with a temporary data home, automatic ports and fake CLIs:

```sh
bun run check   # typecheck · server tests · app tests · unsigned builds
```

To install on your own iPhone, set the bundle ID and team in `native/project.yml` to yours → [native guide](native/README.md)

The steps for signing, notarizing and publishing the apps are in the [release procedure](docs/releasing.md) (Korean).

</details>

## Thanks

IAMCEO stands on good tools. [herdr-core](https://github.com/herdrdev/herdr-core) (Apache-2.0) keeps the terminals alive, [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) (MIT) renders them, and [agent-browser](https://github.com/vercel-labs/agent-browser) (Apache-2.0) carries out the team's web work. Notices for every bundled third-party component are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

IAMCEO is **source-available** under the Sustainable Use License 1.0 plus IAMCEO Additional Permissions.

- Free to use personally and inside your company, modify, share free of charge, and use as a tool for client work.
- Selling IAMCEO or a modified version, offering it as paid hosting or SaaS, or embedding it in a commercial product needs separate permission.

See [LICENSE](LICENSE), the plain-language [LICENSING.ko.md](docs/LICENSING.ko.md) (Korean) and [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, see [SECURITY.md](SECURITY.md). Versions published before November 7, 2026 (including v0.1.0) were released under AGPL-3.0-only, and recipients keep those rights.
