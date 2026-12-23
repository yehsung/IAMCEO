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
Give instructions and answer decisions from your iPhone while your Mac does the work. No Mac yet? Explore the built-in sample.
```

## description

Description (up to 4,000 characters).

```text
IAMCEO lets you run AI coding agents like a company. Several Claude Code and Codex sessions on your Mac work as a lead and staff, and you give instructions and make decisions — from your Mac or from this iPhone.

This app connects to the IAMCEO server running on your own Mac. Your conversations, decisions and files stay on that Mac, and there is no IAMCEO account.

WHAT YOU CAN DO
• Home — see at a glance who is working, who is done and who is waiting for you.
• Inbox — staff questions and approvals arrive as cards with background, the outcome of each option and a recommendation. Answer with a tap.
• Chat — tell the lead what you want. The lead hands the work to the right staff member and reports back.
• Files — open documents, tables, code, images and HTML pages right in the app, not as file paths.
• Team — check each staff member's status and context, and open their live terminal when you need to step in.
• Notifications — get notified on your iPhone when a decision is waiting, a staff member is stuck, or work is done.

TRY IT WITHOUT A MAC
Tap "Explore the sample" on the first screen to walk through an example company. Send instructions, answer decisions and open files. The sample runs entirely on your iPhone and sends nothing anywhere.

WHAT YOU NEED
• A Mac with Apple silicon on macOS 14 or later, running the IAMCEO server (a free download from github.com/yehsung/IAMCEO).
• Claude Code installed and signed in to your own account on that Mac. Codex CLI is optional. Each AI tool runs under your own account and its usage limits.
• Tailscale on both the Mac and the iPhone, to connect them securely.
Then scan the pairing QR code shown in the Mac app.

LANGUAGE
The app is in English and Korean. Change it any time in Settings → General → Language, or, before you connect, from the Language menu at the bottom of the first screen.

PRIVACY
IAMCEO collects no data. There are no ads, analytics or tracking. Notifications go from your Mac straight to Apple, or, if your Mac has no push key of its own, through a small relay run by the developer. No conversation content goes to the relay, and the relay stores nothing it receives.

Claude Code is a product of Anthropic, and Codex is a product of OpenAI. IAMCEO is an independent project and is not affiliated with either company.
```

## keywords

Keywords (up to 100 characters, separated by commas, no spaces after the commas). No trademarks or other apps' names (App Store Review Guideline 2.3.7).

```text
AI agent,coding agent,AI team,developer,remote,approval,inbox,CLI,terminal,automation,workflow
```

## whatsNew

What's New in 0.3.4 (up to 4,000 characters). The previous store version was 0.3.3, so this covers 0.3.4 only. Items that need a newer Mac server say so.

```text
• Answer permission prompts from your Mac's terminal on your iPhone. See what your staff wants to do and the actual command, then allow or deny it. Requires Mac server 0.3.4 or later.
• Lock Screen and Home Screen widgets show your Mac's CPU, memory and storage, what your AI team is doing, and your AI account limits. Requires Mac server 0.3.4 or later.
• In projects with assistant mode on, your chat with the assistant is now the main screen. Inbox, team and files are one tap away in the bottom bar.
• A dark gray, compact look is the new default. You can pick another theme in Settings.
• Tapping a decision notification opens that decision right in the chat. Answer the ones still waiting together from the button at the top right. iPhone notifications require Mac server 0.2.5 or later.
• Choose a character, an Aing, for each project's assistant. There are thirteen, so you can tell at a glance whose assistant you're talking to. Requires Mac server 0.3.4 or later.
• The assistant chat is redrawn. Your message goes up the moment you send it, motion is smoother on 120 Hz displays, and you can touch and hold a bubble to copy or share it.
• Every message from the assistant raises a notification, like a messenger, except while you're looking at that chat. Opening the chat clears them. Requires Mac server 0.3.4 or later.
• The assistant gathers news that isn't urgent into one message. Requires Mac server 0.3.4 or later.
• Fixed a case where the app could freeze in chats with only a few messages.
```
