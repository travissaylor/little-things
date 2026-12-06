# Little Things

A home-screen web app that replaces a paper notebook tracker: one page per week (Mon–Sun), a grid of daily check-offs, a few weekly check-offs, and a short note per day.

Live: https://travissaylor.github.io/little-things/

## Using it

- **Week**: opens on the current week with today highlighted. One tap checks or unchecks a box. Use ‹ › or swipe sideways to move between weeks. The pencil adds a note to a day.
- **History**: one row per week, one column per item. Daily cells count the days done (shaded by rate); weekly cells show ✓. The last row is the completion rate.
- **Settings**: add, rename, reorder (↑ ↓), retire or restore items, plus backup, export and restore.

### Add to the iPhone Home Screen

1. Open the live URL in **Safari**.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open it from the Home Screen icon. It runs full screen and works offline.

## Items and history

Each item has a short **label** (1–3 characters, such as `M`), a **name**, a **first week** and an optional **last week**. A week shows an item when the week falls between those two, or when the item has a check in that week. So:

- Adding an item starts it this week; past weeks are unchanged.
- **Retire** sets the last week, so the item disappears from later weeks but stays in older ones and in the data. **Restore** clears it.
- Renaming changes the label everywhere; checks stay attached to the item's id.
- **Delete** is only offered for items with no checks. It hides the item but keeps a tombstone record.

The default items match the notebook: daily Movement, Supplements, Calendar, Plants and weekly Exercise, Groceries from Aug 3, 2026, with Laundry and Mow lawn from Aug 10.

## Data model

Everything is stored in IndexedDB (database `little-things`) on the device, and optionally synced to GitHub (see below):

| Store | Key | Record |
|---|---|---|
| `items` | `id` | `kind` (`daily`/`weekly`), `label`, `name`, `order`, `firstWeek`, `lastWeek`, `deleted`, `createdAt`, `updatedAt` |
| `marks` | `key` = `d:<date>:<itemId>` or `w:<weekStart>:<itemId>` | `kind`, `period` (date or week start), `itemId`, `done`, `checkedAt`, `updatedAt` |
| `notes` | `date` | `text`, `updatedAt` |
| `events` | `id` | Append-only log of every change: `ts`, `type` (`mark`, `note`, `item`) and the new values |
| `meta` | `key` | Small settings such as `lastBackupAt` |

Dates are local `YYYY-MM-DD`; weeks are identified by their Monday. Timestamps are ISO 8601 UTC. Unchecking keeps the mark with `done: false`, and the event log keeps every check and uncheck with its time.

## Export and backup

From **Settings**. On iPhone each button opens the share sheet; choose **Save to Files** (for example iCloud Drive).

- **Checks CSV**: one row per day × item and per week × item, for every item shown in each week from the first tracked week through today. Unchecked cells are included with `done = 0`.

  `kind,week_start,date,weekday,item_id,item_label,item_name,done,checked_at`

  Weekly rows leave `date` and `weekday` empty.
- **Notes CSV**: `date,week_start,weekday,note,updated_at`
- **Back up (JSON)**: one file with the same tidy rows (`daily`, `weekly`, `notes`) plus `raw` copies of all stores (`items`, `marks`, `notes`, `events`).
- **Restore from JSON**: merges a backup into the device. Records are matched by id or key and the newer `updatedAt` wins, so restoring twice, or restoring an older file, never loses newer data.

Without sync, the Week page reminds you to back up when the last backup is more than 14 days old.

## Sync to a private GitHub repo

Optional, set up once per device under **Settings → Sync**. The app keeps one file, `little-things.json`, in a private repo (default `travissaylor/little-things-data`). The file has the same `raw` format as a JSON backup.

A sync pulls the file, merges it with the same newest-`updatedAt`-wins rule as restore, and pushes only if this device has something the file lacks. It runs on open, when the app comes back to the foreground, when the network returns, 8 seconds after a change, and when you leave the app. If two devices write at once, GitHub rejects the stale write and the app pulls, merges and retries.

To set it up, create a **fine-grained personal access token** at <https://github.com/settings/personal-access-tokens/new>:

- **Repository access**: Only select repositories → `little-things-data`.
- **Permissions**: Repository permissions → **Contents: Read and write**.
- **Expiration**: as long as you like. When it expires, sync shows an error on the Week page; paste a new token.

Paste it into **Settings → Sync** and tap **Connect**. The token is stored only in the app's storage on that device and sent only to `api.github.com`. The app refuses public repos.

If iOS clears the app's storage, open the app, paste the token again, and sync brings everything back. The default items have fixed ids, so a re-seeded device merges with its old data instead of duplicating items.

## Development

No build step. Serve the folder over HTTP and open it:

```sh
python -m http.server 8000
```

Files: `index.html`, `styles.css`, `app.js` (UI and logic), `db.js` (IndexedDB), `sync.js` (GitHub sync), `sw.js` (offline cache), `manifest.webmanifest`, `icons/`. The service worker serves cached files first and refreshes them in the background, so a deploy shows up on the second launch. Bump `VERSION` in `sw.js` when the file list changes.
