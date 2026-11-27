# Freelance Timesheet

A one-page timesheet: clock in and out, add time by hand, see hours and their value in pounds and rands for today, this week and this month, export a CSV, and download an invoice PDF.

## Seeing it

Open https://sofia-spiritz.github.io/timesheet/ (hosted on GitHub Pages from the `main` branch) and sign in. The page is public, but the data is not: it sits in the Sofia & Spiritz Supabase project, and only the signed-in owner can read or change it.

## What is in this folder

| File | What it is |
|---|---|
| `index.html` | The page: layout and styles |
| `app.js` | How the page works: clock, entries, totals, CSV, invoice PDF, sign-in |
| `config.js` | The address and public key of the Supabase project. The public key is safe to share; the secret key never goes in this folder |
| `supabase/timesheet.sql` | The database tables and security rules. Safe to re-run |
| `supabase/seeds/*_private_*.sql` | The owner's email and the hours carried over from the earlier page. Kept on the PC only, never committed |

## Where the data lives

Four tables in the Supabase project, all with row level security on:

- `timesheet_entries`: one row per piece of logged time. Each row keeps the hourly rate and the exchange rate it was logged at, so a later rate change never rewrites past work.
- `timesheet_settings`: the current hourly rate, the current rands-per-pound rate, and the invoice details.
- `timesheet_timer`: the running clock, while clocked in.
- `timesheet_owners`: who may use the timesheet. Only someone on this list can read or write, and only their own rows. Nobody can add themselves from the web page.

To apply the tables and rules, signed in to the Sofia & Spiritz account in the Supabase command-line tool:

    supabase db query --remote=<project ref> -f supabase/timesheet.sql

This database's migration history belongs to the `pl-planner` repo, so this file is run directly instead of being pushed as a migration.

## Exchange rate

When the page is opened and the saved rands-per-pound rate is from an earlier day, the page fetches the day's mid-market rate from a free public source and saves it. A rate typed by hand stays for the rest of that day. Entries already logged are never changed.

## Changing the page

Edit the files, commit, and push to `main`. GitHub Pages republishes within a minute or two.
