# Freelance Timesheet: notes for an assistant picking this up

This repo is PUBLIC (GitHub Pages on a free account needs that). Never commit hours, earnings, rates, email addresses, passwords or any key other than the Supabase publishable key. Personal figures and the owner's details live in `AGENTS.private.md` and `supabase/seeds/*_private_*.sql`, which are git-ignored and exist only on the owner's computers. If `AGENTS.private.md` is present next to this file, read it too.

## What it is and who it is for

A one-page timesheet for one freelancer who bills one client in pounds sterling and lives in South Africa. He clocks time, describes the work, sees what it is worth in pounds and rands, and downloads an invoice PDF. He is the only user. He wants to open it from more than one computer, so nothing may depend on a particular machine or on any desktop assistant app.

Live page: https://sofia-spiritz.github.io/timesheet/

## Features and the decisions behind them

- **Rate panel.** An hourly rate in GBP and a "rands per £1" exchange rate, with the rands-per-hour figure shown. Saved per user in `timesheet_settings`.
- **Each entry keeps its own rates.** Every entry stores the `gbp_rate` and `fx` it was logged at. Changing the current rates never rewrites past entries. A single entry's rates can be changed by editing that entry. Do not "fix" this by recalculating old entries.
- **The page fetches the daily exchange rate itself.** When the page opens and the saved rate is from an earlier local day, it fetches a mid-market GBP to ZAR rate from a public source, saves it, and shows the source and time. Sources are tried in order (see `FX_SOURCES` in `app.js`). If all fail, the last saved rate stays in use and the page says so. A rate typed by hand is kept for the rest of that day; the next day's automatic fetch replaces it. There is also a "Get the latest rate" button. This was chosen over a scheduled job so that nothing outside the page is needed.
- **Clock.** Clock in, clock out and save, or discard (two clicks to confirm). The running clock is stored in `timesheet_timer`, so it survives a reload and shows on another device. Project and description typed while the clock runs are saved with it. Clocking out writes an entry with `source = 'clock'`, minimum 1 minute.
- **Add time by hand.** Date, start, end, project, description, and the two rates (prefilled with the current ones). An end time at or before the start means the next day. Entries can be edited and deleted (delete needs two clicks). `source = 'manual'`.
- **Totals.** Today, this week (Monday to Sunday) and this month: hours, pounds, rands.
- **Time log.** Filter by month or all time, and by project. Footer total, and "Hours by project" bars when more than one project is shown.
- **CSV export** of the entries currently shown, with a byte-order mark so Excel reads it as UTF-8.
- **Invoice.** Bills the entries currently shown in the log. Invoice lines and the amount due are in pounds. The total also shows the rand equivalent using the exchange rate saved on each billed entry. Lines are one per week by default (also per entry or per project), and under each weekly or project line the tasks done are listed with date and hours. Each line's amount is the sum of per-entry amounts rounded to pence. There is deliberately NO payment-details field: the owner asked for it to be removed, so do not add it back. Sender, client, addresses and notes are saved in `timesheet_settings`. The invoice number increments by itself after each PDF download (`INV-MK006` becomes `INV-MK007`, keeping zero padding). The PDF is built in the browser with jsPDF.
- **Downloads** are ordinary browser downloads (Blob plus a temporary link).

## Files

| File | What it is |
|---|---|
| `index.html` | Markup and all styles. Light and dark follow the system setting |
| `app.js` | All behaviour, one plain script, no build step, no framework |
| `config.js` | Supabase project address and publishable key. Safe to be public |
| `supabase/timesheet.sql` | Tables, rights and row level security. Safe to re-run |
| `supabase/seeds/*_private_*.sql` | Git-ignored. The owner's email (owner list) and the migrated hours |
| `AGENTS.private.md` | Git-ignored. The owner's details and the migrated figures |
| `README.md` | Short plain-language description |

Libraries are loaded from CDNs with pinned versions: jsPDF 2.5.1 and supabase-js 2.45.4.

In `app.js`, the `store` object and the `load*` functions are the only places that talk to Supabase. After every write the affected table is read again, and a realtime channel plus a reload when the tab becomes visible keep other tabs and devices in step.

