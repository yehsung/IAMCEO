# Upgrade, backup and uninstall

[한국어](upgrade-backup-uninstall.md) · [All user guides](README.md)

`iamceo` below is the command-line tool inside the app (`/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo`) → [Getting started](getting-started.en.md#the-command-line-tool)

## Knowing when a new version is out

- **Mac app:** while it runs, it asks GitHub for the latest release once a day. When there is a newer one, a "New version available" row appears under **Settings → Connection → App**, and **Download** opens the release page. It only tells you; nothing is downloaded or installed on its own. What that request carries is in the [privacy policy](../../PRIVACY.md).
- **iPhone app:** the App Store handles updates.

## Moving to a new version

Update the way you installed. Your data (`~/.iamceo`) stays as it is either way.

| Installed with | Update with |
|---|---|
| Homebrew | `brew upgrade --cask iamceo`. Homebrew stops the server and removes the login item when it upgrades or reinstalls; afterward press **Start on this Mac** in the app once (staff sessions continue) |
| The install script or the DMG | Quit the IAMCEO app, then `iamceo upgrade` (or run the install script again, or replace the app with the one from the new DMG) |

`iamceo upgrade` works in this order:

1. It downloads the latest release (or the one you name, as in `--version v0.2.4`) and checks the checksum, the publisher's signature and Apple's notarization.
2. **It rehearses the new version on a copy of your current database.** The original is only read. If the rehearsal fails, nothing is changed.
3. It records the previous version in `~/.iamceo/upgrades/<id>/` (service settings, a database copy, the previous app).
4. It stops the server, replaces the app, starts it again and checks that it is ready. **If it is not ready in time, it rolls back to the previous version by itself.**

`iamceo upgrade --dry-run` only shows what it would do. A running app is never replaced, so quit the app first. For an app installed with Homebrew it tells you to use `brew upgrade`, so Homebrew's records stay right. It does not move to a lower version unless you add `--allow-downgrade`; to go back, use `iamceo rollback` below.

| Option | What it does |
|---|---|
| `--version v0.2.4` | Moves to this version instead of the latest |
| `--dry-run` | Only shows what it would do |
| `--timeout <seconds>` | How long to wait for the new version to be ready (10 to 3600 seconds, 120 by default). It waits longer on its own when the server started slowly in the rehearsal |
| `--from <address or folder>` | Uses the release files (`SHA256SUMS` and the DMG) at this place instead of GitHub. Takes `https://`, `file://` or a folder path (a relative path is taken from the current folder) |
| `--force` | Replaces an app installed with Homebrew with this command anyway (not recommended) |
| `--allow-downgrade` | Allows moving to a lower version |
| `--skip-rehearsal` | Skips the rehearsal on a copy of the database (not recommended) |

If you run the server from source (a git checkout), upgrade to a commit instead of a version: `iamceo upgrade <commit>`. Only a commit ahead of the current one is taken, and a checkout with uncommitted changes is refused.

### The server after you replace the app

- **Homebrew:** `brew upgrade` and `brew reinstall` stop the server and remove the login item before replacing the app. When they finish, open the IAMCEO app and press **Start on this Mac** once to register the new version's server. Staff sessions continue, because the engine holds them.
- **The install script or a DMG:** when you replace only the app, the server keeps running the old version until it restarts. The Mac app notices and asks once, **Restart the server on the new version?** Pressing **Restart** switches to the server inside the new app. To do it later, use the **Restart on the new version** row under **Settings → Connection → Server**. Staff sessions continue through the restart, because the engine holds them.

The question appears only for an installation the app manages itself (installed as an app and registered with **Start on this Mac**). A server you run from source is never asked about or restarted.

### When the app and the server do not match

The app shows a notice only when the two really do not match: "update the app" when the app is the older one, "the server is an older version" when the server is. Otherwise nothing is shown, even when the version numbers differ.

## Coming from a version without the assistant

From 0.4.0 you work with the assistant, Aing, in every project. If you used 0.2.x, or 0.3.x with assistant mode off, all your projects switch over the first time the updated server starts. There is nothing for you to do. Archived projects stay as they are and switch when you restore them.

**What stays the same**

- Past chats, decisions, to-dos, files and standing rules are all there. Your chat with the lead is right above the assistant's first message.
- Staff carry on with their work. The lead finishes answering the messages it already received, and those answers appear in the same chat. Messages not delivered yet go to the assistant.
- Projects that already had an assistant keep its AI and their settings.

**What changes**

- **You talk to the assistant.** The lead becomes the PM and splits the work among staff. The assistant passes on what you need from team reports, and Team shows each member's latest reports. On iPhone the chat with the assistant is the first screen; on Mac it is always in the middle.
- **You are still asked before commits.** Only staff working in their own work folder commit inside that folder without asking, and they ask before finished work is merged into your project. If you turn on **Commit without asking** in Project settings, small finished work is merged without asking too. The morning briefing and suggestions are off. Tell the assistant "sum things up every morning", or turn them on in Project settings.
- **AI usage goes up.** Each project gets one more AI session for the assistant. It sometimes works without a message from you, to pass on news from the team.
- **You can still talk to the PM directly.** Press **Talk to the PM directly** on the card shown once after the update, or the same button under the PM in Team.
- **If you edited the lead's instructions** (`conductor.md`, `conductor.extra.md`), see how they carry over in [Changing the role instructions](troubleshooting.en.md#changing-the-role-instructions).

**The AI the assistant uses**

The assistant starts on an AI you already use in that project. If you used several, it picks in the order Gemini, Claude, Codex. If you had an assistant before and turned it off, it continues with that AI and that conversation. Nothing is sent to an AI company that project hasn't used until you choose it yourself. To switch, change **AI for the assistant** in Project settings.

If no AI is available, the card **The assistant needs an AI to run on** appears. Sign in to an AI on the Mac and the assistant starts and receives what you wrote in the meantime.

**When only the app or only the server is updated**

- **Only the app is new:** projects without an assistant keep the earlier screens and you talk to the lead as before. A line at the top says that updating IAMCEO on your Mac lets you talk to the assistant.
- **Only the server is new:** the assistant answers. In a 0.2.x app the input box still looks as if you are writing to the lead. A 0.3.4 app shows the assistant's screens, but its switch for turning the assistant off no longer works. Update the app too.

### Going back to an earlier version

| Going back to | Chats made after the update | The assistant |
|---|---|---|
| 0.3.3 or 0.3.4 | Kept | Stays. You can turn it off in that version's Project settings |
| 0.2.x or 0.1.0 | Not shown in the old app. They are kept aside, not deleted | None. You return to the data from just before the update |

If you updated with `iamceo upgrade`, use `iamceo rollback` → [Going back to the previous version](#going-back-to-the-previous-version). If you updated with Homebrew, the install script or a DMG, there is no upgrade record and `iamceo rollback` refuses. In that case, go back by hand.

**To 0.3.3 or 0.3.4**

1. In the Mac app, press **Settings → Connection → Stop completely on this Mac**. **Do not press Delete the data too.** Then quit the app.
2. If you ever moved artifact pictures out of the database, run `iamceo files pictures put-back` in Terminal.
3. Run `iamceo db step-down 33`. Chats and decisions stay, and the data is converted to a format the older version can open.
4. Get the DMG of the version you want from the [releases page](https://github.com/yehsung/IAMCEO/releases), replace the app, open it and press **Start on this Mac**.

**To 0.2.x or 0.1.0**

The data from just before the switch is in `~/.iamceo/iamceo.db.before-secretary-<number>.bak`. It is kept for 30 days after the update. To keep it longer, copy it to a folder outside `~/.iamceo`. Once the copy is deleted, 0.2.x and 0.1.0 can't show your chats up to now. You can still go back to 0.3.3 or 0.3.4 at any time as described above.

1. Press **Stop completely on this Mac** as above (**do not press Delete the data too**) and quit the app.
2. Move the current data to another folder. Do not delete it. The `-wal` and `-shm` files may not exist.

   ```sh
   cd ~/.iamceo
   mkdir after-0.4.0
   mv iamceo.db iamceo.db-wal iamceo.db-shm after-0.4.0/
   ```
3. Copy the earlier data into place. If there are several copies, take the one made on the day you updated.

   ```sh
   ls -l iamceo.db.before-secretary-*.bak
   cp iamceo.db.before-secretary-<number>.bak iamceo.db
   ```
4. Get the DMG of the version you want from the [releases page](https://github.com/yehsung/IAMCEO/releases), replace the app, open it and press **Start on this Mac**.

When you update to 0.4.0 or later again, the data you have then is switched over afresh. The chats in `after-0.4.0` are not merged back on their own.

## Going back to the previous version

```sh
iamceo rollback --dry-run   # see what it would roll back first
iamceo rollback
```

This returns to the version before the last `iamceo upgrade`. Quit the app first. The options are `--yes`, `--stop-programs` and `--database-copy` (below), `--dry-run` and `--timeout <seconds>` (how long to wait for the restored version to be ready). It shows the version running now and when the upgrade was recorded.

- **It rolls back only when the version running now is the one that upgrade installed.** If you changed the version after that through a DMG, the install script or Homebrew (or git directly, for a source checkout), it changes nothing and refuses, so you do not skip several versions back or get an old database copy.
- **Going back from 0.4.0 to 0.3.3 or 0.3.4 keeps your chats and decisions.** Instead of restoring a copy, the current database is converted to a format the older version can open. If something has to finish first, such as a program the team keeps running or a file restore in progress, nothing is changed and you are told why (`--stop-programs` stops the programs too). Scheduled tasks do not run on the older version and continue after you upgrade again. To go back to the pre-upgrade copy as before, add `--yes --database-copy`. Programs the team keeps running then stay on and the older app does not show them, so their names are listed. Add `--stop-programs` to stop them first.
- **Going back from 0.4.0 to 0.2.x or 0.1.0 restores the database copy taken before the upgrade.** Those versions can't use data that has been switched over to the assistant.
- Otherwise, if the new version upgraded the database structure, the database copy taken before the upgrade is restored too. That needs `--yes` to proceed.
- In that case, if the database copy to restore is missing because it was deleted or moved, nothing is changed and you are told so. **Conversations and decisions made after the upgrade are not in the restored database.** They are not deleted; they are kept aside in `~/.iamceo/upgrades/<id>/after-upgrade-<time>/`, and that folder is never removed when old upgrade records are cleaned up. The rollback tells you where it is.
- A rollback puts the app (or the commit, for a source checkout) back first and then the database. If anything fails on the way, it puts everything back as it was and starts the server again. The record is left as it was, so you can run `iamceo rollback` again once the cause is fixed. A source checkout with uncommitted changes is refused before the server is stopped.
- **When a rollback restores the database copy, staff sessions opened after the upgrade are ended.** The older database does not know them, and left running they would keep staff from receiving messages. Sessions from before the upgrade carry on.
- If the Mac shut down or Terminal closed in the middle of an upgrade or a rollback, run the same command again. It picks up where it stopped. If a rollback stopped after the app had already been switched to the older version, that version's `iamceo rollback` may refuse with "The previous app is missing". In that case run `iamceo upgrade` to start the new version again, then roll back. Your data is unchanged.
- The two most recent upgrade records (`~/.iamceo/upgrades`) are kept whole; older ones lose their large copies (the previous app, the pre-upgrade database copy). An upgrade that was rolled back once is not rolled back again.
- Automatic rollback happens only when a new version fails to start. Whether to roll back a version that is already running well is your call.
- **If an assistant, PM or staff member uses Gemini, switch them to another CLI or close them before rolling back to 0.2.9 or earlier.** Servers on 0.2.9 or earlier do not know Gemini (the Antigravity CLI). The database stays as it is, so those sessions remain on the team list and the older server tries to start them on Codex.
- **Staff whose work folder was cleared may need it back on an older version.** 0.3.x makes it again when it wakes them, and lets at most 2 staff with work folders work at the same time in each project (the rest wait their turn). 0.2.x doesn't know about work folders, so if a staff member won't wake after going back to 0.2.x, run `git worktree add .worktrees/<name> <base branch>` in the project folder.
- **If you turned on the HTTPS address, it is turned off before the rollback.** The older version may not know about it, and it could treat requests from other devices through that address as coming from this Mac. If it cannot be turned off, nothing is rolled back and you are told why. To use it again afterward, turn it on in Settings → Connection → HTTPS address, then use a new QR code to pair any iPhone that was connected through it. `iamceo upgrade --allow-downgrade` to an older version does the same; upgrading forward leaves it on.

## Backups

While it runs, the server makes a verified backup in `~/.iamceo/backups` **once a day**, keeping 7 daily and 4 weekly copies. The Backup item of the self-check (`iamceo doctor`) shows when the last one was made.

| In a backup | Not in a backup (keep these yourself) |
|---|---|
| The database (conversations, decisions, to-dos, work, the file list, settings) | Files in your project folders (keep your code in git or similar) |
| The attachments conversations and files refer to | Claude Code, Codex and Antigravity CLI sign-ins and session records |
| `config.json` (with the access code), and `apns.json` if there is one | The iPhone push key (`.p8`) |
| | Role instructions you edited in `~/.iamceo/roles` (`<kind>.md`, `<kind>.extra.md`) |

- A backup records a hash for every file and checks the database's integrity. The heavy checks run apart from the server, so the app does not stall while a backup runs.
- On a Mac disk (APFS) attachments and the database are cloned into the backup, so only what changed takes extra space. Once a week a full separate copy of the database is made. Changing an original file later does not change the copy in the backup.
- If an attachment was deleted from `~/.iamceo` by hand, the copy in an earlier backup is carried over. If no earlier backup has it, the backup is made without that attachment, and both the output of `iamceo backup` and **Settings → AI models → Runtime** in the app say which attachments are missing.
- **A backup contains the access code as it is.** Treat a copy like a password. Keys of devices connected with a QR code are stored only as hashes.
- Backups sit on the same disk, so they do not protect against a disk failure. A cloned attachment shares the same spot on the disk with the original and with every backup: if that spot goes bad, the attachment breaks in the original and in every backup at once, and backups made before then are refused by the check when you restore. Copy the newest `snapshot-<id>` folder to another disk, such as an external disk or another Mac; a copy on another disk is a full, independent copy.
- If the backup folder holds `pre-<commit>-<date>-<time>` folders (a database copy made before a deploy) or `app-pre-<version>-<date>-<time>` folders (the app moved aside before an install), the server keeps only the newest 3 of each kind at every backup, and never removes one less than a day old. Pre-migration database copies (`~/.iamceo/iamceo.db.pre-v*.bak`) are likewise trimmed to the newest 3 (plus any from the last day) each time the server starts.
- The server deletes pre-migration copies and the copy from just before the switch to the assistant (`~/.iamceo/iamceo.db.before-secretary-*.bak`) after 30 days. It does so only when there is a good daily backup, and it keeps copies an unfinished upgrade or rollback may need. The copies `iamceo upgrade` keeps in `~/.iamceo/upgrades` are not part of this, so `iamceo rollback` still works after 30 days.
- `iamceo backup` works only when it can have the data folder to itself. While the server runs it is refused ("The running server is using the data folder, so no backup was made now"); use the backups the server makes every day.
- If you edited role instructions or added rules (`~/.iamceo/roles/<kind>.md`, `<kind>.extra.md`, see [Troubleshooting](troubleshooting.en.md)), that folder is not in the backup. A restore brings back the default instructions, so copy the folder yourself.

## Starting a new Mac from a backup

When you move to a new Mac or reinstall macOS, bring conversations, decisions and files back from a backup.

1. **On the old Mac,** copy the newest backup folder (`~/.iamceo/backups/snapshot-<id>`, or one made with `iamceo backup --directory <external disk>`) to the new Mac. On the new Mac, keep it **outside** the data folder (`~/.iamceo`), for example on the Desktop. A backup holds the access code, so treat it like a password. If you edited role instructions, copy the `~/.iamceo/roles` folder too, and put it into `~/.iamceo/roles` on the new Mac after the restore. If you will not keep using the old Mac, run `iamceo uninstall` there after copying (your data stays).
2. **On the new Mac,** install IAMCEO and the AIs you used on the old Mac (Claude Code, the Codex CLI, the Antigravity CLI; signed in), and Tailscale if you use it. Do not press **Start on this Mac** yet: it creates a new data folder, and the restore is then refused. If you already pressed it and have nothing on the new Mac to keep, remove that folder with `iamceo uninstall --purge` first.
3. Restore into the data folder the app uses (`~/.iamceo`). A restore goes only into a folder that is **empty or does not exist yet**, with outgoing delivery switched off. It may be the same path the backup was made from, as on a new Mac with the same user name. A folder that still holds data is refused, never overwritten.

   ```sh
   iamceo restore ~/Desktop/snapshot-<id> --destination ~/.iamceo
   iamceo restore reconcile
   iamceo restore resume
   ```

   `reconcile` and `resume` work on `~/.iamceo` (if you restored elsewhere, point `IAMCEO_HOME` at that folder). `reconcile` conservatively settles the deliveries and notifications that were in flight when the backup was made (it holds them rather than sending them again), and `resume` then allows outgoing delivery and switches back on the projects that were running at backup time. Both run with the server stopped, and neither starts the server or an AI session. To keep using both Macs, add `--clone` to the first line to restore as a new server. The clone refuses the keys of devices connected to the old Mac and gets a new access code (see it with `iamceo open`). Scheduled tasks that were on are paused in the clone so the two Macs don't both do the same work. Turn on the ones the new Mac should run in the app.

   Messages that were still waiting when the backup was made may already have been delivered, so they are not sent automatically. Resend them or stop sending from the delivery notice in the app.
4. Open the IAMCEO app and press **Start on this Mac**. The server is registered as a login item with the restored data and access code, and the app connects right away.
5. Put each project's folder (your code) at the same place on the new Mac, or change the project's folder in Project settings. The assistant, the PM and staff move to the new folder too. HQ opens in the new Mac's home folder without any setting. CLI session records are not in the backup, so staff start new sessions.
6. The iPhone's address has changed: connect it again with a new QR code. A restored server switches every notification device off, so turn notifications on again on each device that used them.

## How long records are kept

- **Conversations, decisions, to-dos and files are kept until you delete them.**
- Records the server keeps only for itself are cleaned up after a fixed time. The copy of the text typed into an AI session is cleared 30 days after that delivery finished (a hash of what was sent is kept), and run records and receipts are deleted 90 days after they finished. Records of work that has not finished are never deleted.
- Server logs roll over when they fill up, and only a few old files are kept. Only the five most recent diagnostic files are kept.

## Tidying up piled-up file versions

When a file is revised, its older versions fold under "Earlier versions", so Files shows only the latest one. Files uploaded before 0.2.10 whose versions were never linked (v1…v11 of the same deck, for example) can be tidied up once. Nothing is deleted; only the versions are linked.

1. Run `iamceo files tidy` in Terminal. It shows, per project, how many version groups would form, how many older versions would fold and a plan number, and changes nothing. Add `--show-titles` to see the titles in each group, or `--project <projectID>` for one project.
2. If the plan looks right, run `iamceo files tidy --apply --plan <plan number>` as it suggests. If files changed since you checked, nothing is applied; start again from step 1. Open decisions keep pointing at the same files.
3. To undo, run the `iamceo files tidy --undo <batch number>` it printed when applying.

While the server is running the command goes through the server on this Mac (the app shows the result right away); while it is stopped it opens the data directly.

## Keeping artifact pictures outside the database

The pictures inside an artifact go into the database again with every new version. If you have many artifacts and `~/.iamceo/iamceo.db` has grown, each picture can be kept once, in a file. What you see in the app, exported files and search results stay the same, and an update never does this on its own.

1. Run `iamceo files pictures move --dry-run` in Terminal. It only shows how much would be saved.
2. Run `iamceo files pictures move` to move the older versions first. Add `--all` to include the latest versions. The server can stay on, and if you stop halfway, running it again continues with what is left.
3. The database file itself shrinks only when you stop the server and run `iamceo files pictures compact`. It needs free space of about twice the database while it runs.

The pictures are in `~/.iamceo/artifact-media` and are included in backups. If you delete that folder, the moved artifacts cannot be opened. If a file goes missing or is damaged, the next backup brings it back from an earlier backup. If no backup has it, the backup leaves out only that picture, and `iamceo doctor` tells you which artifacts cannot be opened and what to do.

**Before going back to 0.3.4 or older**, run `iamceo files pictures put-back` on the new version first. An older version refuses to open data whose pictures were moved. Afterward, `iamceo files pictures sweep` lists picture files no artifact uses, and `--apply` moves them to the Trash. Backups made after moving can only be restored by 0.4.0 or later.

## Exporting and deleting a project

An archived project can be exported or deleted, one project at a time.

- **Export:** get that project's conversations, decisions, to-dos, work and files, with the original attachments, as one zip file. The access code, staff keys and internal delivery records are left out. It works only from the app connected on this Mac. The zip holds your conversations as they are, so keep it carefully.
- **Delete:** only an archived project can be deleted. You are asked to confirm once more, and a deleted project cannot be brought back; export it first if you might need it. The project's attachments are deleted with it; your project folder (your code) is not. The deleted project stays in the daily backups and pre-update database copies already made, and is gone from them within about 30 days as the old ones are deleted. It also stays in the database copies in the records `iamceo upgrade` keeps (the two most recent).
- HQ cannot be archived or deleted.

## Stopping IAMCEO completely on this Mac (uninstall)

Moving the app to the Trash alone can leave a running server and AI sessions behind. Stop IAMCEO completely first, then delete the app.

- **In the app:** **Stop completely on this Mac** at the bottom of **Settings → Connection** in the Mac app. It appears only when you installed the app and no login service is registered, or the registered one is the app's own (it is hidden when a server run from source or an older command-line install is registered). After it stops, a **Delete the data too** row lets you delete the data as well, after one more confirmation. While the app is connected to another Mac's server, it deals only with IAMCEO and the data on this Mac and keeps the connection to that server.
- **On the command line:** `iamceo uninstall` (`--dry-run` shows what it would do first; `--yes` skips the questions)

In this order:

0. First it checks that this command can stop the server. If another installation's login service (an older command-line install, a source checkout) is running on the same data folder, or a server started directly outside the login service is running, it **does nothing** and refuses (no session is put to sleep).
1. If you turned on the HTTPS address, it is turned off first (only the `tailscale serve` setting this server made is removed; that setting lives in Tailscale, so it would otherwise outlive the uninstall). If that fails, you are told to run `tailscale serve --https=443 off` in Terminal and the rest continues. Then, if the server is running, every session IAMCEO manages is put to sleep. Sessions you started and joined yourself are left alone.
2. The server registered as a login item is removed (the server stops). Only the service the app registered is removed; another installation's service is left alone. The service of a server run from source is removed only with `--include-checkout`, and its settings file is kept as a copy in `~/Library/Application Support/IAMCEO/service-backup/`.
3. Every terminal in the engine is ended and the engine is stopped. If the engine does not stop, it tells you to restart the Mac.
4. **Your data is kept by default.** To delete it, use `iamceo uninstall --purge`, which asks once more (in a terminal you type DELETE, or 지우기 if its messages are in Korean). It deletes the whole data folder (`~/.iamceo`), **including the backups inside it.** Backups made elsewhere with `iamceo backup --directory` are not deleted. Copy any backup you need somewhere else first. Only a folder holding both the database and a settings file with an access code is deleted, and a folder that is neither the usual place (`~/.iamceo`) nor the registered service's folder needs its path typed exactly, even with `--yes`.

Then delete the app: `brew uninstall --cask iamceo` if you used Homebrew, otherwise move IAMCEO from Applications to the Trash. `brew uninstall --zap --cask iamceo` removes the app, then runs the app's own `iamceo uninstall --purge --yes`: it stops every session and the engine and deletes the data folder, backups inside it included. This cannot be undone. When that step fails, or stops nothing because another installation's login service is still registered (such as a server run from source), the data folder is only moved to the Trash.
