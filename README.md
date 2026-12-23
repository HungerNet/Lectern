# Lectern

A log viewer for Minecraft servers on [Calagopus](https://github.com/calagopus/panel). It adds a **Logs** page to each server that reads the log files, formats and colors them, and makes them easy to search.

## Features

- **Readable logs.** Levels, plugins, and players stand out, Minecraft and console color codes are shown as colors, and stack traces fold into one line.
- **All logs in one place.** The current log, archived `.log.gz` files, and crash reports, grouped by day with the time each one starts. A calendar jumps to a day, and the arrows next to the name of a log lead to the one before or after it.
- **Search.** Look through the open log or all logs at once, with plain text or a regular expression. **Show in log** opens a match with everything that happened around it, and **Back to results** returns to the same spot. <kbd>Ctrl</kbd> + <kbd>F</kbd> jumps to the search.
- **Filters.** Errors, warnings, chat, commands, joins, leaves, deaths, advancements, restarts, and single players. Click a player or plugin in the log to filter by it.
- **Live updates.** The current log follows the server and can be paused.
- **Problems.** Repeated errors and warnings are grouped and counted, with the plugin or mod that likely caused them. A new crash report is pointed out above the current log.
- **Phones.** Everything works on small screens too.
- **Select like files.** Drag a box around logs, or use the checkboxes, <kbd>Ctrl</kbd> and <kbd>Shift</kbd>, to search in just those logs, download them as a ZIP archive, or delete them.
- **Edit and delete lines.** Pick lines by dragging over their numbers, with <kbd>Ctrl</kbd> and <kbd>Shift</kbd>, or by tapping on a phone, then copy, change, or delete them. Also works for all matches of a search in a log. Every change can be undone.
- **Right-click menus.** Logs and single lines have the same kind of menu as the file manager, for example to copy a line with its stack trace or to select a log and all older ones. Hold <kbd>Shift</kbd> to get the menu of the browser.
- **Links.** The address of the page contains the log, line, and filters, so it can be shared with anyone who may read the logs.

Times are shown as they are in the logs, which is the time zone of the server.

Supported files are `logs/*.log`, `logs/*.log.gz`, `crash-reports/*.txt`, and the logs that Velocity, BungeeCord, and old Minecraft versions write to the server root (`proxy.log.0`, `server.log`).

## Permissions

| Permission | Allows |
| --- | --- |
| `logs.read` | Open the page, read and search logs |
| `logs.read-ips` | See the IP addresses of players |
| `logs.download` | Download logs |
| `logs.delete` | Delete whole logs |
| `logs.edit` | Change and delete single lines |

They are ordinary server permissions of the panel, in the group **logs**. Give them to a subuser on the **Subusers** page of a server, or to a role for all servers its users can access. Server owners and administrators have all of them. API keys and OAuth applications only get those they were given.

None of them need a file permission, and none of them give access to other files. The others only work together with `logs.read`.

Without `logs.read-ips`, the panel replaces IP addresses with `[IP hidden]` before it sends anything to the browser, in downloads too. A search for a hidden address finds nothing.

Files that are hidden from a subuser in their ignored files stay hidden here. To give someone access to logs only, leave `logs/` out of that list.

### Deleting

Deleted logs go to the trash of the server if it has one, and can be brought back with **Undo** or <kbd>Ctrl</kbd> + <kbd>Z</kbd> right after. Later, restoring them takes access to the trash in the file manager. Without a trash, or with **Delete permanently**, they are gone.

The logs that a server may be writing to can only be deleted while it is offline. Otherwise everything up to its next start would be lost. These are `latest.log`, `debug.log`, and all other logs in `logs/` that are neither compressed nor have the date of an earlier day in their name.

### Changing lines

Changing or deleting lines rewrites the log on the server, compressed ones too. All other lines stay exactly as they are. **Undo** and <kbd>Ctrl</kbd> + <kbd>Z</kbd> bring the old lines back, as long as the page stays open and nothing else has changed the log since.

The changed log is stored next to the old one before it takes its place, so a log is never cut off, even if the node or the connection fails.

A change is refused if the lines are no longer the ones that were shown, if anything was written to the log meanwhile, or if the server may be writing to it (see above). Without `logs.read-ips`, lines with a hidden IP address can be deleted but not edited.

Changes do not show up in the file history of Calagopus, and earlier versions of the log are removed from it. Backups of the server still have the old lines.

### Activity

Reading, searching, downloading, changing, deleting, and restoring logs is written to the activity log of the server. For changed lines, it names the log and the line numbers, but not what they said. Repeated reads and searches within ten minutes are written once. Changes to the settings of the extension are written to the admin activity log.

## Where the page appears

The page is shown for eggs with the `eula` feature, which covers the usual Minecraft server eggs. To show it for other eggs, such as Velocity, or to hide it for some, open **Admin → Extensions → Lectern**.

If an egg configuration has its own order of server pages, add **Logs** to it. The panel only shows the pages in that list.

## Limits

- Up to 8 MiB of a log are shown at a time, starting from its end. Opening a search result from an earlier part of a larger log loads the lines around it.
- Up to 1,000 logs can be downloaded at a time, and each user can have two of these downloads running.
- Lines can be changed in logs with up to 64 MiB of text, and up to 1 MiB of text at a time.
- A regular expression that takes the browser longer than five seconds is not used in the open log.
- A search in all logs returns up to 100 matches per log and stops after about 1,000. Debug logs are left out because they repeat the other logs, unless they are selected.

## Install

Download the `.c7s.zip` file from the latest release and install it in the extension manager of the panel, which needs the heavy image. Lectern requires Calagopus 1.2.11 or newer.

## Development

`backend/` is a Rust crate and `frontend/` is a React package. Both are built as a part of the panel: put them in `backend-extensions/dev_hungernet_lectern` (together with `Metadata.toml`) and `frontend/extensions/dev_hungernet_lectern` of a panel checkout, and run `panel-rs extensions resync`.

```bash
node --test 'tests/*.test.ts'
```

```bash
cargo test -p dev_hungernet_lectern
```

Pushing to `main` compiles and tests the extension in a panel, increases the version in `version.yaml`, and publishes a release. Set `run: false` there to push without a release.
