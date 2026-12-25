# App Store listing — English (en-US)

[한국어](ko.md) · [About these files](README.md)

The text for the iPhone app's English App Store listing, field by field. Each field is the text block under its heading, copied as is. Limits are App Store Connect's; `tests/appstore-listing.test.ts` checks them.

## name

App name (2–30 characters). Another developer's app already uses the name "IAMCEO" in this locale, so App Store Connect refuses it; the English name adds a short description.

```text
IAMCEO: AI Coding Team
```

## subtitle

Subtitle (up to 30 characters).

```text
Run your AI coding agents
```

## promotionalText

Promotional text (up to 170 characters; can change without a new version).

```text
Tell the assistant what you want. It hands the work to the AI team on your Mac and asks you only for decisions. No Mac yet? Explore the built-in sample.
```

## description

Description (up to 4,000 characters).

```text
Tell the assistant what you want. It hands the work to the AI coding team on your Mac and asks you only for decisions. IAMCEO turns several Claude Code, Codex and Gemini sessions on your Mac into one team that you instruct and approve from this iPhone.

This app connects to the IAMCEO server running on your own Mac. Your chats, decisions and files are stored on that Mac, and there is no IAMCEO account.

WHAT YOU CAN DO
• Aing — tell Aing, your assistant, what you want. Aing gets it to the right part of the team and tells you in the chat when it is done or stuck.
• Now — Aing stays at the top of every tab. Tap to see current work and the decisions waiting for you.
• Inbox — the team's questions and approvals arrive as cards with background, the outcome of each option and a recommendation. Answer with a tap.
• Team — see what each staff member is doing, and open their live terminal when you need to step in.
• Files — open documents, tables, code, images and HTML pages right in the app.
• Status — your to-dos, your Mac's condition and your AI usage limits on one screen.
• Scheduled tasks — say "sort the support questions every morning at 9" and the work starts at that time. Your Mac has to be awake.
• Changed files — in a git repository, read the code the team changed, comment on lines and send the comments back.
• Notifications — get notified on your iPhone when the assistant has something to say or a decision is waiting.

TRY IT WITHOUT A MAC
Tap "Explore the sample" on the first screen to walk through an example company. Talk to the assistant, answer decisions and open files. The sample runs entirely on your iPhone and sends nothing anywhere.

WHAT YOU NEED
• A Mac with Apple silicon on macOS 14 or later, running the IAMCEO server (download it from github.com/yehsung/IAMCEO).
• Claude Code installed and signed in to your own account on that Mac. Codex CLI and, for Gemini, the Antigravity CLI are optional. In a new project the assistant uses Gemini by default, or Claude or Codex if Gemini isn't available; you choose when you create the project and can switch later in Project settings. Each AI tool runs under your own account and its usage limits.
• Tailscale on both the Mac and the iPhone, to connect them securely.
Then scan the pairing QR code shown in the Mac app.

LANGUAGE
The app is available in English and Korean. Change it any time in Settings → General → Language, or, before you connect, from the Language menu at the bottom of the first screen.

PRIVACY
IAMCEO collects no data. There are no ads, analytics or tracking. Notifications go from your Mac straight to Apple, or, if your Mac has no push key of its own, through a small relay run by the developer. No conversation content goes to the relay, and the relay stores nothing it receives.
What you write, and the file contents a job needs, go through the AI tools on your Mac to the company behind the AI you chose. Your chat with the assistant, and the progress it reports, go to the company behind the assistant's AI. In a new project that is Google (the Antigravity CLI) by default, or Anthropic (Claude) or OpenAI (Codex) if it isn't available. In a project that had no assistant before, it starts on an AI you already use there, and nothing goes to a company that project hasn't used until you choose it.

Claude Code is a product of Anthropic, Codex is a product of OpenAI, and Gemini and Antigravity are products of Google. IAMCEO is an independent project and is not affiliated with these companies.
```

## keywords

Keywords (up to 100 characters, separated by commas, no spaces after the commas). No trademarks or other apps' names (App Store Review Guideline 2.3.7).

```text
AI agent,assistant,developer,programming,remote,approval,inbox,CLI,terminal,automation,workflow
```

## whatsNew

What's New in 0.4.0 (up to 4,000 characters). The previous store version was 0.3.4, so this covers what changed since then that matters most on iPhone. Items that need a newer Mac server say so.

```text
AN ASSISTANT IN EVERY PROJECT
• In projects that had no assistant, Aing now takes your messages and passes them to the team. This starts when you update IAMCEO on your Mac to 0.4.0 or later; until then the earlier screens keep working.
• Past chats, decisions and the team's current work stay as they are. The assistant starts on an AI you already use in that project, and you are still asked before the team commits or merges work into your project.
• In projects that already had an assistant, small work that staff finish in their own work folder now goes into your project without asking, and you're told when it does. If files were deleted, the database or a secret is involved, or the change is large, you're asked first. Requires a git project and Mac server 0.4.0 or later.

WORKING WITH THE ASSISTANT
• Tap Aing at the top and it grows to fill the screen, showing current work, decisions waiting for you and requests in progress.
• Schedule work by telling the assistant, for example "sort these every morning at 9". Requires Mac server 0.4.0 or later.
• On mornings when there is something to tell you, the assistant sums up what happened overnight. It is off in projects that had no assistant; turn it on in Project settings. Requires Mac server 0.4.0 or later.

DECISIONS AND FILES
• Decide several things on one card. Pick an answer and add a note for each item, then send them together. Requires Mac server 0.4.0 or later.
• Command approval cards now start with one sentence on what the command would do. Requires Mac server 0.4.0 or later.
• In git repositories, read the files the team changed and send comments on single lines. Requires Mac server 0.4.0 or later.
• Scroll back through earlier output in the terminal, and hear videos and music in Files even in silent mode.
• Fixed a freeze on long approval cards, and quick replies that didn't respond to taps.
```