## Database (Supabase)

The tables live in a Supabase project that is shared with another site of the same owner, so every table here is prefixed `timesheet_`.

- `timesheet_entries`: `id`, `user_id`, `work_date`, `start_time` and `end_time` as `HH:MM` text, `minutes`, `project`, `description`, `gbp_rate`, `fx`, `source` (`clock` or `manual`), `created_at`, `legacy_id` (the id in the old page, for migrated rows).
- `timesheet_settings`: one row per user. `gbp_rate`, `fx`, `fx_source`, `fx_updated_at`, `inv_number`, `inv_from`, `inv_from_details`, `inv_client`, `inv_client_details`, `inv_notes`, `updated_at`.
- `timesheet_timer`: one row per user while clocked in. `started_at`, `project`, `description`.
- `timesheet_owners`: the list of user ids allowed to use the timesheet.

Security:

- Row level security is on for all four tables. The `anon` role has no rights at all.
- A signed-in user can read and write only rows where `user_id` is their own id AND their id is in `timesheet_owners`. They can see only their own row in `timesheet_owners` and cannot insert into it. So an account created by a stranger gets nothing.
- Adding an owner is done by the project owner with SQL (see the private seed file), never from the page.
- Only the publishable key is in this repo. Never add a secret or service-role key, and never store a password anywhere.

Schema changes: edit `supabase/timesheet.sql` so it stays re-runnable, then apply it with the Supabase command-line tool signed in to the owner's Supabase account:

    supabase db query --remote=<project ref> --yes -f supabase/timesheet.sql

The project ref is the first part of `SUPABASE_URL` in `config.js`. Do NOT use `supabase db push` from this repo: the project's migration history belongs to the other site's repo and must not be disturbed.

## Sign-in

Supabase Auth, email and password, on the page's own sign-in card. The page never signs anyone up. The owner already has an account and types his own password; an assistant must never type, ask for, or store it. The session is kept by supabase-js in the browser's local storage. Because the owner's other site is on the same `github.io` origin and the same Supabase project, signing in or out on one does the same on the other in that browser.

## Deploying

GitHub Pages serves the `main` branch from the repo root. Commit and push to `main`; the site updates within a minute or two. There is no build step. Commits use the GitHub no-reply address of the account because the repo is public; keep it that way.

## Testing

- Serve the folder with any static file server and open it. Without signing in you see only the sign-in card.
- Real data needs the owner signed in. To exercise the logic without that, load the page with a small stand-in for `window.supabase.createClient` (in-memory tables, a fake session) in place of the supabase-js script. Check: clock in, edit the text, clock out; clock in and discard; add, edit and delete a manual entry; save a rate and confirm old entries keep theirs; CSV; invoice PDF and the number increment; sign out.
- When testing on the live page, use obviously named test rows, delete them afterwards, and put the invoice number back.
- Security checks worth repeating after any policy change: a request with only the publishable key gets a permission error on every table; a signed-in user who is not in `timesheet_owners` reads zero rows and cannot insert, update or delete.

## Where the data came from

The timesheet started as a page inside claude.ai that kept its data in that page's own store. On 2026-11-27 everything in it was copied here: all time entries (dates, times, minutes, project, description, both rates, source and created time, unchanged), the current hourly rate and exchange rate, the invoice details and next invoice number. There was no running clock at the time. Counts and totals were checked and matched; the figures are in `AGENTS.private.md`. The old page is kept only as a backup and should not be used or written to. The owner also holds a separate export of that data outside this repo; never commit it.

## Still open

- Confirm that "Download invoice PDF" saves a file in the owner's browser with a real click. The PDF was verified as valid in the page, but during scripted testing the file was not seen arriving in the downloads folder (the browser probably held back a second scripted download).
- The Supabase project still allows new sign-ups. It is harmless for this page, but the owner should turn off "Allow new users to sign up" under Authentication in the Supabase dashboard.
- There is no "forgot password" or email-link sign-in on the page. Adding one needs this site's address added to the allowed redirect addresses in Supabase Auth.
- The exchange rate comes from free public feeds. If the owner wants a specific provider's rate, change `FX_SOURCES`.
