<p align="center">
  <img src="frontend/app/icon.svg" width="88" alt="Forma logo: a white arch that draws an F, with a yellow ball">
</p>

# Forma

![Private](https://img.shields.io/badge/repository-private-1c1917.svg)
![Node 22 or 24](https://img.shields.io/badge/node-22%20%7C%2024-3f7d58.svg)
![Five languages](https://img.shields.io/badge/languages-en%20it%20es%20fr%20de-2f4a7a.svg)

`Forma` is a workspace dashboard: projects, tasks, calendar, documents, expenses, warehouse, messages, meetings and
a personal password vault, in one place and with one design. It runs entirely on your computer with made-up data, so
you can try everything without an account. Feature highlights:

* A **board** where every project is a tree of tasks, drawn by [ToDoTree](https://github.com/Sochi-inc/ToDoTree) and
  kept in step with the real tasks.
* A **desk** for documents: folders, notes, PDF editing and signing, Word, Excel and CSV files, zip archives and text
  recognition in five languages, all inside the app.
* **Expenses from a spreadsheet**: it reads an order with its sections, discounts and VAT, and says when a sum does
  not add up.
* **Messages, calls and file transfers** between people, with reactions, mentions and a notifications window.
* **Icons that tell you what is waiting**: red needs you, orange is in progress or close, green is settled.
* Workspaces kept apart by the server and the database, invitations by link or by a **short code**.
* Light and dark, English, Italian, Spanish, French and German, and a desktop app.

<p align="center">
  <img src="assets/screenshots/projects.jpg" alt="Forma: the Projects screen, with the project closest to its deadline on top and one card for each of the others">
</p>

<p align="center"><b><a href="#try-the-demo">Try the demo</a></b> · <a href="#a-tour-of-the-demo">Tour</a> · <a href="#desktop-app">Desktop app</a> · <a href="#development">Development</a></p>

## Table of Contents

* [Try the demo](#try-the-demo)
  - [What you need](#what-you-need)
  - [Start it](#start-it)
  - [Turn on files](#turn-on-files)
  - [Turn on calls](#turn-on-calls)
  - [Turn on the Vault](#turn-on-the-vault)
  - [Stop, restart and start over](#stop-restart-and-start-over)
* [A tour of the demo](#a-tour-of-the-demo)
  - [The simulated colleague](#the-simulated-colleague)
  - [Invite a second person](#invite-a-second-person)
  - [Keyboard](#keyboard)
* [Gallery](#gallery)
* [The areas](#the-areas)
* [Desktop app](#desktop-app)
  - [Updates](#updates)
  - [First start on a Mac](#first-start-on-a-mac)
* [When something does not start](#when-something-does-not-start)
* [Privacy and limits](#privacy-and-limits)
* [Development](#development)
  - [How it is made](#how-it-is-made)
  - [Commands](#commands)
  - [Tests](#tests)
* [Questions you might have](#questions-you-might-have)
* [License and credits](#license-and-credits)

## Try the demo

### What you need

| | Needed for | How to get it on a Mac |
| --- | --- | --- |
| **Node.js** 22.22.3 or later on 22.x, or 24.15 or later on 24.x | everything | [nodejs.org](https://nodejs.org) |
| **pnpm** 12.10.0 | everything | `npm install -g pnpm@12.10.0` |
| **LiveKit** | calls and meetings (optional) | `brew install livekit` |
| **Redis, Java 21, Keycloak 26.8.2** | the Vault (optional) | see [Turn on the Vault](#turn-on-the-vault) |

PostgreSQL comes with the packages: there is no database to install. The demo is developed and checked on macOS with
Apple silicon.

### Start it

```bash
git clone https://github.com/antoniooodev/dashboard.git
cd dashboard
pnpm install:all
pnpm preview:local      # http://127.0.0.1:3100
```

Wait for the line `Dashboard: http://127.0.0.1:3100`, then open that address. You are signed in at once: each new
browser gets its own made-up person with two workspaces, **Studio Atlas**, already filled, and **Laboratorio**, empty.

`pnpm preview:local` builds the interface first, so the start takes a minute or so and the pages are then fast. While
you change the code use `pnpm dev`, which starts sooner, reloads by itself and is slower the first time you open each
page.

Everything works from here except files, calls and the Vault, which need one more step each. Do these with the
dashboard **stopped**.

### Turn on files

Uploads go through a storage service and an antivirus. For the demo a small stand-in for both is included. It keeps
files in memory, so they are gone when you stop it, and it does not really look for viruses.

```bash
mkdir -p .local
cat > .local/attachment-api.env <<EOF
S3_ENDPOINT=http://127.0.0.1:4392
S3_BUCKET=demo
S3_ACCESS_KEY_ID=demo
S3_SECRET_ACCESS_KEY=$(openssl rand -hex 16)
CLAMAV_HOST=127.0.0.1
CLAMAV_PORT=4393
EOF
```

Leave the stand-in running in a second terminal, then start the dashboard in the first:

```bash
node tests/helpers/storage-double.mjs
```

To keep files, point the same six settings at a real S3-compatible storage and a real ClamAV.

### Turn on calls

```bash
brew install livekit
mkdir -p .local
cat > .local/meetings-api.env <<EOF
MEETINGS_SFU_URL=http://127.0.0.1:57890
MEETINGS_API_KEY=local-demo
MEETINGS_API_SECRET=$(openssl rand -hex 32)
EOF
```

From the next start the dashboard runs LiveKit by itself and stops it when it stops. The browser asks for the camera
and the microphone at the first call.

### Turn on the Vault

The Vault runs [passwd-sso](https://github.com/ngc-shj/passwd-sso), pinned to one version and adapted, with its own
database and sign-in service.

1. Install Redis: `brew install redis`.
2. Download [Keycloak 26.8.2](https://github.com/keycloak/keycloak/releases/tag/26.8.2) and a
   [Java 21 JDK](https://adoptium.net/temurin/releases/?version=21), and unpack them as `.local/oidc-tools/keycloak`
   and `.local/oidc-tools/jdk`. If you keep them elsewhere, set `KEYCLOAK_HOME` and `JAVA_HOME`.
3. Prepare it once. The first time it downloads and builds a lot; when it prints `Personal Vault preview: …`, stop
   it with `Ctrl+C`:

   ```bash
   pnpm dev:vault
   ```

From then on the dashboard starts the Vault together with the rest; it takes about a minute more. Open **Vault**,
choose a master password and, if you like, turn on **Fingerprint and face**. Use Chrome, Edge or Firefox: Safari does
not load the local Vault.

> [!WARNING]
> The Vault here is a trial version. Use made-up passwords only.

### Stop, restart and start over

| To | Do |
| --- | --- |
| stop | press `Ctrl+C` in its terminal |
| start again with the same data | `pnpm preview:local` |
| become a new person | sign out from your profile, or use a private window |
| use other ports | `PORT=3700 API_PORT=4711 CHAT_PORT=4731 PGPORT=55731 pnpm preview:local` |
| start without the simulated colleague | `DEMO_COLLEAGUE=0 pnpm preview:local` |
| start from nothing | stop it, then move the `.local` folder away: it holds **all** the demo data and settings |

## A tour of the demo

1. **Board**: drag a task under another one, or tick it, and find the change in **Tasks**.
2. **Documents**: open a folder, right-click to make a new one, open the agreement and sign it.
3. **Expenses**: open the order read from Excel and look at the original file next to it.
4. **Messages**: answer Giulia, react to a message, call them.
5. **Numbers**: press **Arrange** and choose which cards you see.
6. **Create** and **Search** at the top work from every screen.

### The simulated colleague

*Giulia Rinaldi (demo)* is a program that uses the dashboard as a person would. Giulia writes to you a few seconds
after you arrive, prepares folders, an agreement, an order, tasks and a meeting, sends you a zip to accept after
about a minute and then calls you. In a call Giulia says hello and does not hear you: for a real one, use two people.

### Invite a second person

The demo keeps one invitation open, with the code **`DEMO-2026`**.

1. Open the dashboard and leave it open for a few seconds.
2. In another browser, or in a private window, open <http://127.0.0.1:3100/invito>.
3. Type `DEMO-2026` and choose **Sign in to accept**.

The second window enters *your* Studio Atlas as **Guest Demo**. Now write to each other, send a file or start a call.
The code is ready again for the next person a few seconds later. If you change person in the first window, it can stay
with the previous one for about three minutes.

Real invitations are made in **Administration**. Each has a link and a code of eight characters, is tied to one email
address, lasts 24 hours and works once.

### Keyboard

| Action | Keys |
| --- | --- |
| Search from any screen | `⌘K` / `Ctrl+K` |
| Insert a block in a note | `/` |
| New folder in Documents | `⌥N` / `Alt+N` (`⌘N` where the browser lets it through) |
| Move to the trash in Documents | `⌘⌫` or `Delete` |
| Up one folder | `⌘↑` / `Ctrl+↑` |
| Save the open document | `⌘S` / `Ctrl+S` |

## Gallery

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/board.jpg" alt="The board: every project is a tree of tasks with dates and priorities"><p align="center"><b>Board</b>: every project as a tree</p></td>
    <td width="50%"><img src="assets/screenshots/numbers.jpg" alt="Numbers: work to do, what is due, progress of projects and spending"><p align="center"><b>Numbers</b>: the cards you choose</p></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/agenda.jpg" alt="The calendar: a week with events, tasks and the calendars that can be shown"><p align="center"><b>Calendar</b>: events and tasks together</p></td>
    <td><img src="assets/screenshots/documents.jpg" alt="Documents: a desk with folders and a note"><p align="center"><b>Documents</b>: a desk with folders</p></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/messages.jpg" alt="Messages: a conversation with the simulated colleague"><p align="center"><b>Messages</b>: the simulated colleague says hello</p></td>
    <td><img src="assets/screenshots/video-call.jpg" alt="A video call between two people, with the buttons for microphone, video, screen and options"><p align="center"><b>Video call</b>: two drawn people, for the demo</p></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/notifications.jpg" alt="The notifications window: a file to accept on top, then what is new"><p align="center"><b>Notifications</b>: what waits for your answer, then what is new</p></td>
    <td><img src="assets/screenshots/warehouse.jpg" alt="Warehouse: locations, items to reorder and latest movements"><p align="center"><b>Warehouse</b>: yellow asks you to decide</p></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/vault.jpg" alt="The Vault, closed, asking for the master password"><p align="center"><b>Vault</b>: closed until you open it</p></td>
    <td><img src="assets/screenshots/invitation.jpg" alt="The page that opens an invitation from a link or a code"><p align="center"><b>Invitation</b>: by link or by code</p></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img width="50%" src="assets/screenshots/settings.jpg" alt="The settings, open on the look: light, dark or the same as the device"><p align="center"><b>Settings</b>: look, notifications, security, version and updates</p></td>
  </tr>
</table>

## The areas

| Area | What it holds |
| --- | --- |
| **Board** | all projects as trees, in order of due date, across the whole screen |
| **Tasks** | one list by day, with what is late on top; also by priority or by project |
| **Projects** | cards or a view over months, people, guests, plan and downloads |
| **Calendar** | day, week, month and list; Google, Apple and Outlook calendars through their private address, read-only |
| **Documents** | folders, notes, templates, Markdown import, the document reader and editor, zips, transfers, trash |
| **Expenses** | requests, receipts, approval and import of `.xlsx` orders and lists |
| **Warehouse** | items, locations, movements, orders and counts |
| **Numbers** | nine cards with charts, in the order you want |
| **Messages** | direct and project conversations, replies, reactions, `@` mentions, calls |
| **Meetings** | scheduled meetings, rooms and guests |
| **Vault** | passwords, cards, identities, accounts, licences, passkeys and one-time codes |
| **Settings** | personal data, look, notifications, privacy, security, keyboard shortcuts, version and updates |
| **Administration** | people, invitations, permissions and modules, for those who manage the workspace |

## Desktop app

The [releases](https://github.com/antoniooodev/dashboard/releases) hold Forma as an app, with its own Node.js and
PostgreSQL: nothing else to install. You need to be signed in to GitHub with access to this repository. The latest
version is for Macs with Apple silicon; the packages for Windows and Linux are those of `v0.2.0-beta.3`, which still
has the previous interface.

To install it on a Mac, open the `.dmg` and drag Forma onto **Applications**.

At the first start choose how to use it:

- **On this computer**: a private workspace with a starter project, kept on this computer. Projects, tasks, board,
  calendar, notes, expenses, warehouse, messages, meetings and the Vault work offline. File uploads are not included.
- **Shared server**: a window on a Forma server that somebody runs for you.

### Messages, meetings and calls in the app

With **On this computer** you are the only person in the workspace, so *Giulia Rinaldi (demo)*, a simulated colleague,
keeps you company: Giulia says hello, answers your messages, plans a meeting and takes your calls with a short
greeting. **Settings → Demo** turns Giulia off: the chats stay and the program stops.

To write to other people and call them, run Forma on a server that everyone can reach and choose **Shared server**.
Where to host it is up to you.

Calls in the app need macOS 27 or later. On an earlier Mac everything else works, messages included. macOS asks for
the camera and the microphone at the first call, and may ask again after an update.

### What stays on your computer

With **On this computer**, Forma has no way out to the internet: its services refuse any address that is not this
computer, and so does its window. Calls with the simulated colleague stay here too. Two things can still go out:

- the search for updates, which asks GitHub with your GitHub account. You can turn it off in the settings;
- a link that you open, which goes to your browser.

**Settings → Privacy** shows what protects you, checked at that moment: requests stopped, access to your data folder
and disk encryption. There you can also hide Forma from screenshots; on a Mac, some newer recording and video call
apps can still show it.

The Vault has its own database and its own key, which the dashboard cannot use. It asks for a master password that
nobody can recover: create the recovery key too. The fingerprint does not open the Vault in the app.

> [!WARNING]
> No independent expert has reviewed the Vault yet. Until then, do not keep real passwords in it.

### Updates

On a Mac, Forma updates itself. It looks for a new release when it starts and every four hours, downloads it while you
work, checks it and installs it when you close Forma or the next time it starts, without asking. **Settings → Version
and updates** shows the version in use and what changed; there you can also look for updates, restart at once or turn the
automatic updates off. Your data stays where it is.

This repository is private, so Forma uses the [GitHub CLI](https://cli.github.com) signed in on your Mac and never sees
your credentials:

```bash
brew install gh
gh auth login
```

Forma has to be in a folder that you can change, such as Applications.

### First start on a Mac

The macOS app is not signed with an Apple certificate. If macOS stops it, open **System Settings → Privacy &
Security** and choose **Open Anyway**. The sample desk and the code `DEMO-2026` are only in the version you start from
the source.

## When something does not start

| You see | It means |
| --- | --- |
| `Local ports already in use: …` | another copy is running, or another program uses that port. Stop it, or choose [other ports](#stop-restart-and-start-over) |
| `Calls are off: LiveKit is not installed` | [Turn on calls](#turn-on-calls) |
| *The antivirus check or the storage isn't answering* | the stand-in is not running: [Turn on files](#turn-on-files) |
| *The password vault is off in this installation* | [Turn on the Vault](#turn-on-the-vault) |
| *This code doesn't open an invitation* for `DEMO-2026` | no other window is open on the dashboard, or it was opened a moment ago: wait a few seconds and try again |
| `could not create shared memory segment` | PostgreSQL was closed abruptly several times: restart the computer |

## Privacy and limits

- The demo listens only on your computer (`127.0.0.1`), and its data stays in the `.local` folder, which git ignores.
  It contains passwords made for the demo: do not share it.
- Document reading and text recognition happen in the app: files are not sent to outside services.
- No analytics, no ads and no code from other sites. For each sign-in Forma keeps the browser's name and the time, not
  the IP address.
- The first blurred background in a call downloads its model from Google to the server, without data about the call.
- Subscribing to an outside calendar contacts the address you give. The ToDoTree board has its own sync, online
  backups and online fonts turned off.
- The local version opens a session without a password. It is for trying Forma, not for putting it on the internet.
- A PDF signature is a simple one, not a qualified electronic signature.

## Development

### How it is made

| Folder | What it holds |
| --- | --- |
| `frontend/` | the interface, in Next.js and React; the screens are in `app/(faldone)` |
| `frontend/todotree/` | ToDoTree as it is published, plus the bridge that ties it to the tasks |
| `backend/src/` | the API, in NestJS; every request is checked for person, workspace and permission |
| `backend/services/` | chat, meetings, notifications, storage, finance, invitations and the Vault |
| `backend/migrations/` | the PostgreSQL schema, with row-level security |
| `desktop/` | the desktop app, in Electron |
| `scripts/` | the local launcher, the simulated colleague and the packaging |
| `tests/` | checks that need the interface and the API together |

The interface reaches the API only over HTTP. Each side installs, builds and runs on its own with
`pnpm -C frontend …` or `pnpm -C backend …`.

### Commands

| Command | What it does |
| --- | --- |
| `pnpm install:all` | installs the packages of the three parts |
| `pnpm dev` | starts everything for development |
| `pnpm preview:local` | builds the interface and starts everything |
| `pnpm dev:vault` | starts the Vault alone |
| `pnpm lint` · `pnpm typecheck` | check the code |
| `pnpm security` | looks for known problems in the packages, secrets, trackers and unknown addresses |
| `pnpm build` | builds the API and the interface |
| `pnpm desktop:build` | makes the desktop app for this computer, in `output/desktop` |

### Tests

```bash
pnpm test                               # API and units, on a temporary database
pnpm exec playwright install chromium webkit
pnpm test:security                      # every API route, as a stranger and as another site
pnpm test:interface                     # every screen, with the dashboard running
pnpm test:interface expenses board      # only some
TEST_BROWSER=webkit pnpm test:interface # in Safari's engine
pnpm test:languages                     # every screen in five languages
```

The interface checks need files and calls turned on. They create their own made-up people and workspaces.

## Questions you might have

_Q: Do I need an account, or the internet?_

A: No account. The internet is needed only to download the packages.

_Q: Why does another browser show different data?_

A: Every new browser is a new person with their own workspaces. Use [`DEMO-2026`](#invite-a-second-person) to bring
two into the same one.

_Q: Can I put my real data in it?_

A: Better not. This is a demo: data is kept on one computer, with no backup.

_Q: Why are some folder names in Italian?_

A: The interface was born in Italian, and the addresses of its screens still are.

## License and credits

This repository is private and has no open source license: all rights reserved.

It includes [ToDoTree](https://github.com/Sochi-inc/ToDoTree), [MIT](frontend/todotree/LICENSE) © 2026 Jacopo Garau
and Antonio Tangaro, and the Archivo and IBM Plex typefaces under the SIL Open Font License. It is built on
[Next.js](https://nextjs.org), [NestJS](https://nestjs.com), [PostgreSQL](https://www.postgresql.org),
[LiveKit](https://livekit.io), [ProseMirror](https://prosemirror.net), [EmbedPDF](https://www.embedpdf.com),
[PDF.js](https://mozilla.github.io/pdf.js/), [Tesseract.js](https://tesseract.projectnaptha.com),
[read-excel-file](https://www.npmjs.com/package/read-excel-file) and
[passwd-sso](https://github.com/ngc-shj/passwd-sso), each under its own license.
