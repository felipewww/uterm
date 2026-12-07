# Cloud sync

An optional uTerm account that keeps your **diagrams, data models, [projects](./projects) and [tasks](./tasks)** in step between your own computers. uTerm works exactly the same without it, and nothing leaves your computer until you sign in or choose a shared folder.

::: tip Not collaboration
This is one person on several computers. There is no sharing and no live co-editing: if two computers change the same diagram or document at once, you choose which version stays.
:::

## What is, and is not, synced

| Synced | Never sent |
|---|---|
| Diagrams and their zooms, when you choose them | Terminals, agent sessions and history |
| Data models, when you choose them | Database connections and passwords |
| The groups that hold them | Your source code and folder paths |
| Documents of a synced project (attachments are a switch) | API keys, tokens, settings, open tabs |
| Tasks of a synced project, and tasks with no project (a switch) | |

The server refuses any other kind of data, so this holds even if the app is changed.

Projects have their own switch, on by default for a new one while you are signed in or have a sync folder. Tasks follow their project;
those with no project have a switch in the Tasks sidebar, on by default. Tag colours stay on each computer.

## Turn it on

1. **The account tile** at the bottom of the left bar. Enter the address of the uTerm cloud (https only), then **Continue with Google**. The sign-in happens in your normal browser; the app never sees your Google password.
2. Right-click a diagram in the list → **Sync to the cloud**. Its zooms, the diagram it hangs from and the groups above it come along. Or use **Sync all** in the account window.
3. On your other computer, sign in with the same account. The synced diagrams appear and load when you open them.

Each synced diagram shows a small dot in the list (green: in the cloud, amber: saving, red: needs you) and a pill above the canvas.

## How it behaves

- **Only the diagram on screen is live.** Edits on one computer reach the other within a second or two, if it has that diagram open. Other diagrams update when you open them.
- **Local first.** Every edit is saved on your computer first. Without a connection it stays there, shows **Offline: saved here** (never "Synced"), and goes up when the connection is back.
- **Conflicts never overwrite.** If a diagram changed elsewhere while you edited it here, both versions are kept and a dialog asks which to keep. Choosing the cloud's version first saves yours as a separate diagram, “… (my version)”.
- **Stop syncing** keeps the diagram on this computer and leaves the cloud copy for your other computers. **Remove from the cloud** deletes the cloud copy, and your other computers drop it too (unless they have unsent edits, in which case it stays there, no longer synced).
- **Your computers.** The account window lists the computers signed in to your account; remove one to end its session at once.

## Without an account: a shared folder

If your computers cannot reach the cloud (a company proxy, for instance) but can reach **one folder**, they can sync through it instead. No account, no internet.

1. Pick a folder that lives on the computer that is more often on, for example `~/uterm-sync` on a Mac.
2. On the other computer, make that folder reachable (a network drive, or `sshfs` to the Mac) and pick it there too.
3. In the account window choose **Use a shared folder instead** (or **Choose folder…** if you are signed in), then the folder. An empty folder becomes the sync folder; the second computer joins the one the first made.

Everything else works as above: you choose which diagrams sync (right-click, or **Sync all**), edits are saved here first, and two versions of the same diagram are never overwritten.

- **The folder is not there.** If the Mac is off or the share is not mounted, the tile turns red and edits stay here as **Offline: saved here**. When it is back, they go on the next **Sync now** (or by themselves, if you chose an interval).
- **Only when you ask.** By default nothing is read from or written to the folder until you press **Sync now**; your changes wait here. In the account window each computer can instead look every 3 or 15 seconds, or every 1, 5 or 15 minutes.
- **Both at once works.** Signed in to the cloud, you can also choose a folder. What you sync goes to both, and that computer passes changes between them while uTerm is running. Changes from your other cloud computers to a diagram you do not have open arrive when it reconnects, or on **Sync now**.

## The server

The cloud server is part of uTerm Pro, a separate project. Point **Cloud address** at the server you use. See [`docs/cloud-sync.md`](https://github.com/felipewww/uterm/blob/main/docs/cloud-sync.md) for the protocol and the data model.

::: warning Status
New and tested against a local server only. Treat it as a preview until the hosted service is announced.
:::
