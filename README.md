<img src="chatBridgeLogo.png" width="120" alt="AI ChatBridge logo"><h1 align="left">AI ChatBridge</h1>

**Sync all your AI chats with your Obsidian vault.** AI ChatBridge saves your chats from **Claude**, **ChatGPT**, **Gemini**, **Google AI Studio**, **Proton Lumo** and **Hermes Agent**, plus your **Claude Code** and **Codex** sessions, as readable Markdown notes. Projects become folders, and it downloads your files, images and artifacts.

- **In your language:** the plugin follows Obsidian's language - English plus 19 more, from German, French and Spanish to Japanese and Chinese ([Help translate](#help-translate)).
- **Memories: See what each AI remembers about you:** Claude, ChatGPT, Claude Code and Codex memories, saved as dated snapshots ([AI memory](#ai-memory)) - so you can tweak behaviour.
- **Part of the [Sundowna Second Brain Suite](#part-of-the-sundowna-second-brain-suite):** a low-friction, easy way into Karpathy-style LLM Wikis, second brains and project brains.
	- [OneNote Style](https://community.obsidian.md/plugins/onenote-style): The ribbon you already know - fully customisable.
	- [OneNote Style theme](https://community.obsidian.md/themes/onenote-style): the look you already know.

**New: sync Google logins through your own browser (Browser link)**

Google blocks its sign-in inside apps, so Gemini, AI Studio, and Claude or ChatGPT accounts made with "Continue with Google" can't log in through the plugin's login window. The **Browser link** uses your own browser instead, where you are already logged in, through a small companion extension.

> [!NOTE]
> **Unofficial and read-only.** Not affiliated with Anthropic, OpenAI, Google, Proton or Nous Research. Nothing is changed or deleted on their side. The plugin reads the same web pages your browser uses, which can change without notice.

**What's new**

- **0.65.12:** One huge Gemini chat or AI Studio prompt no longer stops the sync
- **0.65.11:** Long Gemini chats sync again through the Browser link; needs the new browser extension 0.2.9, so update it in your browser too
- **0.65.9:** A Codex chat kept in two files no longer swaps at every sync, and old Codex notes you never edited no longer get "(my edits …)" copies
- **0.65.8:** Codex chats on this computer are synced again, now that Codex packs its older session files
- **0.65.7:** Gemini sync no longer stops when the browser cannot open one of its pictures: the chats are saved, the picture keeps its link (browser extension 0.2.8)
- **0.65.6:** Old, unedited notes with a price like "N$" in them no longer get a "(my edits …)" copy either
- **0.65.5:** No more "(my edits …)" copies of old notes you never edited, when the plugin only draws them differently now
- **0.65.4:** No sync while the Protected Note plugin holds the notes encrypted; the log note and your chat notes stay as they are until you unlock
- **0.65.3:** Reports and other artifacts Claude writes into a chat are saved beside the note and linked
- **0.65.2:** Claude voice chats are saved in full; run **Redraw all notes from their saved raw files** once for the chats already saved
- **0.65.1:** The log no longer says "older notes redrawn" for notes that did not change
- **0.65.0:** Chats already in the vault are taken over, not saved again (a backup copied in, a new computer) · several computers on one vault: no file has two writers, the automatic sync waits until your sync tool is done, conflict copies are never taken for a chat's note · update every computer before syncing on two at once
- **0.64.0:** Earlier versions are kept only when they hold something of their own (old ones that don't go to the trash; hundreds of MB on a busy chat) · Obsidian's settings search finds the AI ChatBridge settings
- **0.63.2:** Files to save works the same for every provider: a file you allow again is saved at the next sync; a file only the session text holds is never left out; Claude Code and Codex cloud put deleted files back before a redraw ([#119](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/119))
- **0.63.1:** **Files to save** - leave out file groups, endings or big files · **Redraw all notes** from their raw files after an update ([#119](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/119)) · no false "(my edits)" copies after a chat is renamed or a pasted text was renamed
- **0.63:** ChatGPT long pasted text saved as a searchable note, with its first 5 lines in the chat note ([#143](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/143)) · a file not saved yet is marked in the note and counted after the sync ([#141](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/141))
- **0.62:** Claude Code projects (claude.ai/code): each project's conversation and its threads saved in `Code-Cloud/<project name>/` ([#138](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/138))
- **0.61:** Gemini names the chat Google leaves out of the chat list ("Couldn't load conversation (1096)") and what to do · save a Gemini chat by its link ([#135](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/135))
- **0.60:** pictures, diagrams, widgets, sent files and web sources shown in the notes of every provider, as on screen (switch for tool pictures: **General → Save pictures from tool steps**; [#119](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/119))
- **0.59:** your messages in a rounded box on the right, like the chat screens, also in notes saved before (switch: **General → Show your messages in a box**) · Claude's visual elements (pictures, diagrams, sources) shown inline ([#119](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/119))
- **0.58:** 19 interface languages · ChatGPT login checked when you open the settings ([#43](https://github.com/Sundowna/obsidian-ai-chatbridge/issues/43)) · chat text shows as written
- **0.57:** chats renamed at the source are renamed in your vault · renames from another computer found
- **0.56:** Firefox add-on that stays installed · paired browsers named · coding tools start off
- **0.55:** AI Studio code and pictures
- **0.54:** personal and work accounts through the Browser link · login check · several Google accounts in one browser
- **0.53:** ChatGPT pinned chats marked
- **0.52:** AI memory for Gemini
- **0.51:** Gemini pictures saved
- **0.50:** reasoning switch for Gemini, AI Studio and Lumo
- **0.49:** the [Browser link](#browser-link-google-logins): Gemini, AI Studio and Google-made Claude or ChatGPT accounts sync through your own browser
- **0.40:** **Use browser login…** for ChatGPT accounts made with Google ([FAQ](#faq))


**Default sorting structure:**

<img width="454" height="844" alt="2026-11-27 10_38_14-Greenshot" src="https://github.com/user-attachments/assets/b3e18a7b-8a14-4cc5-9c6b-e0f3ed1681d1" />


Older changes are in the [changelog](CHANGELOG.md).

### Quick Setup Guide to Browser Link:
1. **Download** the extension from the [latest release](https://github.com/Sundowna/obsidian-ai-chatbridge/releases/latest): `ai-chatbridge-browser-link-chrome-….zip` for Chrome, Edge or Brave, `ai-chatbridge-browser-link-firefox-….zip` for Firefox
2. **Install** it: Chrome, Edge or Brave: unzip it into a folder you keep, open `chrome://extensions`, switch on **Developer mode**, **Load unpacked**, choose the folder. Firefox: if the release has an `ai-chatbridge-browser-link-firefox-….xpi` (signed by Mozilla), open it in Firefox and select **Add**: it stays installed. Otherwise `about:debugging` → **This Firefox** → **Load Temporary Add-on…** → choose the zip (a temporary add-on is removed when Firefox closes)
3. **Choose it** in Obsidian: Settings → AI ChatBridge → Gemini, Claude or ChatGPT → your account → **Login method** = **Browser link**
4. **Pair**: **Pair browser…** → **Open in browser** → paste the code into the extension's page → **Enter**
5. **Keep the browser open while you sync.** If it is closed, those accounts are skipped and the others carry on

Details, and exactly what the extension can reach: [Browser link](#browser-link-google-logins).

> [!WARNING]
> **Unofficial extension, use at your own risk.** The AI ChatBridge Browser link extension is made by this project, not by Google, Mozilla, Anthropic or OpenAI. It is not in the Chrome Web Store or Firefox Add-ons and has not been reviewed there. It acts with the logins in your browser, only on claude.ai, chatgpt.com, gemini.google.com, aistudio.google.com and your own computer (127.0.0.1), and never stores your chats. Automated access may be limited by the providers' terms. Install it only if you are comfortable with that; the plugin works without it.

## Contents

- [Highlights](#highlights)
- [What gets synced](#what-gets-synced)
- [Quick start](#quick-start)
- [How it looks in your vault](#how-it-looks-in-your-vault)
- [When a chat continues](#when-a-chat-continues)
- [Choosing what to sync](#choosing-what-to-sync)
- [Multiple accounts](#multiple-accounts)
- [Browser link (Google logins)](#browser-link-google-logins)
- [See how the last sync went](#see-how-the-last-sync-went)
- [Desktop app sessions](#desktop-app-sessions)
- [Claude Code cloud sessions](#claude-code-cloud-sessions)
- [Codex cloud tasks](#codex-cloud-tasks)
- [Hermes Agent](#hermes-agent)
- [AI memory](#ai-memory)
- [Several computers](#several-computers)
- [Phone and tablet](#phone-and-tablet)
- [Commands](#commands)
- [Help translate](#help-translate)
- [Part of the Sundowna Second Brain Suite](#part-of-the-sundowna-second-brain-suite)
- [Privacy and network use](#privacy-and-network-use)
- [Requirements](#requirements)
- [Installation](#installation)
- [FAQ](#faq)
- [Development](#development)

## Highlights

- **Looks like the apps** - projects, recent chats, Claude Code groups and Codex projects become the same folders in your vault
- **Everything comes along** - files you uploaded, files the AI made, images and artifacts
- **What the AI remembers about you** - the memories and instructions that Claude, ChatGPT, Claude Code and Codex keep, as dated snapshots that are written only when something changed. Passwords, codes and card numbers are filtered out before anything is saved (see [AI memory](#ai-memory))
- **Only what's new** - each sync saves new or changed chats; moving or renaming notes in Obsidian is tracked
- **One note per chat** - when a chat continues, its note is updated to the whole chat and keeps its name, so links stay valid. The version before is kept as raw JSON, and a note you edited yourself is not lost (see [When a chat continues](#when-a-chat-continues))
- **Newest first** - a limited or stopped sync always has your latest chats
- **Pick what you want** - only selected projects, and a folder of your choice per project (e.g. your "Thesis" project straight into `10 Projects/Thesis`)
- **Several accounts per provider** - e.g. two Claude Pro accounts; they share one folder per provider and `account:` in each note tells them apart
- **Runs on its own** - automatic sync every 30 minutes or more, optional sync on startup, and it waits out "too many requests" (HTTP 429) pauses by itself
- **Stop anytime** - **Stop all** on the Overview, the ribbon, the status bar or any account's **Stop**; everything saved so far stays
- **See how it went** - every account shows its last sync: when, what was saved, and why it stopped if it did
- **In your language** - English, Chinese (Simplified and Traditional), Czech, Danish, Finnish, French, German, Hungarian, Japanese, Norwegian, Polish, Portuguese (Brazil and Portugal), Romanian, Russian, Slovak, Spanish, Swedish and Ukrainian; it follows Obsidian's own language setting
- **Readable answers** - ChatGPT's visual answers (cards, charts, source chips) and voice chats come through as text and pictures, not "see raw JSON"

## What gets synced

| From | What | Files |
| --- | --- | --- |
| **Claude** (claude.ai) | Chats per project, archived chats optional | Artifacts and uploads; pictures, widgets and sources Claude showed in the chat |
| **Claude Code cloud** (claude.ai/code) | Sessions that ran in Anthropic's cloud, one folder per GitHub repository or project | Pasted images and files Claude wrote |
| **ChatGPT** | Chats per project, pinned chats included (can be turned off), archived chats optional; custom GPT chats go to `Recent` | Generated files and uploads |
| **Codex cloud** (chatgpt.com/codex) | Tasks that ran in OpenAI's cloud, started on chatgpt.com/codex or from ChatGPT; off until you turn it on | Every prompt and answer, steps counted, file changes as a diff |
| **Gemini** | Chats | Pictures as links |
| **Google AI Studio** | Chats and prompts | - |
| **Proton Lumo** | Chats and projects, decrypted on your computer | Artifacts, pictures and uploads |
| **Claude Code** (desktop app and CLI) | Sessions on this computer, in the same groups as the Code sidebar | Stay on your computer |
| **Codex** (ChatGPT desktop app and CLI) | Threads on this computer, per project | Stay on your computer |
| **Hermes Agent** | Chats on this computer, per Hermes profile, with every tool step | Stay on your computer |

**AI memory** is separate from chats and off until you turn it on (see [AI memory](#ai-memory)):

| From | What |
| --- | --- |
| **Claude** (claude.ai) | Claude's memory files (profile, topics, areas, people, each project's own memory) and your instructions for Claude |
| **ChatGPT** | The memory summary, the saved memories and your custom instructions |
| **Claude Code** | The global `CLAUDE.md` and every project's memory folder on this computer |
| **Codex** | The global `AGENTS.md`, the memory folders and the memory database on this computer |

## Quick start

1. Install and enable the plugin (see [Installation](#installation))
2. Open **Settings → AI ChatBridge**
3. Pick a tab - **Claude**, **ChatGPT**, **Lumo** or **Gemini** - and select **Log in**. Sign in as you would in your browser; the window closes by itself once you're in
4. Keep the default folders under `AI Chats/`, or choose your own
5. Select **Sync now**, or **Sync all** on the **Overview** tab - it shows every account and your Hermes agents at a glance, and how each one's last sync went

> [!TIP]
> **Max chats per run** starts at 3, so the first sync is a quick test. Set it to `0` (General tab) to sync everything.

Want to see what the AIs remember about you? Open the **Memory** tab, turn on the sources you want and select **Sync now** (see [AI memory](#ai-memory)).

Want local sessions too? Turn on the **Desktop app** side of a Claude or ChatGPT account for Claude Code and Codex, or a profile on the **Hermes** tab for Hermes Agent.

## How it looks in your vault

```text
AI Chats/
├── Claude/
│   ├── Chat/                          ← claude.ai chats, all accounts
│   │   ├── Recent/
│   │   │   └── 2026-11-05 Trip to Lisbon.md
│   │   └── Thesis/                    ← a claude.ai project
│   │       ├── Artifacts/…            ← files Claude made
│   │       └── Attachments/…          ← files you uploaded
│   ├── Code-Cloud/<repo or project>/  ← Claude Code sessions from claude.ai/code (cloud)
│   └── Code-Local/
│       └── Tower/                     ← this computer's name
│           └── my-repo/               ← sidebar group or working folder
│               ├── Artifacts/…        ← files Claude Code wrote or sent you
│               └── Attachments/…      ← images and files you attached
├── ChatGPT/
│   ├── Chat/
│   ├── Codex-Cloud/Tasks|Work/        ← Codex tasks run in the cloud
│   └── Codex-Local/
│       └── Tower/
├── Gemini/
│   ├── Chat/
│   └── AI Studio/
├── Lumo/
│   └── Chat/
└── Hermes/
    └── coder/                         ← one folder per Hermes profile

80 Archive/raw/                        ← the raw .json files, same paths as above
└── AI Chats/Claude/Chat/Recent/2026-11-05 Trip to Lisbon.json
```

Each transcript starts with properties (handy for Dataview or Bases), then the chat:

```markdown
---
account: "Main"
uuid: c_1a2b3c4d5e6f7a8b
created: 2026-09-03T09:14:54.888Z
updated: 2026-09-03T09:16:06.168Z
raw: "[[80 Archive/raw/AI Chats/Gemini/Chat/2026-09-03 Sourdough starter tips.json]]"
unread: true
---
## You · 2026-09-03 11:14

My sourdough starter smells like nail polish. Is it ruined?

## Gemini (3.6 Flash)

**No, it's just hungry.** That smell means it has used up its food. Feed it…
```

Coming from an older version? **General → Move into the new layout** shows what would move where and moves it with Obsidian's own move, so links, the sync history and the raw files follow. Folders you picked yourself stay where they are.

On desktop, edit a chat or session folder setting, then press Enter or leave the field. Confirm the move to bring its saved notes along with the raw files that follow that folder. Folders emptied by the move are removed. Project folders you set separately keep their paths. Future syncs use the new folder after the move succeeds.

## When a chat continues

Each chat has one note. When you carry on with a chat after it was synced, the next sync updates that note to the whole current chat. The note keeps its name and place (also if you renamed or moved it), so links to it stay valid.

- **Earlier versions are kept** - the raw file the chat had before stays in the raw files folder as `<name> (version 2026-11-07 1951).json`, next to the current `<name>.json`. For ChatGPT's long chats the older parts are kept with it
- **Only when they hold something of their own** - a chat that only grew needs no earlier version: the newest raw file already holds every message. So an earlier version is kept only when it holds a message the newest raw file does not have, or has differently: a ChatGPT reply you regenerated, a prompt you edited, a message removed at the provider. Earlier versions you already have that hold nothing of their own go to Obsidian's trash at the next sync, and the note's `earlier_versions:` follows (the sync log names those notes)
- **The note tells you** - `updated:` is when the chat last changed, `earlier_versions:` how many earlier versions exist, and `earlier_raw:` links them:

```markdown
updated: 2026-11-09T11:03:44Z
raw: "[[80 Archive/raw/AI Chats/Claude/Chat/Recent/2026-11-06 RAM upgrade.json]]"
earlier_versions: 2
earlier_raw:
  - "[[80 Archive/raw/AI Chats/Claude/Chat/Recent/2026-11-06 RAM upgrade (version 2026-11-06 0112).json]]"
  - "[[80 Archive/raw/AI Chats/Claude/Chat/Recent/2026-11-06 RAM upgrade (version 2026-11-08 2349).json]]"
```

- **Properties you added stay** - tags, aliases and your own properties are carried over. Ticking `unread` is not an edit
- **A note whose text you changed** - by default your version is saved first as `<name> (my edits <date>).md` next to it, then the note is updated, and the sync log names it. **General → When an edited note gets an update** can instead leave such a note alone (**Don't update that note**) or replace it (**Overwrite**)
- **Your messages in a box** - your messages are shown in a rounded box on the right, like on the chat screens, with their heading on the right too; a long message is folded. **General → Show your messages in a box** turns it off (then your messages are plain text). Saved notes follow the switch too, once, in the background
- **Desktop sessions** - a session file only grows, so the saved `.jsonl` normally just grows with it. An earlier copy is kept as a version only if the app rewrote the file. With **Keep the raw session file** off, no earlier versions are kept
- **Hermes** - each session now also gets a raw `.json` (its rows from `state.db`), so earlier versions can be kept like everywhere else
- **Deleted a note or its raw file?** The next sync writes it again under the same name
- **Older notes after an update** - a chat that has not changed keeps the note an older version of the plugin drew. **General → Redraw all notes** (or the command **Redraw all notes from their saved raw files**) draws every saved note again from its raw file, the way this version draws it, at each provider's next sync (one starts at once). Nothing is downloaded again, and a note you edited follows **When an edited note gets an update**

### Coming from a version that made "(updated …)" notes

Up to 0.31 a chat that continued got a second note, `<name> (updated <date>)`, and ChatGPT chats could get `(transcript …)` copies. **General → Merge chat copies into one note** (or the command of that name) tidies them up:

1. It shows a **preview**: per chat, which notes merge into which, which raw files become earlier versions and how many links change. Nothing changes until you press **Merge**. **Save preview as a note** keeps the full list
2. Per chat, the first note keeps its name and gets the newest text. Raw files of earlier versions become `(version …)` files, saved files move into the note's own `Artifacts/` and `Attachments/` folders, and links to the merged notes are rewritten to the note that stays. That includes canvases: a file card shows the note that stays, and links in text cards are rewritten like links in a note
3. The merged notes go to Obsidian's trash (the one set under **Files and links → Deleted files**), not deleted for good
4. A **report note** next to the sync log lists what was merged and any link that could not be fixed

`(transcript …)` copies and `(recovered)` notes of chats that have no `(updated …)` note are offered separately in the preview and are off until you switch them on. Notes with the same chat ID that are not named like a copy are never touched. Back up or commit your vault first.

## Choosing what to sync

- **Project folders** - one subfolder per project, or everything in one folder
- **Only sync selected projects** - fetch your project list and tick the ones you want (chats without a project are in the list too)
- **Choose a folder per project** - under **Only sync selected projects**, give any ticked project its own folder. Empty means the default, shown greyed in the field. Folders that don't exist yet are created on the next sync. Changing a folder only affects chats synced from then on - move older ones in Obsidian and the plugin keeps track
- **Download files and images** - on or off per Claude, ChatGPT and Lumo account
- **Files to save** (General, for every provider) - leave out whole groups of files (pictures, documents, text and code, audio and video, archives, CAD and 3D models, other files), extra file endings such as `stl, mp4`, or files over a largest size in MB, for example to keep big files off a phone. Files are told apart by their ending, their type and, for a picture without an ending, by their content; claude.ai and ChatGPT say a file's size before it is downloaded, so a file over the limit is not fetched at all. Text the chat itself holds (pasted text, drawings) is always kept. A file left out is named in the note as not saved, and the log counts it. Allow it again and the next sync saves it, for every provider, also when the chat did not change
- **Long pasted text** (Claude, ChatGPT) - text you pasted into claude.ai shows as a "Pasted" card; ChatGPT turns a long paste into a "Pasted text" file, saved as a note so search finds it. Pastes of up to 5 lines always go into the note as a quote. For longer ones, choose **File, with a 5-line preview** (the default: saved in the chat's `Attachments` folder, and the note shows its first 5 lines with a link) or **All of it in the note**. Notes saved before follow the choice on the next sync
- **Include archived chats** - claude.ai and ChatGPT keep archived chats in lists of their own. Turn this on to include them for the account. It is off by default. Sessions archived in the desktop apps follow the [Desktop app sessions](#desktop-app-sessions) settings.
- **Separate archived chats** - off by default for each web account. This option appears when **Include archived chats** is on. On desktop, choose **Separate now** to file saved chats using the latest known status, including the status in their raw JSON, or **Next sync** to wait. If any saved status still needs checking, the account syncs. During a ChatGPT cooldown, local filing runs immediately and the existing retry handles the remaining checks. Turning separation off returns chats to their original folders and removes empty archive folders. Turning inclusion off pauses separation and remembers its setting. Normal syncs move newly archived or unarchived chats when the provider lists report the change. ChatGPT checks recent list pages on each sync and does a full reconciliation weekly. Use **Reconcile ChatGPT chats** to check the full lists sooner.

With project subfolders on, `Archived` mirrors even custom destinations inside the chat folder. An outside destination such as `Projects/Garden` is mirrored as `Archived/_External/Projects/Garden`. If accounts share a chat folder, additional accounts use their own subfolders under `Archived/_Accounts`. With project subfolders off, archived notes go straight into their account's archive folder. Reserve `Archived` in the chat folder for this feature.

The master raw folder mirrors the archived transcript path. Adjacent raw files move with the note, account JSON folders get a matching archive branch, and explicit per-project JSON folders keep their location. Indexed attachments referenced by other notes stay where they are. If **Automatically update internal links** is off, Obsidian can pause a move and ask whether to update incoming links. The plugin adjusts supported links inside the transcript for its new location. The sync log lists move totals and blocked destinations so you can resolve conflicts and sync again.
- **Raw files folder** - all raw `.json` files in one place (`80 Archive/raw` by default), mirroring the transcript folders; switch it off to keep them next to the transcripts
- **Automatic sync** - every 30 minutes or more. After an error it pauses until you sync by hand, so nothing runs in a loop

## Multiple accounts

On any provider tab select **Add account** and give it a name, e.g. `Work`. Each account gets its own login and saves into the same folders as your other accounts, so a project you use in both ends up in one folder. Each note has `account: "Work"` in its properties.

Two accounts can share one desktop app without anything being saved twice. A session goes:

- to the account whose **Extra session folders** hold it (handy with `CLAUDE_CONFIG_DIR` or `CODEX_HOME`)
- otherwise to the account that made it - matched by Claude organization ID or ChatGPT workspace ID, which each account fills in on its first web sync
- otherwise to the first account. Claude Code sessions run only from the CLI have no login recorded, so they end up here

A session that's already saved stays with the account that saved it.

## Browser link (Google logins)

Google blocks its sign-in inside apps, so the login window can't sign in to Gemini, AI Studio, or a Claude or ChatGPT account made with "Continue with Google". The **Browser link** syncs through your own browser instead, where you are already logged in. ChatBridge still does all the reading and saving; the small **AI ChatBridge Browser link** extension in your browser only fetches what the plugin asks for, with that browser's login.

> [!WARNING]
> **Use the Browser link extension at your own risk.** It is new, not in the Chrome Web Store or Firefox Add-ons, and not reviewed by Google or Mozilla. It acts with the logins in your browser (only on the sites listed below), and automated access may be limited by the providers' terms. The plugin works without it.

**Set it up (Chrome, Edge, Brave or Firefox, on a computer):**

1. Download the extension from the [latest release](https://github.com/Sundowna/obsidian-ai-chatbridge/releases/latest): `ai-chatbridge-browser-link-chrome-….zip` (Chrome, Edge, Brave) or `ai-chatbridge-browser-link-firefox-….zip` (Firefox). Or build it from this repository: `npm install`, then `npm run build:extension` (it lands in `extension/dist` and `extension/dist-firefox`). To sign the Firefox one with Mozilla yourself (free, not published in their store), create an API key at addons.mozilla.org → Developer Hub → Manage API Keys, set `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` to it, and run `npm run sign:firefox`: the signed `.xpi` lands in `extension/signed`
2. Chrome, Edge, Brave: unzip it into a folder you keep, open `chrome://extensions` (or `edge://extensions`, `brave://extensions`), switch on **Developer mode**, select **Load unpacked** and choose that folder. Firefox: open `about:debugging` → **This Firefox** → **Load Temporary Add-on…** and choose the zip (Firefox removes a temporary add-on when it closes; **Install Add-on From File** refuses it as "not verified", since it isn't signed by Mozilla). The extension's page opens by itself; if it shows **Allow site access**, select it
3. In Obsidian, open the account's settings (Gemini, Claude or ChatGPT) and set **Login method** to **Browser link**
4. Select **Pair browser…**, then **Open in browser**: the extension's page opens in your default browser (starting it if needed). Paste the code there and press **Enter**. The code works once, for 5 minutes. **Open in browser** is also on the account's login row, to bring the extension's page up any time

Keep the browser open while you sync. If it is closed, not paired, or not logged in to the site, that account is **skipped** with a message saying which; the other accounts carry on and the automatic sync keeps trying. New Google accounts start on the Browser link; existing accounts keep the login window until you switch.

**What the extension can do, and why:**

- **Sites:** only `claude.ai`, `chatgpt.com`, `gemini.google.com` and `aistudio.google.com` (plus AI Studio's own API, called from its page), and `127.0.0.1` to talk to Obsidian. No other site, no `<all_urls>`, no `debugger`, no `cookies` permission
- **What it does:** a request from a tab of one of those sites with your browser's login, Gemini's and AI Studio's two signed read calls in a background tab it opens itself, and reading a few small, non-secret values the sites' own pages can read (claude.ai's organization, ChatGPT's device and workspace IDs, your Google account number). It runs no code sent to it, never parses or stores your chats, and has no analytics
- **Tabs:** it uses an open tab of the site for requests, or opens one in the background and closes it again. It never navigates or runs anything in tabs you opened
- **The link:** a WebSocket on `127.0.0.1` only (a random port, remembered), running only while an account uses the Browser link. Pairing hands the extension a random token, kept in Obsidian's secret storage and the extension's own storage; anything without it, and any web page, is refused. Both sides refuse every site not on the list above, so the link can't be used as a general proxy
- **Never written anywhere:** no cookie, token or login value is saved in `data.json`, notes or logs

## See how the last sync went

You don't have to catch the notice to know what a sync did. Each account remembers its last run:

- **Overview** - every account card and the Hermes card have a **Last sync** line, e.g. "today 14:02: 3 new, 1 changed, 240 unchanged". Under the totals at the top, one line sums up the last **Sync all** and names any account that had a problem
- **Each tab** - the sync row of **Web**, **Desktop app**, **AI Studio** and **Hermes** shows that part's last run
- **The dot** - green: it went fine. Orange: you stopped it, it is waiting out a ChatGPT cooldown, no projects were selected, or Hermes profiles were not found. Red: it failed, with the reason
- Automatic syncs are marked "(automatic)". Only counts and the stop reason are kept (in the computer's own file in the plugin folder), never chat text

## Desktop app sessions

Some chats only live on your computer: Claude Code sessions from the Claude desktop app and CLI (`~/.claude/projects`) and Codex threads from the ChatGPT/Codex desktop app and CLI (`~/.codex/sessions`). AI ChatBridge saves those too, one note per session.

- Titles and folders match the apps' sidebars. Claude Code sessions go in one folder per sidebar group (otherwise per working folder), with forks and side sessions nested under the session they came from. Codex threads go in one folder per project, or `Recent`
- Their files come along: images and files you attached go to `Attachments/`, and documents Claude or Codex wrote or sent you (Markdown, HTML, PDF, Office files, images) go to `Artifacts/`, next to the note. Each file is copied in its latest version. Source code and the assistants' own scratch files are left out, and notes already in your vault are linked, not copied. Artifacts and Claude Docs published on claude.ai are listed as links. Turn this off with General → **Save session files**. In Claude Code sessions, drawings and widgets, and (also in Codex) the pictures tools returned, are saved in `Artifacts/` and shown where they came; General → **Save pictures from tool steps** (on by default) turns the pictures off, as they can take a lot of space
- Sessions still running wait until they have been quiet for a while (15 minutes by default)
- Archived sessions are synced too, in their usual folder: the Claude desktop app only hides them in its sidebar and keeps the session file, and Codex moves them to `~/.codex/archived_sessions`, which is read as well. A session archived after it was synced keeps its note
- Session files somewhere else? Add the folder under **Extra session folders** (on macOS and Linux a leading `~` is your home folder)
- Claude Cowork sessions are kept in the cloud, not on your computer, so they can't be read locally

## Claude Code cloud sessions

Sessions that ran in Anthropic's cloud - on claude.ai/code, or started from the Claude phone app - are saved with the claude.ai sync, into the **Code Cloud folder** (`Claude/Code-Cloud/<repo>/`), one subfolder per GitHub repository.

- The note says `app: "Claude Code (cloud)"`, names the `repo:` and links back to the session on claude.ai. The raw `.json` holds every event
- Pasted images go to `Attachments/` and files Claude wrote in full to `Artifacts/`
- A session that is still running is saved once it's done. A session that goes on later updates its one note; the version before stays as raw `.json`
- **Projects** (claude.ai/code/project/…): the project's own conversation and each of its threads are saved in `Code-Cloud/<project name>/`. The project's conversation is named after the project, and every note says `project:` and links to the project. Archived projects are saved too
- Sessions you steered from claude.ai but that ran on your computer (Remote Control) are left to **Code Local**, so nothing is saved twice
- Off until you turn it on (since 0.56.1). Turn it off per account with **Claude Code cloud sessions** in the Claude tab

## Codex cloud tasks

Tasks that Codex ran in OpenAI's cloud are saved with the ChatGPT sync, into the **Codex Cloud folder**: those started on chatgpt.com/codex in `ChatGPT/Codex-Cloud/Tasks/`, those started from ChatGPT (on the web, the phone, or a schedule) in `ChatGPT/Codex-Cloud/Work/`.

- **Off until you turn it on**: ChatGPT tab → **Codex cloud tasks**. It uses the ChatGPT login the chat sync already has
- The note says `app: "Codex (cloud)"`, names the `model:` and where the task was `started_from:`, and links back to it on chatgpt.com. It holds every prompt and Codex's answers, with the steps in between counted (like local Codex threads). Then comes the error if the last turn failed, and - with **Keep Codex's steps** on - the files Codex changed with a folded diff. A diff over 200,000 characters stays in the raw `.json` only
- A scheduled run is named after its schedule ("Agriland Market Watch"), not after its instructions
- The raw `.json` keeps the conversation: your messages and Codex's answers, with each run of steps in between counted ("7 commands, 2 tool calls"). Scheduled runs can take thousands of steps with megabytes of output; turn on **Keep Codex's steps** to keep them all anyway (command output and tool results over 50,000 characters are then cut, marked "[cut N characters]"), and to get the changed files as a diff in the note
- A task that is still running is saved once it is done. A follow-up updates its one note; the version before stays as raw `.json`
- How it works: Codex on chatgpt.com keeps a live connection to `codex-cloud-backend.chatgpt.com`. The plugin opens the same connection with your ChatGPT login and only reads: the task list, each task's turns and its steps. It refuses to send anything that would start or change a task

## Hermes Agent

[Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research keeps every chat in a SQLite database, one per profile: `state.db` in your Hermes home folder, and `profiles/<name>/state.db` for each named profile. Chats can come from any model - Claude, GPT, a local Qwen - and each note records which one.

1. Open the **Hermes** tab. Your profiles are found by themselves (`HERMES_HOME`, else the default Hermes folder) and listed **turned off**
2. Turn on the profiles you want. Missing one? **Add by path** and point it at the folder that holds `state.db`, or select **Refresh** after adding a profile in Hermes
3. Select **Sync** next to a profile, **Sync now** for all of them, or run **Sync Hermes Agent chats**. **Sync all** includes them too

Deleted a profile in Hermes? It moves to **No longer found** at the bottom of the list and the sync skips it. Its notes stay in the vault. Leave it on if it may come back, or select **Remove**.

Each chat lands in `AI Chats/Hermes/<profile>/` with `source: hermes`, `hermes_profile`, `model` and `session_id` in its properties, dates as `YYYY-MM-DD`. Tool calls appear as a collapsed callout you can open:

```markdown
## Hermes · 2026-11-10 21:49

> [!example]- 3 tool steps
> **1. read_file**
> ~~~json
> { "path": "notes/garden.md" }
> ~~~
> Result:
> ~~~
> # Garden plan …
> ~~~

Lettuce, spinach and chard do well in the shade.
```

Long arguments and results are shortened (600 and 1,200 characters), so notes stay readable.

**Left out:** helper (subagent) sessions unless **Include helper sessions** is on, sessions active in the last few minutes (they come with the next sync), and anything run in - or mentioning - a folder named `Private`.

**How it reads, safely:** Hermes may be writing while you sync, and its newest messages can still sit in `state.db-wal`. So the plugin never copies the files or opens them for writing. Each sync opens `state.db` read-only, takes a consistent snapshot with SQLite's backup function into a temporary file, reads that copy and deletes it. It uses Obsidian's built-in SQLite; if your Obsidian has none, it uses Python instead - Hermes' own, or one on your computer (set it under **Hermes → Advanced → Python**).

## AI memory

An AI does not start from zero in every chat. It keeps things *about you*: a profile, your projects, the people you mention, how you like your answers. You rarely see this, and it changes without telling you.

The **Memory** tab saves it into your vault as dated snapshots. You can read what each AI has stored, search it like any other note, and see what changed from one snapshot to the next.

- **Four sources:** Claude and ChatGPT on the web, Claude Code and Codex on this computer
- **One note per AI and account**, in the AI's own words and its own structure
- **Only when something changed:** a sync with no change writes nothing
- **Privacy filter:** passwords, codes, ID and card numbers are replaced before anything is saved
- **Read-only:** nothing is changed or deleted on the provider's side or in the AI's own files

### What is read

Every source is **off** until you turn it on.

| Source | What is read |
| --- | --- |
| **Claude** (claude.ai, per account) | Every **memory file** Claude keeps: `/profile.md`, topics, areas, people, and each project's own memory (shown as `/projects/<project name>/…`), plus your **instructions for Claude** |
| **ChatGPT** (chatgpt.com, per account) | The **memory summary** with ChatGPT's own section headings, the **saved memories** (date and text, newest first) and your **custom instructions** |
| **Claude Code** (this computer) | `~/.claude/CLAUDE.md` and every project's memory folder, `~/.claude/projects/*/memory/`. `CLAUDE_CONFIG_DIR` is used if set |
| **Codex** (this computer) | `~/.codex/AGENTS.md`, everything in `~/.codex/memories/` and `~/.codex/memories_v2/`, and the per-thread notes in Codex's memory database (`memories_*.sqlite`). `CODEX_HOME` is used if set |

Claude and ChatGPT are read with the login you already use for syncing chats, so there is nothing extra to sign in to. With several accounts, each account has its own switch and its own folder.

### Turn it on

1. Open **Settings → AI ChatBridge → Memory**
2. Set the **Memory folder** (default `AI Memory`)
3. Turn on the sources you want: under **On this computer** for Claude Code and Codex, under **On the web** for each Claude and ChatGPT account
4. Select **Sync now**, or run the command **Sync AI memory**

Optionally set **Automatic memory sync** (0 is off, minimum 30 minutes). **Sync all** does not include AI memory.

### What you get

One folder per AI and account. For Claude and ChatGPT the account is the account's name in the plugin; for Claude Code and Codex it is this computer's name.

```text
AI Memory/
  Claude/
    Personal/
      2026-11-16.md        <- a snapshot, never changed again
      2026-11-19.md        <- written because something changed
      _latest.md           <- always the current state
    Work/
      …
  ChatGPT/
    Main/
      …
  Claude Code/
    Tower/
      …
  Codex/
    Tower/
      …
```

A snapshot is written only when something changed since the last one. A second change on the same day is saved as `2026-11-19 (1432).md`. `_latest.md` is the one file that is overwritten, so a link to it always shows the current state.

Each note starts with its properties: `provider`, `account`, `source` (`local` or `web`), `synced`, `hash` (SHA-256 of the text below the properties) and `files`, plus `redacted` when the privacy filter replaced something. Then comes a list of what was read, then one heading per memory file with its text in a code block.

**Claude** keeps memory as files, so the note has one heading per file, under the file's own path:

````markdown
- `memory files`: 20 files, 11 of them in 3 projects
- `instructions for Claude`: 1 field with text

## /profile.md

```markdown
---
name: profile
description: Who the user is
---

Runs a small garden centre. Writes in English and German.
```

## /projects/Garden shop/preferences.md

```markdown
Kurze Antworten. Preise immer in CHF.
```
````

**ChatGPT** keeps a summary, a list of saved memories and your custom instructions, so the note has these three parts:

````markdown
- `memory summary`: 6 sections
- `saved memories`: 41 memories
- `custom instructions`: no text set

## /memory-summary

```markdown
## Overview

You run a small garden centre and are building its website.

## Tools And Workflows

You use a Windows PC and keep your notes in Obsidian.
```

## /saved-memories

```text
[2026-11-11] Prefers prices in CHF with a space after the currency.

[2026-09-08] Wants the file name as a comment on the first line of any code.
```
````

**Claude Code** and **Codex** notes look the same as Claude's: one heading per memory file, such as `/projects/D--Work-garden/memory/beds.md`.

The code block is there so nothing is reformatted: a memory file's own headings and `---` lines stay exactly as they are. **Nothing is translated or corrected.** You see what the AI keeps, in whatever language it keeps it. One thing is evened out: Windows line ends are saved as plain line ends, because Obsidian would change them anyway the first time you open the note.

### Privacy filter

On by default, with a switch in the Memory tab. Before a snapshot is written, these are replaced with `[REDACTED]`:

| Kind | How it is found |
| --- | --- |
| Passwords, PINs, secret keys and tokens | By their label, in English, German and Afrikaans: `Passwort: …`, `wagwoord is …`, `API key: …` |
| 2FA seeds | `otpauth://` links, and seeds after a label such as `2FA secret:` |
| Recovery and backup codes | The codes on the line that names them and in the list directly below |
| ID numbers | By label (`Reisepass Nr.: …`, `ID number: …`), and Swiss AHV numbers by their shape |
| Card numbers and IBANs | By shape plus checksum, so phone and order numbers are left alone |

Only the value is replaced; the label and the rest of the line stay (`Passwort: [REDACTED] (für den Router)`). The sync log names the kind and the memory file, never the value. The note says how many values were replaced.

> [!WARNING]
> The filter works from labels and checksums. It can miss something written in an unusual way, and it can replace a harmless word after `password:`. It does not replace names, email addresses or phone numbers. Do not rely on it alone.

Turn it off to save everything exactly as the AI keeps it; the next sync then writes a new snapshot if that changes the text.

### How it reads, and what it leaves out

- **Only reading.** The AI's own files are never changed, and nothing is changed or deleted on claude.ai or chatgpt.com
- **Claude:** the memory files are listed and read with the two read requests claude.ai's own memory page uses. The plugin can call only those two
- **ChatGPT and the summary:** everything on chatgpt.com is read with GET requests, except the memory summary, which ChatGPT only hands out the way its settings page asks for it (an empty POST). The plugin sends that request without any content, so it cannot ask for changes. If ChatGPT's stored summary is out of date, ChatGPT may write a fresh one first, exactly as when you open **Settings → Personalization → Memory summary** yourself. Saved memories are never edited or deleted
- **Codex's memory database** is read the same way as Hermes' database: from a read-only snapshot in a temporary file that is deleted afterwards
- **Left out:** folders named `Private` (and Claude Code projects with `Private` as a part of their name) are never read, and the memory folder cannot be inside one. Files larger than 2 MB or not text are named, not copied. Codex's use counters and ChatGPT's per-memory status are left out, because they change without the memory changing and would cause a new snapshot each time
- **If an answer looks different from what the plugin knows,** the read stops and nothing is saved for that account, so a snapshot is never half-written

## Several computers

You can keep one vault on several computers and sync it between them with any file syncing app, even one that copies everything including `.obsidian` (Proton Drive, Syncthing, Obsidian Sync). Whichever computer you are on syncs everything itself; none has to stay switched on for the others.

- **Settings are shared, history is not.** `data.json` holds only what you set, and changes only when you change a setting. What each computer synced goes to a file of its own, `computers/<computer name>.json` in the plugin folder, together with its own folders (extra Claude Code and Codex session folders, Hermes profiles). Two computers never write the same file
- **No chat is fetched twice.** Before each sync the plugin reads what the other computers saved. A chat Tower saved yesterday is known on the laptop, so it is not fetched again and no second note is written. Claude Code, Codex and Hermes sessions stay with the computer they are on, in its own folder (`Code-Local/<computer>/…`)
- **One at a time.** While a sync runs, a small file of its own (`busy/<computer name>.json`) says that this computer is syncing. If you start a sync on another computer meanwhile, it asks whether to wait or sync anyway; automatic syncs just wait. The last-sync lines say "on Tower" when another computer ran them, and **General → Computers** lists the others, with "syncing now" for one that is at it
- **No file has two writers.** Besides the history and the busy marker, each computer writes its own log note once a second computer shares the vault (`_ai-chatbridge-log (Tower).md` beside the log note you set), and only the computer that synced last does the timed upkeep of the Active Context note. So your sync tool has no two versions of one file to choose between
- **The vault is the truth.** A chat whose note is in the vault but not in this computer's history (the history file has not arrived yet, your sync tool leaves plugin folders out, or you copied a backup in) is found by its chat ID and taken over: it is not downloaded or saved a second time, and a chat that went on since is updated in its own note. The result says "N taken over"
- **Waits for a quiet vault.** While your sync tool is still bringing files in (three or more files changing within 20 seconds), the automatic sync waits, at most five minutes. A sync you start by hand runs at once
- **Conflict copies are left alone.** A copy your sync tool made of a chat note ("… (conflict from Laptop …)", "… (conflicted copy …)", "….sync-conflict-…", "(# Name clash … #)") is never taken for the chat's note; **Refresh index** says how many there are
- **A computer keeps its name.** The name is taken from the computer once and kept for this vault, so renaming the computer later does not orphan its history. Two computers with the same name are told apart, and the second becomes "Name 2"
- **Each computer signs in once** per account: logins live in that computer's Obsidian, not in the vault
- **New computer, or a backup copied in:** let the file syncing app finish copying the vault before the first sync there. Chats whose notes and raw files are in the vault are taken over as they are. A chat whose note has not arrived yet would be written again, and the syncing app would then keep two copies; a note without its raw file is saved again too

## Phone and tablet

The plugin loads in Obsidian on Android and iOS, but a phone does not sync by itself yet: the login windows and the local sessions only exist on a computer. Instead the phone **asks your computer to sync**, through two small files in the vault. Whatever carries your vault between the devices (Syncthing, Obsidian Sync, …) carries them too; there is no other connection and no extra service.

1. On the phone, select the sync icon in the ribbon menu, or run **Sync: here, or ask the computer** (you can add it to the mobile toolbar). The plugin writes `sync-request.json`.
2. Your computer sees the request once your vault sync has delivered it, runs **Sync all**, and writes `sync-status.json` with what it did: the result and the counts per account, never a login.
3. The phone tells you when the computer has started and when it is done, and the Overview shows "Last synced by Tower today 14:02 …".

How long step 2 takes depends only on your vault sync: seconds when both devices are online, much longer when the phone's sync app is asleep.

With several computers on the vault, one of them answers: the computer that synced last goes at once, each of the others two minutes later than the one before, and a computer that sees another one's answer to the same request leaves it alone.

**Setting it up** (General tab, **Sync from another device**):

- **Folder for sync requests** - must be the same on every device, and your vault sync must carry it in both directions. `.json` files need **Sync all other types** if you use Obsidian Sync. Don't use a folder starting with a dot
- **This device** - a computer **syncs** (writer) by default, a phone or tablet **asks** (requester). A second computer can be set to ask too. The role and the device's name are saved on the device itself, not in the synced settings
- **Ignore requests older than (hours)** - a request that took longer than this to arrive is not run (default 12)

The computer runs each request once, at most one requested sync every two minutes, and never interrupts a sync that is already running: the request waits for it. Obsidian has to be open on the computer.

**Test mobile connection** is a first step towards syncing on the phone itself: it checks whether the phone can reach claude.ai and ChatGPT with a session key or cookie pasted there, and shows the status, the content type and whether a Cloudflare check page came back. Nothing is saved and no key is shown.

## Active Context

When you switch between AIs (one account hits its limit, you continue in another or in Codex), the next AI needs to know where things stand. Turn on **General → Active Context** and choose a **Handoff folder** (default `_AI Handoff`). The plugin keeps a note `Active Context.md` there, made with five empty parts (Plan, Now, Waiting for you, Next up, Recently done) if you don't have one yet. Ask your AIs to read it first and keep "Now" and "Recently done" current. The plugin then:

- writes a **Live sessions** list into the note after every sync: the chats active in the last 48 hours, newest first, each with a link to its transcript and your last request. When one account hits its limit, the next AI finds the chat there. The list sits between two markers and is replaced each time, so don't edit it;
- once a day, moves "Recently done" lines older than 7 days to the monthly archive (`Handoff archive/_YYYY-MM.md`), word for word;
- asks under "Waiting for you" about a "Now" line that has stayed for 3 days: finish it, move it to Recently done, or drop it.

**Hand over a chat to another AI** puts a ready message on the clipboard: which chat, where its transcript is in the vault, when it was last synced, and your last request. Paste it into the other account or Codex. Right-click a synced chat note for **Hand over this chat**.

### System files start with "_"

The plugin's own files are named so you can leave them out of the graph and searches: the log `_ai-chatbridge-log.md`, reports `_ai-chatbridge-merge-report-….md` and the folder `_ai-chatbridge-diagnostics`. When you update from an older version, the old ones are renamed once, through Obsidian, so links keep working. A log you named yourself keeps its name.

## Commands

| Command | What it does |
| --- | --- |
| **Sync: here, or ask the computer** | The sync button as a command: a device that syncs runs **Sync all** (or stops the running sync), a device that asks writes a request for your computer. See [Phone and tablet](#phone-and-tablet) |
| **Sync all chats** | Every account you're logged in to, then the desktop apps and Hermes profiles that are on |
| **Sync Claude (claude.ai and Claude Code)** | All claude.ai accounts you're logged in to, then Claude Code on this computer for every account that has it on |
| **Sync ChatGPT (chats and Codex)** | All ChatGPT accounts you're logged in to, then Codex on this computer for every account that has it on |
| **Sync Gemini and AI Studio chats** | All Google accounts you're logged in to - Gemini chats, then AI Studio prompts |
| **Save a Gemini chat by its link** | Paste a Gemini chat's address to save it, for a chat the sync does not reach, such as one Google leaves out of the chat list. It is read again at every sync until the list has it |
| **Sync Lumo chats** | All Proton Lumo accounts you're logged in to |
| **Sync desktop app chats (Claude, Codex)** | Local Claude Code and Codex sessions |
| **Sync Hermes Agent chats** | The Hermes profiles that are on |
| **Sync AI memory** | A snapshot of what Codex, Claude Code, Claude and ChatGPT keep about you, for the sources that are on in the **Memory** tab. Writes nothing if nothing changed |
| **Reconcile all ChatGPT chats** | Check all ChatGPT chats again, not just recent changes |
| **Stop the running sync** | Stops after the current chat - so do **Stop all** on the Overview, the ribbon icon, the status bar text and **Stop** in the settings |
| **Cancel pending chat sync retry** | Stop a waiting retry after a 429 pause |
| **Redraw all notes from their saved raw files** | Draws every saved note again from its raw file at each provider's next sync, so chats saved by an older version show what this one shows. Starts a sync; nothing is downloaded again |
| **Refresh index: find synced notes moved outside the app** | Finds notes you moved in the file manager (or while the plugin was off) by their chat ID, so the next sync doesn't save them twice |
| **Merge chat copies into one note (preview first)** | For vaults from before one note per chat: merges each chat's `(updated …)` notes into its first note, keeps earlier versions as raw files and rewrites links. Shows a preview; nothing changes until you confirm |
| **Move synced chats into the new folder layout** | Moves folders from older versions into `Claude/…`, `ChatGPT/…` - links, the sync index and the raw files follow |
| **Diagnose: save claude.ai answers for the open chat** | Saves the raw answers of the open chat, for bug reports |
| **Update Active Context now (live sessions, archive, stale lines)** | Runs the Active Context upkeep now. See [Active Context](#active-context) |
| **Hand over a chat to another AI (copies a ready message)** | Pick a recent chat; a message for the next AI (where the transcript is, how fresh it is, your last request) goes to the clipboard |
| **Test mobile connection** | One request each to claude.ai and ChatGPT with the pasted logins; reports status, content type and whether a Cloudflare check page came back |

## Help translate

[![Translation status](https://hosted.weblate.org/widget/ai-chatbridge/plugin/svg-badge.svg)](https://hosted.weblate.org/engage/ai-chatbridge/)

Included: Chinese (Simplified and Traditional), Czech, Danish, Finnish, French, German, Hungarian, Japanese, Norwegian, Polish, Portuguese (Brazil and Portugal), Romanian, Russian, Slovak, Spanish, Swedish and Ukrainian. These were **machine-translated** and not yet checked by native speakers - if a word reads oddly in your language, please fix it on Weblate.

AI ChatBridge is translated on [Hosted Weblate](https://hosted.weblate.org/engage/ai-chatbridge/), which gives free hosting to open-source projects. Pick your language there and translate in the browser - no Git or coding needed. Finished translations come back to this repository as a pull request and ship with the next release.

The plugin follows Obsidian's own language (**Settings → General → Language**). A text that isn't translated yet shows in English. The texts live in [`src/i18n/locales`](src/i18n/locales); `en.json` is the source.

## Part of the Sundowna Second Brain Suite

This is one of three pieces of the **Sundowna Second Brain Suite (SSBS)**. Together they turn Obsidian into a second brain that feels like home: your knowledge in plain Markdown that you own, with tools that work like the ones you already use.

| Piece | Kind | What it does | Get it |
|---|---|---|---|
| **AI ChatBridge** (you are here) | Plugin | Brings your chats from Claude, ChatGPT, Gemini and others into the vault as Markdown | [Obsidian community](https://community.obsidian.md/plugins/ai-chatbridge) |
| [**OneNote Style**](https://github.com/Sundowna/obsidian-onenote-style) | Plugin | The ribbon you already know: Office-style tabs, groups and buttons for any command, plus note tags, subpages and editing without Markdown syntax. Its **AI** group runs AI ChatBridge's sync commands with one click | [Obsidian community](https://community.obsidian.md/plugins/onenote-style) |
| [**OneNote Style theme**](https://github.com/Sundowna/obsidian-onenote-theme) | Theme | OneNote's look: white pages, Calibri, OneNote's heading styles, light and dark | [Obsidian community](https://community.obsidian.md/themes/onenote-style) |

Each works on its own. Together they are low friction from the first minute.

## Privacy and network use

This plugin needs network access for the web providers. Please read this before using it.

- **Services contacted:** `claude.ai`, `chatgpt.com`, `gemini.google.com`, `aistudio.google.com` (with its API host `alkalimakersuite-pa.clients6.google.com`) and `lumo.proton.me`, plus their login pages, e.g. `auth.openai.com`, `accounts.google.com` and `account.proton.me` - only when you log in or sync. Nothing is sent anywhere else. No telemetry
- **What is sent:** the same requests your browser sends to list and read your own chats and files, with your login
- **Accounts:** you need your own account with each provider you sync
- **Browser link (optional):** syncs through your own browser via the ChatBridge extension and a link on `127.0.0.1` only; see [Browser link](#browser-link-google-logins) for exactly what it can reach
- **Login windows:** a normal sign-in page in a window of its own, locked down - pages opened there can't use your camera, microphone, location, notifications or connected devices
- **Where logins are stored:** in each login window's own storage on this computer, outside the vault, separately per account. Never in `data.json`, notes or logs. **Log out** and **Remove** in the settings clear them
- **Account identifiers:** the name you give an account, and its claude.ai organization ID or ChatGPT workspace ID, are stored in `data.json` - these are not secrets
- **Pasted login fallback (claude.ai, ChatGPT, Gemini and AI Studio):** if the login window doesn't work, you can paste a login cookie from your browser under the account's advanced settings (see the [FAQ](#faq)). It's kept in Obsidian's secret storage on this computer - never in the vault, `data.json`, notes or logs - and the login window wins if both are set. Google's cookies only go into a separate hidden window kept in memory, which is emptied after each sync. Lumo has no fallback: unlocking its encrypted chats needs keys only its login window holds
- **Gemini and AI Studio:** Google has no API for either, so the plugin opens them in a hidden window with your Google login and reads the same data their own pages load. Requests are signed inside that page the way the page signs its own - no Google token is saved or logged. Google blocks logins from windows inside apps, so the Google login window says it's Firefox
- **Proton Lumo:** Lumo stores chats end-to-end encrypted. To sync them, the plugin opens Lumo in a hidden window with your login and unlocks your keys for that one sync - the keys stay in memory and are never saved or logged. The chats, and the files in them (your uploads and what Lumo made), are then saved **readable** in your vault, so anything that can read your vault can read them
- **ChatGPT's visual answers:** turned into plain HTML and pictures in your notes - nothing from a chat is ever run, and drawings can't load anything from other websites
- **What is written:** transcripts, raw JSON, downloaded files and a sync log - only in the vault folders you choose. The sync index (in each computer's own file in the plugin folder, see [Several computers](#several-computers)) holds chat IDs and paths, no chat content and no secrets
- **Files outside the vault (desktop apps and Hermes only):** the plugin *reads* local files only for what you turn on - for Claude Code and Codex: `~/.claude/projects`, the Claude desktop app's session list and Local Storage (for titles and sidebar groups), `~/.codex/.codex-global-state.json`, `~/.codex/sessions`, `~/.codex/archived_sessions`, `~/.codex/session_index.jsonl` and any extra folders you add; for Hermes: the `state.db` of each profile that is on. It never changes them and sends nothing over the network. Hermes snapshots are written to your system's temporary folder and deleted right after reading; if Obsidian has no built-in SQLite, a Python on your computer is started to make them. Hermes tool results can contain file contents, so they are shortened in the notes and steps mentioning a `Private` folder are left out
- **AI memory, Claude (only for the accounts you turn on):** asks claude.ai for the list of memory files, each file's text, the names of the projects that have memory, and your instructions for Claude, with the same login as the chat sync. Listing and reading memory files are requests that only read (claude.ai asks for them with POST, like its chat view). Nothing is changed there
- **AI memory, ChatGPT (only for the accounts you turn on):** asks chatgpt.com for the memory summary, the saved memories and the custom instructions, with the same login as the chat sync. It changes nothing there (see [AI memory](#ai-memory) for the one request that is not a GET). Saved memories can hold names and email addresses; the privacy filter does not replace those
- **AI memory, on this computer (only for the sources you turn on):** reads `~/.codex/AGENTS.md`, `~/.codex/memories`, `~/.codex/memories_v2` and `~/.codex/memories_*.sqlite` for Codex, and `~/.claude/CLAUDE.md` and `~/.claude/projects/*/memory` for Claude Code. It never changes them and sends nothing over the network. The text is saved readable in your vault, so anything that can read your vault can read it. The privacy filter replaces passwords, recovery codes, 2FA seeds, ID numbers and card numbers it recognises with `[REDACTED]`, but it can miss some
- **Terms of service:** automated access may be limited by the providers' terms. Keep a reasonable delay between requests and use your own judgment

## Requirements

- Obsidian **1.11.4** or newer
- **Syncing needs a computer** (Windows, macOS, Linux) - the login windows need Electron, and local sessions are read from your computer's disk. On Android and iOS the plugin can ask your computer to sync: see [Phone and tablet](#phone-and-tablet)

### Windows, macOS and Linux

The plugin works the same on all three. Where it looks for local sessions:

| | Windows | macOS | Linux |
|---|---|---|---|
| Claude Code sessions | `~/.claude/projects` | `~/.claude/projects` | `~/.claude/projects` |
| Codex threads | `~/.codex/sessions` | `~/.codex/sessions` | `~/.codex/sessions` |
| Claude desktop titles and groups | `%LOCALAPPDATA%/Claude`, `%APPDATA%/Claude` | `~/Library/Application Support/Claude` | `$XDG_CONFIG_HOME/Claude`, else `~/.config/Claude` |
| Hermes profiles | `HERMES_HOME`, `%LOCALAPPDATA%/hermes`, `~/.hermes` | `HERMES_HOME`, `~/.hermes` | `HERMES_HOME`, `~/.hermes` |

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are followed on every system. Folder names of local sessions use your computer's own name, without the network ending (`My-MacBook`, not `My-MacBook.local`). The macOS and Linux parts are covered by automatic tests on all three systems; if something is off on yours, please [open an issue](https://github.com/Sundowna/obsidian-ai-chatbridge/issues).

## Installation

**From Community plugins:** **Settings → Community plugins → Browse**, search for **AI ChatBridge**, then **Install** and **Enable**. Or open [AI ChatBridge on the Obsidian community site](https://community.obsidian.md/plugins/ai-chatbridge).

**Manually:**

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/Sundowna/obsidian-ai-chatbridge/releases/latest)
2. Copy them into `<your vault>/.obsidian/plugins/ai-chatbridge/`
3. Reload Obsidian and enable **AI ChatBridge** in **Settings → Community plugins**

## FAQ

**My first sync is taking forever?**

That's the 429s: with 1,000+ chats the providers start saying "too many requests". The plugin pauses, shows a countdown in the status bar and carries on by itself. Still a lot faster than waiting for a data export.

**The login window doesn't work for me?**

Use the [Browser link](#browser-link-google-logins): it syncs through your own browser, where you are already logged in. Or use the pasted login fallback. Sign in to the site in your browser and open DevTools (**F12**), then:

- **claude.ai:** **Application → Cookies**, copy the value of `sessionKey`
- **ChatGPT:** use **Use browser login…** under the ChatGPT login (made for accounts created with "Continue with Google", which Google blocks inside apps). It walks you through copying `__Secure-next-auth.session-token` - both the `.0` and `.1` rows when ChatGPT splits it - and checks it with ChatGPT before saving
- **Gemini and AI Studio:** **Network**, select a `gemini.google.com` request and copy its whole `Cookie` header

Paste it under the account's advanced settings in the plugin. Pasted cookies run out sooner than a login - Google's especially - so paste a fresh one when the sync says it expired.

**Can I edit the synced notes?**

Better not - treat them as the originals. Delete one and the next sync puts it back, under the same name. Write your own notes elsewhere and link to the transcript.

**Hermes says "No way to read SQLite here"?**

Your Obsidian has no built-in SQLite and no Python was found. Install Python 3 or point **Hermes → Advanced → Python** at one (Hermes ships its own in its `tools` folder).

**A sync stopped with 403, 401 or another error?**

Open the plugin settings, tab **Error logs**, and pick the account. It keeps the last 20 failed answers in full, so you can see whether the site refused the login, asked for a Cloudflare check or changed something. **Copy** gives a block ready for a [GitHub issue](https://github.com/Sundowna/obsidian-ai-chatbridge/issues). Cookies and login keys are removed automatically; remove email addresses, names and chat text yourself before you paste.

**A sync stopped with "could not be verified"?**

The provider changed how its site answers, so the plugin stopped rather than save something wrong. Please [open an issue](https://github.com/Sundowna/obsidian-ai-chatbridge/issues) with the line from the sync log.

## Development

Requires Node.js 20 or newer.

```bash
npm install
npm run dev     # watch build to main.js
npm run build   # type check + production build
npm run lint    # eslint with eslint-plugin-obsidianmd
```

For live testing, clone the repo into `<vault>/.obsidian/plugins/ai-chatbridge/` (or copy the build output there) and reload Obsidian.

Tests run offline with made-up samples: `npm run test:gemini`, `test:lumo`, `test:desktop`, `test:cloud`, `test:hermes`, `test:inventory`, `test:sync` and `test:error-log`. `test:hermes` builds a small SQLite database in a temporary folder (set `HERMES_PYTHON` to also test the Python reader with a specific interpreter). `npm run test:offline` also reads chat exports from `samples/`, which is git-ignored because it holds real chats - add your own exports to run it.

### Releasing

1. Update `minAppVersion` in `manifest.json` if needed
2. Add a `## x.y.z - YYYY-MM-DD` section to [CHANGELOG.md](CHANGELOG.md) - it becomes the release notes
3. Run `npm version patch` (or `minor` / `major`). This bumps `package.json`, `manifest.json` and `versions.json`, commits, and creates a tag without a `v` prefix
4. Push the commit and tag: `git push --follow-tags`
5. The **Release Obsidian plugin** workflow builds the plugin and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`, and this version's changelog as notes. Review it and publish

Without a tag it works too: once a commit with a new version in `manifest.json` is on `main` (a merged pull request), the workflow creates the same draft release for that commit; publishing it creates the tag. A push to `main` whose version already has a tag or a release does nothing.

Or make the release on github.com with a new tag `x.y.z` on `main` and publish it: publishing creates the tag, and the workflow then attaches `main.js`, `manifest.json` and `styles.css` to that release and adds the changelog as notes if it has none

## Support

Found a bug or have an idea? [Open an issue](https://github.com/Sundowna/obsidian-ai-chatbridge/issues). What changed in each version is in the [changelog](CHANGELOG.md).

## License

[0BSD](LICENSE)
