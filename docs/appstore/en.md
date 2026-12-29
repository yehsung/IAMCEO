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
• Now — Aing stays at the top of every tab. Tap to see current work, decisions waiting for you and schedules.
• Inbox — the team's questions and approvals arrive as cards with background, the outcome of each option and a recommendation. Answer with a tap. Your own to-dos are here too.
• Team — see what each staff member is doing, and open their live terminal when you need to step in.
• Files — open documents, tables, code, images and HTML pages right in the app.
• Status — your AI usage limits and your Mac's condition on one screen.
• Scheduled tasks — say "sort the support questions every morning at 9" and the work starts at that time. Your Mac has to be awake.
• Website sign-in and GitHub — when work needs a sign-in, do it from a card in the chat.
• Changed files — in a git repository, read the code the team changed, comment on lines and send the comments back.
• Notifications — get notified on your iPhone when the assistant has something to say or a decision is waiting.

TRY IT WITHOUT A MAC
Tap "Explore the sample" on the first screen to walk through an example company. Talk to the assistant, answer decisions and open files. The sample runs entirely on your iPhone and sends nothing anywhere.

WHAT YOU NEED
• A Mac with Apple silicon on macOS 14 or later, running the IAMCEO server (download it from github.com/yehsung/IAMCEO).
• One AI tool installed and signed in to your own account on that Mac: Claude Code, the Codex CLI or, for Gemini, the Antigravity CLI. One is enough. In a new project the assistant uses Gemini by default, or Claude or Codex if Gemini isn't available; you choose when you create the project and can switch later in Project settings. Each AI tool runs under your own account and its usage limits.
• Tailscale on both the Mac and the iPhone, to connect them securely.
Then scan the pairing QR code shown in the Mac app.

LANGUAGE
The app is available in English and Korean. Change it any time in Settings → General → Language, or, before you connect, from the Language menu at the bottom of the first screen.

PRIVACY
IAMCEO collects no data. There are no ads, analytics or tracking. Notifications go from your Mac straight to Apple, or, if your Mac has no push key of its own, through a small relay run by the developer. No conversation content goes to the relay, and the relay stores nothing it receives.
What you write, and the file contents a job needs, go through the AI tools on your Mac to the company behind the AI you chose. Your chat with the assistant, and the progress it reports, go to the company behind the assistant's AI. In a new project that is Google (the Antigravity CLI) by default, or Anthropic (Claude) or OpenAI (Codex) if it isn't available. In a project that had no assistant before, it starts on an AI you already use there, and nothing goes to a company that project hasn't used until you choose it. If you agree to automatic switching, then while the assistant's AI is at its usage limit, your chat and progress go to the company behind another AI you agreed to. You can turn this off in Settings.
A password you enter on a sign-in card goes to your Mac, which uses it only to sign in to that site. IAMCEO doesn't store it.

Claude Code is a product of Anthropic, Codex is a product of OpenAI, and Gemini and Antigravity are products of Google. IAMCEO is an independent project and is not affiliated with these companies.
```

## keywords

Keywords (up to 100 characters, separated by commas, no spaces after the commas). No trademarks or other apps' names (App Store Review Guideline 2.3.7).

```text
AI agent,assistant,developer,programming,remote,approval,inbox,CLI,terminal,automation,workflow
```

## whatsNew

What's New in 0.5.0 (up to 4,000 characters). The previous store version was 0.4.0, so this covers what changed since then that matters most on iPhone. Items that need a newer Mac server say so.

```text
A NEW LOOK FOR AING AND YOUR SCREENS
• Your assistant, Aing, feels alive. It breathes and blinks, and moves differently when it's working or waiting for your answer. Aing is there as soon as you open the app, instead of an empty screen. Open the big Aing and tap it to change how it looks.
• Status now shows your AI usage limits and your Mac on one screen. Tap a limit to see exactly when it resets. Your to-dos moved to Inbox, and current work moved to the Aing screen.
• Long results from the assistant are split into items. Tap one to read it and reply to just that item.

EASIER CONVERSATIONS
• Tap a progress card in the chat to see who is doing what right now and each step from handoff to finish. Requires Mac server 0.5.0 or later.
• When the assistant's AI reaches its usage limit, another AI keeps answering. It asks the first time and switches only after you agree. Meanwhile, your chat and progress go to the company behind that AI. You can turn this off in Settings. Requires Mac server 0.5.0 or later.
• When work needs a website sign-in or a GitHub connection, do it right from a card in the chat. Your password isn't saved. Requires Mac server 0.5.0 or later.
• One AI is enough: Claude, Codex or Gemini. Requires Mac server 0.5.0 or later.
• Fixed missing notifications for some decisions about merging or pushing. Requires Mac server 0.5.0 or later.
```
