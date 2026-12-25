# M365 Copilot for VS Code

[![VS Marketplace version](https://flat.badgen.net/vs-marketplace/v/m365-copilot-vscode.m365-copilot-vscode?label=VS%20Marketplace&color=0f6cbd)](https://marketplace.visualstudio.com/items?itemName=m365-copilot-vscode.m365-copilot-vscode)
[![Installs](https://flat.badgen.net/vs-marketplace/i/m365-copilot-vscode.m365-copilot-vscode?label=installs&color=0f6cbd)](https://marketplace.visualstudio.com/items?itemName=m365-copilot-vscode.m365-copilot-vscode)
[![Downloads](https://flat.badgen.net/vs-marketplace/d/m365-copilot-vscode.m365-copilot-vscode?label=downloads&color=0f6cbd)](https://marketplace.visualstudio.com/items?itemName=m365-copilot-vscode.m365-copilot-vscode)
[![Rating](https://flat.badgen.net/vs-marketplace/rating/m365-copilot-vscode.m365-copilot-vscode?label=rating&color=0f6cbd)](https://marketplace.visualstudio.com/items?itemName=m365-copilot-vscode.m365-copilot-vscode&ssr=false#review-details)

[![Latest release](https://img.shields.io/github/v/release/cristiancastineiras/M365CopilotVSCode?label=release&logo=github&color=24292f)](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/cristiancastineiras/M365CopilotVSCode/release.yml?label=build&logo=githubactions&logoColor=white)](https://github.com/cristiancastineiras/M365CopilotVSCode/actions/workflows/release.yml)
[![GitHub downloads](https://img.shields.io/github/downloads/cristiancastineiras/M365CopilotVSCode/total?label=GitHub%20downloads&logo=github&color=24292f)](https://github.com/cristiancastineiras/M365CopilotVSCode/releases)
[![Stars](https://img.shields.io/github/stars/cristiancastineiras/M365CopilotVSCode?label=stars&logo=github&color=e3b341&style=flat)](https://github.com/cristiancastineiras/M365CopilotVSCode/stargazers)
[![Issues](https://img.shields.io/github/issues/cristiancastineiras/M365CopilotVSCode?label=issues&logo=github)](https://github.com/cristiancastineiras/M365CopilotVSCode/issues)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

**English** · [Español](README.es.md)

Use your **Microsoft 365 Copilot** subscription inside VS Code: as a model in the
chat (next to GitHub Copilot, Claude, etc.), as the **M365 Copilot** agent with
its skills, from the editor's context menu and lightbulb, from Source Control, and as inline
ghost-text completions. The whole extension — UI, messages and the instructions
sent to the model — is available in **English and Spanish**.

There is no dashboard and no API key: you capture your session token in the
browser and VS Code uses it.

**Works with** any Microsoft 365 account that has Copilot: a work or school
account with Copilot Chat (it comes with Microsoft 365), an account with a
Microsoft 365 Copilot licence (which adds more models) or a Microsoft 365
Personal or Family subscription.

| Piece                               | Where                                                                                                                                                                                                                                                                                                                                                                                        | What it does                                                                                                                                                  |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browser extension** (recommended) | [Chrome Web Store](https://chromewebstore.google.com/detail/cdeegiifkgahagfcjhedkdcfbpipffdd) · [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/microsoft-365-copilot-vs-code/) · [`extensiones/browser`](https://github.com/cristiancastineiras/M365CopilotVSCode/tree/main/extensiones/browser) · [releases](https://github.com/cristiancastineiras/M365CopilotVSCode/releases) | Captures the token on the M365 Copilot website, renews it before it expires and sends it to VS Code automatically.                                            |
| **Userscript** (alternative)        | [`m365copilot-token.user.js`](m365copilot-token.user.js)                                                                                                                                                                                                                                                                                                                                     | The same capture as the browser extension: automatic local delivery requires a userscript manager with verified redirect denial; other managers retain capture and manual copy. A small panel shows the connection. |
| **VS Code extension**               | this folder                                                                                                                                                                                                                                                                                                                                                                                  | Registers the models, the M365 Copilot agent and its skills, the editor/SCM actions and the agent tools, and talks to Microsoft 365 Copilot with your token.  |

## Quick start

1. **Get the token into VS Code**
   - _With the browser extension:_ install it, open
     <https://m365.cloud.microsoft/chat/> once and send any message. The popup
     turns green and the token reaches VS Code by itself — and keeps being
     renewed while some M365 tab is open.
   - _With the userscript:_ install [Tampermonkey](https://www.tampermonkey.net/),
     open [the userscript](https://raw.githubusercontent.com/cristiancastineiras/M365CopilotVSCode/main/extensiones/vscode/m365copilot-token.user.js) to install it (it then updates itself), open
     M365 Copilot and send a message. The first time, Tampermonkey asks to let
     it connect to `localhost` — allow it: that is VS Code. The panel lights up
     when VS Code has the token. Without that permission, **Copy token** in the
     panel and **M365 Copilot: Paste profile or token** still work (the token in
     the clipboard is detected, so Enter is enough). Automatic raw delivery is
     enabled only on Tampermonkey reporting build 6180 or later, which documents
     redirect denial. Use **Configure local receiver ports** in the userscript
     menu to set the loopback candidates (the default includes the usual fallback
     ports); discovery is read-only before sending, and an uncertain write is
     not automatically replayed. Unavailable or malformed receipt storage holds delivery. The receipt is a best-effort local fence, not an exactly-once guarantee across independent tabs or processes. Other managers retain capture and manual copy.
   - _Without installing anything (e.g. a managed browser):_ open
     <https://m365.cloud.microsoft/chat/>, open DevTools (F12) → **Network**,
     type `chathub` in the filter, send a message, right-click the request that
     appears → **Copy** → **Copy URL**, and run **M365 Copilot: Paste profile or token** (the URL in
     the clipboard is detected). The Copilot token travels as `access_token` in
     that URL, not in an `Authorization: Bearer` header: a bearer copied from any
     other request is for another service and fails with 401 (the paste command
     warns about it). It lasts about an hour; repeat when it expires. Web search
     needs one of the two captures above.
   - _Personal Microsoft 365 subscriptions (Personal, Family):_ their token is
     encrypted, so it is captured only from the chat itself: send a message at
     <https://m365.cloud.microsoft/chat/> or <https://copilot.com>, and the browser
     extension or the userscript send it to VS Code by themselves, as with any
     other account. Both show which kind of account they detected, and say so if
     VS Code rejects the token (update the extension: before 4.0.0 it does not
     understand this one). By hand, paste the URL above or **Copy profile**: the
     token alone does not say whose it is. Nothing can tell beforehand when it
     expires: the first message it refuses marks it as expired in VS Code, which
     tells you to send a message in the web chat. The new token arrives by itself.
2. **Chat**: pick the **M365 Copilot** agent in the chat, or one of the
   **M365 Copilot** models (`Auto`, `Quick response`, `Think deeper`,
   `GPT 5.6 Think deeper`, `GPT 5.5`, `Claude Sonnet`…) in the model picker,
   with any agent.
3. **Work from the editor**: select code and press **Ctrl+Shift+Alt+I** to edit
   it with an instruction, right-click → **M365 Copilot**, or use the lightbulb
   on an error.

The **M365** item in the status bar tells you at a glance whether the token is
valid and opens a menu with everything else, and VS Code's **Accounts** menu
shows who is signed in. The **Get started** walkthrough
(_Help → Welcome_, or the menu) walks through the same steps step by step — see
also the [illustrated guide](Guide.md).

## Editor integration

### Edit code in place

Select some code (or just place the cursor inside a function) and press
**Ctrl+Shift+Alt+I** (`Cmd+Shift+Alt+I` on macOS) — or right-click →
**M365 Copilot → Edit code…** — and type what should change: _"add error
handling"_, _"convert to async/await"_, _"make it generic"_… Recent instructions
are offered again, followed by a few common ones (simplify, add types, clearer
names, comments, performance…). M365 Copilot rewrites exactly that block, in place, and the
result appears under the Keep/Undo review below; the chat is not involved. The
lightbulb's **Fix with M365 Copilot: «error»** uses the same flow with the
diagnostic as the instruction. If you type in the block while it is being
edited, nothing is overwritten.

**Fix all problems in this file** (lightbulb on any error when the file has two
or more, or right-click → **M365 Copilot**) fixes every error and warning of
the file: one edit per block of code with problems (the function or class each
one is in), done from the bottom of the file up so that the line numbers of the
blocks still to do never move. Each block lands under Keep/Undo.

### Code review as comments

Right-click → **M365 Copilot → Review code** reviews the selection, or the whole
file (the function at the cursor when the file is very large). In the
**Source Control** title bar, ☑ **Review changes with M365 Copilot** reviews
every uncommitted change — modified files against `HEAD` and new untracked
ones — and only comments on the lines you changed (the diff, with what you
removed, goes along with the file).

The findings appear as **comments on the lines** — an error, a warning or a
suggestion, with what is wrong and how to fix it — and are also listed in VS
Code's **Comments** panel. Each one has **✨ Apply fix** (an inline edit of
those lines with the finding as the instruction, under Keep/Undo; the comment
goes once the change is staged), **✕ Dismiss** and **Clear all review
comments**. Up to 10 files per review, two at a time; the model is the one in
`m365copilot.editor.model`.

### M365 Copilot agent and skills

Pick **M365 Copilot** in the chat's agent picker (next to Agent, Ask, Plan…). It
answers with Microsoft 365 Copilot — `M365 Copilot (Auto)` when you switch to it;
pick another M365 model in the model picker if you prefer — and works on your
workspace with the chat's tools, under the usual review.

It replaces the `@m365` chat participant of earlier versions. VS Code is
retiring chat participants: the Copilot harness, which replaces the Local one in
February 2027, has none. A custom agent and skills work in both.

The skills are slash commands. Use them with the agent, or with any other agent
and model:

| Skill            | What it does                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/m365-explain`  | Explains the attached code — what it does, how it works, what is not obvious about it — without changing it.                                  |
| `/m365-fix`      | Fixes the problems in that code, including what VS Code reports there, and applies the fix under review.                                      |
| `/m365-doc`      | Adds documentation comments in the language's conventions.                                                                                    |
| `/m365-tests`    | Writes unit tests with the framework the project already uses.                                                                                |
| `/m365-terminal` | Reads the **last command of the active terminal** — its output and exit code — with `m365_last_terminal_command`, and explains how to fix it. |

Attach the code with `#selection` or `#file`, or let the editor actions below
attach it for you. A skill only runs when you invoke it: the model never loads
one on its own. How many tool calls a request may make is VS Code's own agent
limit (`chat.agent.maxRequests`).

### Context menu, lightbulb and editor title

- **Right-click → M365 Copilot**: _Edit code…_, _Explain code_, _Ask about this
  code…_, _Review code_, _Fix code_, _Document code_, _Generate tests_, _Fix all
  problems in this file_. _Explain_, _Ask_, _Fix_, _Document_ and _Tests_ open
  the chat in the **M365 Copilot** agent with the right skill, the exact code
  you were on attached (for _Fix_, with the problems VS Code reports there), and
  the model in `m365copilot.editor.model`.
- **Lightbulb (Ctrl+.)**: **Fix with M365 Copilot: «error»** on errors and
  warnings (fixed in place), **Fix all N problems in this file** when there are
  several, and _Edit… / Explain / Document with M365 Copilot_ on a selection.
  Can be turned off with `m365copilot.editor.codeActions`.
- **Editor title bar**: when the open file has agent changes waiting for review,
  ↑ / ↓ (previous / next change), ✓ **Keep**, ↶ **Undo** and ⇄ **Diff** buttons
  appear next to the tabs.
- **Terminal**: right-click → **Explain last terminal command** runs
  `/m365-terminal`, which reads the last command, its output and its exit code
  with `m365_last_terminal_command`. Needs VS Code's shell integration; the
  output is only kept in memory, and only sent when the model reads it in a
  request of yours (`m365copilot.terminal.captureOutput`).

### Accounts menu

M365 Copilot is also an account in VS Code's **Accounts** menu (the person icon
at the bottom of the activity bar): with a valid token it shows the account
(`you@company.com`) under _M365 Copilot_, and **Sign Out** deletes the token.
Without a token — or once it expires — the menu shows a badge and **Sign in
with M365 Copilot**, which opens M365 Copilot in the browser and waits for the
browser extension or the userscript to send the token (or lets you paste it).
If another extension ever asks for this account, VS Code asks you first.

### The renewal that really renews: sign out and sign in again

**`Sign out and sign in again`** (quick menu and command palette) is the only
renewal that asks for your credentials again. The others renew the _token_, and
the token was never the problem:

- the Copilot token is handed out by the **browser’s Microsoft session**
  (cookies of `login.microsoftonline.com` / `login.live.com` plus MSAL’s token
  cache in `m365.cloud.microsoft`);
- while that session is there, asking for another token gets one **in
  silence**, without ever showing a sign-in page. That is why “renew” never
  asked for anything, anywhere.

So the real renewal is a sign-out. The command:

1. deletes the token stored in VS Code;
2. leaves the request on the local server and opens the browser at M365 Copilot
   with an id in the URL;
3. the **browser extension** recognises it, checks that the id is the one VS
   Code has pending — any site can link a URL, the id is what makes it
   trustworthy — and then walks Microsoft’s own sign-out endpoints (Entra ID,
   personal account and Office), closes the open Microsoft tabs, deletes
   **every cookie** of Microsoft’s domains in every cookie container
   (partitioned ones included) and clears **localStorage, IndexedDB, Cache
   Storage, service workers and FileSystem** of every Microsoft site — which is
   where MSAL’s cache lives;
4. leaves you on the sign-in page and tells VS Code what it deleted: the editor
   summarises it (“N cookies and the data of M sites”), details it in the log,
   and waits for the new token, which arrives by itself once you are in.

The browser’s global HTTP cache is **not** touched on purpose: it cannot be
limited to a few domains, so clearing it would empty every site’s cache without
being needed to be asked for the session again.

**Without the browser extension** (only the Tampermonkey userscript, which
cannot touch cookies) nobody confirms the deletion: after three minutes VS Code
says so and offers to open Microsoft’s sign-out pages by hand, which end the
half of the session that lives server-side — and that alone is enough to be
asked for credentials again.

### Status bar and quick menu

The **M365** status item shows the token state (🔑 none yet, ⚠ expired, 🕑 a
countdown in its last 10 minutes), whether inline completions are on, a ⌚ while
M365 Copilot is [limiting the account](#limits-and-refusals-from-m365-copilot),
and a spinner while a suggestion is on its way. Its tooltip shows the account,
the minutes left, until when the limit lasts and the agent changes pending
review. Clicking it opens the
**M365 Copilot menu**: paste token, token status, open M365 Copilot, open the
chat, toggle inline completions, review pending changes, generate a commit
message, auto-commit, language, settings, walkthrough, deep debug mode, log,
export log and delete credentials.

When the token is about to expire **without having been renewed** (5 minutes
left) or expires during the session, a notification offers **Paste token** /
**Open M365 Copilot**, once per token (`m365copilot.notifications.tokenExpiry`).
The model picker also flags expired tokens. When the browser extension renews
the token, a short status-bar message confirms it.

### Editor settings

| Setting                                 | Default | Purpose                                                                                                                                                                                          |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `m365copilot.editor.codeActions`        | `true`  | M365 Copilot actions in the lightbulb.                                                                                                                                                           |
| `m365copilot.editor.model`              | `auto`  | Model of the editor's actions: _Edit code…_, the lightbulb fixes, the code review, the commit message, and the model selected when _Explain_, _Fix_, _Document_, _Tests_ or _Ask_ open the chat. |
| `m365copilot.terminal.captureOutput`    | `true`  | Keep the last commands' output in memory for `m365_last_terminal_command` (`/m365-terminal`).                                                                                                    |
| `m365copilot.notifications.tokenExpiry` | `true`  | Warn when the token is about to expire or expires.                                                                                                                                               |

### Source Control: commit message with M365

The ✨ button in the **Source Control** title bar (_Generate commit message with
M365 Copilot_) writes a [Conventional Commits](https://www.conventionalcommits.org/)
message from the staged diff — or the working tree's, new files included, if
nothing is staged — straight into the commit box, in the extension's language
(or the repository's, when all its recent commits use another one). It never
commits: you review and commit yourself. Next to it, ☑ reviews those changes
before you commit (see [Code review as comments](#code-review-as-comments)).

What makes the message good, both here and in the auto-commit below:

- **Your repository's conventions:** the model sees the latest 30 subjects and
  the scopes they use, so the new commit says `(vscode)` like the others, not
  `(extension)`.
- **A specific subject and a body that says why:** the right type (`feat`,
  `fix`, `refactor`…), never "update files"; the body explains the problem and
  the change in behavior, not the diff file by file. Incompatible changes get
  `!` and a `BREAKING CHANGE:` line.
- **The whole change in view:** each file with its added/removed lines; when
  the diff is large, the room is shared between files instead of cutting off
  the last ones, and lock or generated files (`pnpm-lock.yaml`, `dist/`,
  `*.min.js`…) shrink to their line counts.
- **Tidied before it reaches you:** `Feat:` → `feat:`, no trailing period, body
  wrapped at 72 columns, no assistant signatures or co-author lines. A message
  that still breaks Conventional Commits is sent back to the model once.
- **The ticket from the branch:** on `feature/ABC-123-login` or `fix/42-crash`
  the message ends with `Refs: ABC-123` / `Refs: #42`.

### Auto-commit

Turn it on per workspace (**M365 Copilot: Turn auto-commit on/off**, the quick
menu, or the `…` menu of Source Control) and keep working. When you pause, M365
Copilot looks at your uncommitted changes and decides, like a careful senior
developer, whether they are a **finished unit worth a commit** — a complete fix,
even a one-line one, a finished step of a feature, a refactor, docs — or work in
progress. If they are, it commits them with a Conventional Commits subject and a
**body that explains what changed and why**; unrelated finished changes become
separate commits (at most 3 at a time), and files still in progress are left out.
If not, it waits, and is not asked again until something changes.

It is built to give you a useful history, not a flood of tiny commits:

- it only looks after `idleSeconds` without edits, saves or git changes, and not
  before `minIntervalMinutes` since the last commit (yours or automatic);
- it never commits while files are unsaved, agent edits await Keep/Undo, the
  changed files have errors in **Problems**, there are conflicts, HEAD is
  detached or a merge/rebase is in progress — nor more than 150 changed files at
  once;
- it commits exactly the files it chose (whole files); what you staged for other
  files stays staged, pre-commit hooks run as usual, and it **never pushes**.

Every auto-commit shows a notification with **Undo** (a soft reset: the changes
go back to your working tree, uncommitted) and **Show** (full messages and
stats in the log). The **Auto** status item shows what it is doing per
repository — watching, deciding, or why it is waiting — and its menu has
**Check now** (ask right away, ignoring the idle time and interval), **Undo the
last auto-commit**, settings and turn off. Submodules are left alone.

| Setting                                     | Default | Purpose                                                                                             |
| ------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `m365copilot.autoCommit.mode`               | `auto`  | `auto` commits on its own (with **Undo**); `confirm` proposes the commits and waits for **Commit**. |
| `m365copilot.autoCommit.idleSeconds`        | `120`   | Seconds without changes before it looks (20–3600).                                                  |
| `m365copilot.autoCommit.minIntervalMinutes` | `5`     | Minimum minutes since the last commit (0 = none).                                                   |
| `m365copilot.autoCommit.waitForErrors`      | `true`  | Wait while the changed files have errors.                                                           |

## Understands your project (local index)

The extension keeps a **local index of the workspace** — a RAG engine that runs
entirely on your machine, with no embeddings service and nothing to download —
so M365 Copilot knows which files exist, where things live and how they connect:

- **What it indexes:** what git tracks plus untracked files it does not ignore
  (`.gitignore` is honoured), or VS Code's file search without git; minus
  `files.exclude`, `search.exclude`, `m365copilot.index.exclude`, binaries, lock
  files, minified/generated code and files above `m365copilot.index.maxFileKB`.
- **What it knows of each file:** its language, its symbols (functions, classes,
  methods, types… in TypeScript/JavaScript, Python, Go, Rust, Java/Kotlin/C#,
  C/C++, PHP, Ruby, shell, SQL and Markdown), what it imports — resolved to
  files, including the workspace's own packages in a monorepo and aliases such
  as `@/utils` — and which files import it.
- **Search:** BM25 over identifier-aware terms (`getUserToken` matches _get_,
  _user_, _token_), ranking higher what names the file or a symbol, covers more
  of the question and sits near the file you are in. Questions in Spanish find
  English code (_«¿dónde se guarda el token?»_ → _save / store / storage_).
- **Always up to date:** built in the background a few seconds after start (a
  spinner in the status bar; this repository takes under a second) and updated
  file by file as you create, change or delete files.

It is used in three ways:

1. **Automatic context.** Every chat request with an M365 model — the M365
   Copilot agent's included — carries a short project map and the most relevant
   code for what you asked (`m365copilot.context.autoRetrieve`, up to
   `m365copilot.context.maxChars` characters).
2. **Agent tools.** `m365_search_project` (ranked code search) and
   `m365_project_map` (structure, packages, entry points, most imported modules;
   or a file's outline, imports and importers) — the model is told to use them
   first.
3. **For you.** _M365 Copilot: Search the project…_ (results as you type; Enter
   opens the code), _Show project map_ and _Rebuild project index_, also in the
   **M365** status bar menu.

Only the code included in a request leaves the machine, to Microsoft 365
Copilot — the same as when you paste it — and only in a trusted workspace.

| Setting                            | Default | Purpose                                          |
| ---------------------------------- | ------- | ------------------------------------------------ |
| `m365copilot.index.enabled`        | `true`  | Keep the project index.                          |
| `m365copilot.index.maxFiles`       | `5000`  | Files indexed at most (source code first).       |
| `m365copilot.index.maxFileKB`      | `256`   | Larger files are not indexed.                    |
| `m365copilot.index.exclude`        | `[]`    | Extra globs to leave out, e.g. `**/fixtures/**`. |
| `m365copilot.context.autoRetrieve` | `true`  | Add the project context to every chat request.   |
| `m365copilot.context.maxChars`     | `8000`  | Size of that context.                            |

## Internet access (web search)

The extension's chat turns use a lean BizChat request without the plugins of
the M365 Copilot web app, because with them the model ignores the extension's
tools (see [How it works](#how-it-works)) — which is also why, from VS Code, it
used to have **no internet**. Now:

- **`m365_web_search`** (agent and sub-agents): the model searches the internet
  when it needs current documentation, versions, APIs or error messages. The
  extension runs a **separate** turn the way the web app does — its own request,
  as captured by the browser extension or the userscript, with web search — and
  gives the answer and its **sources** back to the turn that asked.
- **Requests without tools** (e.g. _Ask_ mode) go out that way directly, with
  the sources listed under the answer. If BizChat turns that request down, the
  answer comes without web search instead of failing.

It needs the **session captured by the browser extension or the userscript**
(a pasted bare token does not carry the web app's request). Turn it off with
`m365copilot.web.enabled`.

## Models that keep up with M365 Copilot

Microsoft adds and retires M365 Copilot models often, and each account sees
its own set. M365 Copilot does not take a model id either: the model travels in
the `tone` field of each conversation (`magic` is Auto, `Chat` is Quick
response, `Reasoning` is Think deeper, `Gpt_5_6_Reasoning` is GPT-5.6 Sol Think
deeper…).

So the extension asks your account for its own model menu — the one the M365
Copilot web app shows you — with the same token the chat uses
(`GET /m365Copilot/getgptlist`). It asks on start, every time a new token
arrives (it may be another account) and when you run **M365 Copilot: Update
models**; the chat's model picker updates by itself. Offline menus and
availability warnings are kept separately for each account. Switching
accounts or signing out clears the previous account's picker state. With a
Microsoft 365 Copilot licence the menu also has the licence's models (Claude
Opus 5.5, Claude Sonnet 5 / 5.5, GPT-6,
GPT-6.1 Sol…): the extension asks for both menus and sends those models' turns
on the licence. Claude needs your admin to have Anthropic models enabled.

| Source        | How it works                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Your account  | The model menu of the M365 Copilot web app, loaded with your token.                                                           |
| Built in      | Auto, Quick response, Think deeper and the models this version knows — only until your account's menu has loaded once.       |
| Your settings | `m365copilot.models.custom`, e.g. `["Gpt_5_9_Chat"]`, to try a model that is not in your menu.                                |

New models are announced once with a notification. **M365 Copilot: Update
models** (also in the menu) loads your account's menu right away and lists
every model with its source.

A model in the menu is not always one your account can use right now: the
service may turn the request down, or answer with its own canned "I can't help
with that" instead of the model. Either way the extension says so — with the
service's reason, and suggesting Auto — instead of showing that reply as the
answer, and flags the model in the picker (⚠ "not available on your account
right now") for 12 hours or until it works again — or, when its priority
access is used up, until it refills (see
[Limits and refusals](#limits-and-refusals-from-m365-copilot)).

| Setting                              | Default  | Purpose                                           |
| ------------------------------------ | -------- | ------------------------------------------------- |
| `m365copilot.models.custom`          | `[]`     | Extra models by `tone` (or `{ "tone", "name" }`). |
| `m365copilot.models.maxInputTokens`  | `128000` | Context size of every model (see below).          |
| `m365copilot.models.maxOutputTokens` | `16000`  | Reply size VS Code is told every model has.       |

The model settings of sub-agents, inline completions and editor answers
(`*.model`) offer the built-in models.

The two token settings apply to all models at once. `maxInputTokens` also sets how
much of the conversation reaches the model in Copilot Chat: the extension fits it
into one BizChat message at about 3.5 characters per token (about 448,000
characters by default), up to 750,000. BizChat publishes no limits. Measured in
November 2026 on a personal account, every available model took 446,000 characters
and kept calling tools, and Auto took 1,000,000 but not 1,200,000. If the service
refuses a message that long, the extension retries with about 72,000 characters and
keeps to that until the window reloads. `maxOutputTokens` only changes what VS Code
is told: BizChat decides how long its replies are.

`maxInputTokens` also sets how much of each tool result sub-agents keep
(about 75,000 characters by default). Their tasks run in one BizChat conversation,
and BizChat silently forgets the oldest part of a long one, which is your request:
measured the same way, it kept all of 419,000 characters and only the last 600,000
of 2,000,000. So a task that reaches 400,000 characters continues in a new
conversation, with the request and the steps so far.

## Limits and refusals from M365 Copilot

M365 Copilot can also refuse a turn for reasons that have nothing to do with
the model. The extension recognises them, says what happened in plain words
(with the service's own message) and does not retry: the same request would get
the same answer.

| M365 Copilot says                                                                                        | What the extension does                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Throttled** (`Throttled` / `PerUserThrottled`): too many requests in a short time                      | It lifts by itself after about an hour without requests, and retrying sooner only extends it. So what runs on its own — inline completions, the auto-commit (except _Check now_) — waits until 75 minutes after the last throttled turn: ⌚ on the status item (until when, in its tooltip) and one notification when it starts. What you ask yourself still goes out, and the first answer lifts the pause. |
| **Priority access used up** (`OutOfCredits`): metered models allow so many turns a day, some also a week | Says when it refills — midnight UTC, the weekly allowance on Monday, shown in your time — and flags the model in the picker until then. Pick another model, or Auto, in the meantime.                                                                                                                                                                                                                                        |
| **No valid licence** (`InvalidCopilotLicense`)                                                           | Says so. It is about the account, not the model, so nothing is flagged: ask your Microsoft 365 admin.                                                                                                                                                                                                                                                                                                                        |
| **Declined to answer** (`Disengaged`)                                                                    | An error, never text: an inline edit or a commit message never ends up with the notice instead of an answer.                                                                                                                                                                                                                                                                                                                 |

## Languages (English / Spanish)

`m365copilot.language` (also _Change language_ in the menu):

| Value            | Behaviour                                                                              |
| ---------------- | -------------------------------------------------------------------------------------- |
| `auto` (default) | Follows VS Code's display language: Spanish for any Spanish locale, English otherwise. |
| `en` / `es`      | Forces that language.                                                                  |

It applies immediately to notifications, the status bar, the menu, tool results,
CodeLens, logs — **and to the instructions sent to the model**, so it answers
in that language (the model is also told to reply in the language you write in).
Command titles, setting descriptions and the walkthrough come from the
extension manifest and always follow VS Code's own display language, as for any
extension.

## Agent mode and tools

In **Agent** or **Edit** mode the model can use **every tool VS Code has active
for the turn**: the editor's native tools, MCP servers, other extensions' tools
and this extension's. BizChat has no native function calling, so the extension
describes the tools in the prompt as text, decodes the model's tool call from
its answer and reports it to VS Code, **which runs it** — exactly as with a
model with native function calling. Whatever you enable or disable in the chat's
tool picker is exactly what the model sees.

This extension's own tools, inside the open workspace:

- search the project index and get the project map (see
  [Understands your project](#understands-your-project-local-index));
- search the internet (see [Internet access](#internet-access-web-search));
- list files without loading their contents;
- search text and return only short matches;
- read numbered file ranges;
- prepare a batch of exact edits, new files or deletions;
- read the errors/warnings VS Code already shows (read-only, compiles nothing);
- query git read-only (`status`/`diff`/`log`; never commits or pushes);
- generate the commit message by triggering VS Code's **native** ✨ _Generate
  Commit Message_, with the staged diff as a fallback;
- create a real commit with that message, validated as Conventional Commits —
  **always** after you confirm the exact message and what will be staged;
- run a terminal command (build, tests…) — **always** after you confirm the
  exact command;
- delegate to sub-agents (see below).

Commands run in a **real VS Code terminal** ("M365 Copilot") using shell
integration, so you watch them run with your own shell profile (PATH, nvm,
conda…). Without shell integration they fall back to a background process and
the result says so. Listing and search respect your `files.exclude` and
`search.exclude` plus a built-in baseline (`node_modules`, `.git`, `dist`…), and
search **says when it was not exhaustive** instead of claiming "no matches".

| Setting                                | Default        | Purpose                                                                                                                      |
| -------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `m365copilot.tools.includeEditorTools` | `true`         | Also describe native/MCP tools. `false` = only the `m365_*` tools.                                                           |
| `m365copilot.tools.duplicates`         | `preferEditor` | Which tool the model should try first when a native one and ours do the same thing. The other stays as a fallback.           |
| `m365copilot.tools.maxAdvertised`      | `20`           | Cap on tools described in the prompt (the catalog travels as text). Undescribed tools can still run if the model names them. |

### How the prompt keeps the context

Every agent step is a whole new prompt (BizChat takes one text per turn), so
what goes into it — and what stays out — decides how well the model follows:

- **The request is pinned.** However many tool steps pile up, the request being
  worked on stays in the prompt, marked as the current request. The two latest
  tool results go whole; older ones keep their start (the model can call the
  tool again), and a result repeated word for word later on becomes a one-line
  pointer. When something still has to go, it is the oldest turns, with a note.
- **Environment.** The system and shell (with the PowerShell 5.1 quirk: no
  `&&`), the absolute workspace root — native tools want absolute paths — and
  today's date.
- **Lean tool catalog.** A tool that duplicates a native one is listed in one
  line (what it stands in for and its parameters), the examples always use the
  preferred tool, and `workspaceFolder` is left out of a single-folder
  workspace.
- **Follow-ups.** For a short follow-up like "now the other one", the project
  index is searched with the previous request too.

### Reviewing changes (Keep / Undo)

In the chat — the M365 Copilot agent, or any agent with an M365 model — edits
are made with VS Code's own edit tools and go through **VS Code's own review of
chat edits**, the one GitHub Copilot's have: red and green inline, **Keep /
Undo** on each change and for the whole file, **N files changed** next to the
chat input, and checkpoints (`m365copilot.tools.duplicates` prefers them to
`m365_apply_edits`).

What VS Code does not review — `m365_apply_edits`, inline edits, quick fixes,
fixes from a review comment — uses this extension's own review, with the same
actions. Before `m365_apply_edits` changes files that can run code or hold
secrets (`.vscode/`, `.github/`, `.env`, `package.json`…) you are asked first.

- each changed **block (hunk)** is highlighted on its own — added lines in your
  theme's diff colour, removed lines as a red marker, with the previous text when
  you hover over them — not the whole span from the first change to the last;
- every hunk has its own **✓ Keep (+a −b)** and **↶ Undo** CodeLens, and the top
  of the file offers **Keep all / Undo all / Show diff**; the same file-level
  actions, plus **previous / next change**, are in the **editor title bar**;
- the review is the **live diff** against the content before the agent's edit:
  typing inside a change updates it, and undoing it by hand makes it disappear;
- if the agent edits the same file again before you review, the original
  content is kept as the baseline, so Undo really goes back to before the agent;
- the diff compares the previous content with the **real, editable document**;
- the status bar shows how many files are still waiting for review;
- being a normal editor edit, **Ctrl+Z works** as usual.

An inline edit stays unsaved until you save it, like typing would, and **Undo**
leaves the file as it was. If you Keep a batch and change your mind, **M365
Copilot: Undo last batch of agent changes** reverts it.

The terminal tool is the only one that runs arbitrary code: before anything
runs you see the literal command (with an extra warning for classically
destructive patterns — `rm -rf`, `git push --force`, `git reset --hard`…). Its
output is sent to the cloud model, so avoid it on sensitive data.

### Sub-agents

`m365_spawn_agents` lets the model delegate one or more bounded tasks to
**sub-agents** that run autonomously — in parallel when there are several — with
their own loop of the same workspace tools (edits, commands and commits
included, with the usual Keep/Undo review and confirmations). Each sub-agent
only sees its task and returns a concise summary, so broad exploration does not
fill the main conversation's context. Calls that edit, run commands or touch git
are serialised among sub-agents; read-only ones run in parallel. _Known
limitation:_ the confirmation dialog does not say which sub-agent asked; the
progress notification and the log do. `m365copilot.chat.maxDurationMinutes`
(8 minutes; `0` = no limit) limits each sub-agent, counted from when its turn to
run starts.

| Setting                               | Default | Purpose                                            |
| ------------------------------------- | ------- | -------------------------------------------------- |
| `m365copilot.subagents.enabled`       | `true`  | Allow delegation.                                  |
| `m365copilot.subagents.maxConcurrent` | `3`     | Sub-agents running at once.                        |
| `m365copilot.subagents.maxSteps`      | `6`     | Tool calls per sub-agent before a partial summary. |
| `m365copilot.subagents.model`         | `auto`  | Model (tone) for sub-agents.                       |

## Inline completions (ghost text)

M365 Copilot can also predict code as you type. Toggle it from the menu or with
**M365 Copilot: Toggle inline completions**.

**Honest expectations:** latency is **~1-3 s** (each suggestion opens a new
WebSocket; GitHub Copilot answers in ~200-400 ms), and BizChat is a chat
assistant, not a fill-in-the-middle model — the extension strips fences and
"Sure, here you go" preambles, but quality is below a dedicated model. Every
suggestion is a request against your M365 plan; set `triggerMode` to `manual`
and ask with `Alt+\` if that is too much. A cache keeps the suggestion alive
while you type exactly what it proposed, so it does not flicker.

| Setting                               | Default                     | Purpose                                                                        |
| ------------------------------------- | --------------------------- | ------------------------------------------------------------------------------ |
| `inlineCompletions.enabled`           | `true`                      | Turn ghost text on or off.                                                     |
| `inlineCompletions.triggerMode`       | `automatic`                 | `manual` only suggests when asked (far less usage).                            |
| `inlineCompletions.debounceMs`        | `500`                       | Typing pause before asking.                                                    |
| `inlineCompletions.maxLines`          | `6`                         | Max lines per suggestion.                                                      |
| `inlineCompletions.timeoutMs`         | `6000`                      | Discard after this long.                                                       |
| `inlineCompletions.model`             | `auto`                      | Model to use; `reasoning` is too slow here.                                    |
| `inlineCompletions.disabledLanguages` | `["scminput", "plaintext"]` | Languages where it never triggers automatically (`scminput` = the commit box). |

Output panes, read-only diff sides and git views never trigger a suggestion.

## Deep debug mode

For when something does not work and "it fails" is not enough information.
Turn on the **`m365copilot.debug.deep`** setting (Settings → search
"M365 Copilot deep debug"), or pick **Deep debug mode** in the quick menu, or run
**Toggle deep debug mode**. The **M365 Copilot** console opens and a 🐞 appears
on the status bar item. From then on the extension traces, in detail:

- **What it receives:** every request the browser extension or the userscript
  makes to the local server (method, URL, origin check, headers, body and the
  answer), and every frame M365 Copilot streams back (type, size, time since the
  turn started, full content).
- **What it sends, and where:** the BizChat connection (endpoint, headers,
  upgrade, handshake), the exact prompt as readable text and the frames that
  leave, the request for your account's model menu, every `git` process and shell command
  (command, folder, exit code, output, time).
- **What it does:** each chat request VS Code makes (messages, tools offered,
  the mode chosen), tool calls with their input and result, the commands you run,
  the edits staged and kept or undone, the project-index context, inline
  completions, auto-commit decisions, token state changes and every change of a
  setting.

Tokens, `Authorization` headers, cookies and `access_token=` values are
**always hidden** (a JWT shows up as `<JWT 1234 chars>`). Prompts, answers, file
paths and tool output are **not**: read an exported log before sharing it.

The log is kept in memory (the last ~40 000 entries, up to ~8 MB) with the mode
on or off — off, it holds only the normal log. **Export log (.txt)** (a link in
the setting's description, the quick menu or the command palette) saves it as a
text file with a header (versions, system, mode) and a UTC timestamp per entry;
**Clear log** empties it, to reproduce a problem from a clean slate. With the
mode off nothing extra is computed — one boolean check per call. The log also
keeps streaming to `m365copilot-debug.log` in the system temp folder, as before.

## Commands

All of them are in the menu behind the **M365** status item, and in the command
palette under **M365 Copilot**.

| Command                                                                                   | Action                                                                                                                                 |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Show menu`                                                                               | The quick menu (same as clicking the status item).                                                                                     |
| `Open chat with the M365 Copilot agent`                                                   | Opens the chat in the M365 Copilot agent.                                                                                              |
| `Edit code…`                                                                              | Edits the selection (or the function at the cursor) in place from an instruction — **Ctrl+Shift+Alt+I**.                               |
| `Explain last terminal command`                                                           | `/m365-terminal` on the active terminal (also in the terminal's context menu).                                                         |
| `Explain code` / `Fix code` / `Document code` / `Generate tests` / `Ask about this code…` | Editor actions (also in the context menu).                                                                                             |
| `Review code`                                                                             | Reviews the selection or the file; findings become comments on the lines.                                                              |
| `Fix all problems in this file`                                                           | One inline edit per block with errors/warnings, under Keep/Undo.                                                                       |
| `Review changes with M365 Copilot`                                                        | Reviews the uncommitted changes (Source Control title bar).                                                                            |
| `Clear all review comments`                                                               | Removes the review comments.                                                                                                           |
| `Generate commit message with M365 Copilot`                                               | Writes the commit message in Source Control.                                                                                           |
| `Turn auto-commit on/off`                                                                 | Starts or stops the [auto-commit](#auto-commit) in this workspace.                                                                     |
| `Auto-commit: check now`                                                                  | Asks right away whether the current changes deserve a commit.                                                                          |
| `Undo last auto-commit`                                                                   | Takes the last auto-commit back out of the history, keeping its changes.                                                               |
| `Paste profile or token`                                                                  | Stores the token in SecretStorage (encrypted).                                                                                         |
| `Token status`                                                                            | User, expiry and capture time.                                                                                                         |
| `Delete credentials`                                                                      | Deletes the stored token.                                                                                                              |
| `Sign out and sign in again`                                                              | Deletes the token **and** the browser’s Microsoft session (cookies, MSAL’s cache, site storage) so it asks for your credentials again. |
| `Toggle inline completions`                                                               | Ghost text on/off.                                                                                                                     |
| `Change language`                                                                         | English / Spanish / automatic.                                                                                                         |
| `Update models`                                                                           | Loads your account's model menu again and lists every model with its source.                                                           |
| `Search the project…`                                                                     | Ranked search in the project index; Enter opens the code.                                                                              |
| `Show project map`                                                                        | The project map (structure, packages, entry points, most imported modules) as a document.                                              |
| `Rebuild project index`                                                                   | Indexes the workspace again.                                                                                                           |
| `Get started`                                                                             | Opens the walkthrough.                                                                                                                 |
| `Show log (diagnostics)`                                                                  | Opens the "M365 Copilot" output channel.                                                                                               |
| `Toggle deep debug mode`                                                                  | Turns the [deep debug mode](#deep-debug-mode) on or off.                                                                               |
| `Export log (.txt)`                                                                       | Saves the whole log as a text file (tokens hidden).                                                                                    |
| `Clear log`                                                                               | Empties the log and the console.                                                                                                       |
| `Review pending agent changes`                                                            | Diff of the changes awaiting review.                                                                                                   |
| `Keep agent changes` / `Undo agent changes` / `Show diff of agent changes`                | Review actions for a whole file (also in the editor title bar).                                                                        |
| `Next agent change` / `Previous agent change`                                             | Jump between pending changes, across files.                                                                                            |
| `Discard all pending agent changes`                                                       | Reverts everything pending at once.                                                                                                    |
| `Undo last batch of agent changes`                                                        | Restores the last batch you kept.                                                                                                      |

## How it works

The M365 Copilot web chat talks to Substrate ("Sydney" / BizChat) over a
WebSocket:

```
wss://substrate.office.com/m365Copilot/Chathub/{oid}@{tid}?access_token=…&ConversationId=…
```

The extension builds that URL and the invocation body itself from the token's
`oid`/`tid` — it deliberately does **not** replay the browser's captured
connection. Replaying the real web session's `endpoint` and
`invocationTemplate` makes BizChat treat the turn as a genuine Copilot web
session, with its own plugins and native tool calling (`BingWebSearch`, a
production `tone`…), and the model then ignores the tool instructions the
extension injects. With the extension's own minimal template the tool protocol
works reliably. That is why pasting the bare token or the full JSON profile is
the same thing for chat turns: only the `accessToken` (and its claims) is used.
The exception is web search: a web turn deliberately replays the captured
request — plugins, options and endpoint `variants` — with fresh ids and no
earlier messages, and is only used where no tools are involved. The
invocation's `locale` follows the extension's language.

Every turn is a conversation of its own — each agent step, each inline
suggestion — so it goes out as a **temporary chat** (`disableMemory=1`, the web
app's temporary chat): it works the same, but adds no chat to your Copilot
history. Turn on `m365copilot.history.save` to keep them there. **Stopping** a
request sends the same _stop_ as the web app's stop button, so M365 Copilot
stops writing instead of finishing the answer for nobody; and a turn ends as
soon as its tool call is complete, without waiting for whatever the model
writes after it.

## Coming from `ms365-copilot-vscode` (1.3 – 2.0)

Versions 1.3 to 2.0 were published as `ms365-copilot-vscode`, with `ms365copilot.*`
settings. Everything is called `m365` again (as in 1.0), so this is a different
extension for VS Code:

- your `ms365copilot.*` settings are copied to `m365copilot.*` the first time
  (user settings, and each workspace when it is opened); the old entries stay in
  `settings.json`, unused, and can be deleted;
- if the old extension is still installed, a notification offers to uninstall
  it — both would compete for the token from the browser and register the same models;
- the token is not carried over (it is tied to each extension): the browser
  extension or the userscript sends it again the next time, or paste it.

## Notes and limits

- **The token expires** (~60–75 min). With the browser extension and an M365 tab
  open somewhere, renewal is automatic; otherwise capture and paste it again
  when the status bar or the notification tells you.
- **Controlled tools.** A tool name the host did not offer for the turn is never
  run. This extension's own tools only accept relative paths inside a trusted
  workspace, and edits always require review; native and MCP tools are
  governed by VS Code with their own confirmations.
- **One conversation per turn.** Each turn opens a new WebSocket and sends the
  flattened history, keeping the most recent turns and bounding tool results so
  cost and size stay predictable — as a temporary chat, unless
  `m365copilot.history.save` is on (see [How it works](#how-it-works)).
- The token is stored **only** in VS Code's `SecretStorage` (local, encrypted)
  and is only sent to Microsoft endpoints. The local server that receives it
  from the browser (`localhost:51827`) only accepts the M365/Office origins and
  the browser extension.
- When port 51827 cannot be opened — on Windows, Hyper-V, WSL2 and Docker
  reserve random port ranges on every boot, and `listen` then fails with
  `EACCES` — the local server falls back to `41827` and then `31827`. The log
  says which port it is using, and the browser extension and the userscript
  find it by themselves (they ask `/health` on the three ports).
- The **native** commit-message tool depends on VS Code's built-in Git extension
  and on some chat model being available to `git.generateCommitMessage`; if
  none is, the tool returns the diff for the model to write the message itself.
  The Source Control ✨ button of this extension does not have that dependency.

## Development

```bash
pnpm install          # from the repository root
pnpm build            # tsdown (rolldown + oxc) → dist/extension.cjs
pnpm watch            # rebuild on save
pnpm typecheck        # tsc --noEmit
pnpm lint             # oxlint
pnpm test             # protocol, tools, i18n and mock-BizChat tests (no VS Code needed)
pnpm package          # .vsix into ../../releases/vscode, userscript into ../../releases/tampermonkey
```

Press `F5` in VS Code to launch an _Extension Development Host_.

**Userscript.** `m365copilot-token.user.js` is generated — edit
[`userscript/main.ts`](userscript/main.ts). `pnpm build` bundles it with the
capture logic of `@m365copilot/core` (`capture.ts`, the same code the browser
extension's interceptor runs), and `pnpm test` fails if the committed file is
out of date, then runs it against a fake page and a fake Tampermonkey.

**Translations.** Runtime text lives in [`src/locales/en.ts`](src/locales/en.ts)
(the reference) and [`src/locales/es.ts`](src/locales/es.ts), read through
`t('key', …args)` from [`src/i18n.ts`](src/i18n.ts); the Spanish catalog is typed
against the English keys, so a missing key is a compile error, and `pnpm test`
checks that both use the same `{0}` placeholders. Manifest text lives in
`package.nls.json` / `package.nls.es.json`; the tests check that every `%key%`
in `package.json` exists in both. Entries under `prompt.*`, `protocol.*`,
`hint.*`… are read by the model — change them with care.
