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

Everything is stored in IndexedDB (database `little-things`) on the device:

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

The Week page reminds you to back up when the last backup is more than 14 days old.

## Development

No build step. Serve the folder over HTTP and open it:

```sh
python -m http.server 8000
```

Files: `index.html`, `styles.css`, `app.js` (UI and logic), `db.js` (IndexedDB), `sw.js` (offline cache), `manifest.webmanifest`, `icons/`. The service worker serves cached files first and refreshes them in the background, so a deploy shows up on the second launch. Bump `VERSION` in `sw.js` when the file list changes.
