# TVTT Control Room

Centralized music and venue management platform powered by TVTT Core. Event management, artist registries, promotional tools, media management and multi-website publishing.

The first build is a local, read-only workspace for the existing TVTT Core administrator. The original `tvtt-show-manager.html` and its workbook and JSON workflows remain available beside it.

## Start locally

On a fresh clone, copy `config.example.json` to `config.local.json` and fill in the project URL (`https://<project-ref>.supabase.co`) and browser publishable key from TVTT Core. The config is ignored by Git and readable by the local browser. Use a key beginning with `sb_publishable_`.

On Windows, double-click `Start Control Room.cmd`. It uses the bundled Codex Python runtime when present and otherwise uses an installed Python 3. You can also open a terminal in this folder and run the server yourself.

```powershell
python serve.py
```

Open [TVTT Control Room on localhost](http://127.0.0.1:46119/) and sign in with your TVTT Core project administrator email and password. These credentials belong to the project's Supabase Auth user. Sign out at the top right when finished. Stop the server with Ctrl+C. Keep the app served over HTTP locally so its JavaScript modules can load.

On first run, the server downloads the pinned Supabase browser SDK and verifies its SHA-256 checksum before saving it locally. Later starts use the verified local copy. The server listens only on loopback and serves only the application files. The browser SDK is licensed under MIT. [SDK license](vendor/LICENSE)

The app sends Auth and read requests to TVTT Core and uses browser local storage for its Supabase session. Workspace data is held in memory and cleared on sign-out.

## What to test

1. Sign in and open a dashboard queue. Select a record to inspect its lineup, tickets, linked media and publication destinations.
2. Switch clients and confirm an event appears for its owner and any client whose website has a publication row. Check that artists, venues and promoters are still shared.
3. Compare global approval and website approval in Publishing. These are separate database fields.
4. Search Events by artist, venue or tour. Try a status filter and toggle past events.
5. Sign out and check that the sign-in screen returns.

Pending media is derived from linked asset statuses and open missing-asset tasks. The missing-ticket queue looks for usable public URLs on paid or ticketed events, with exemptions for free shows, door sales, or concluded sales. Client selection organizes the administrator's workspace. Database authorization is enforced by TVTT Core.

Keep client imports, exports, private media and database snapshots outside the repository or under ignored directories. Put reviewed schema-only SQL under `supabase/migrations/` and keep import and seed data out of that directory. Git ignore rules match filenames and paths, so review SQL contents before staging a migration.

See the [implementation plan and feature parity checklist](IMPLEMENTATION.md) for the migration roadmap and [database proposals](DATABASE-PROPOSALS.md) for unexecuted SQL. Supabase documents [password sign-in](https://supabase.com/docs/reference/javascript/auth-signinwithpassword), [session events](https://supabase.com/docs/reference/javascript/auth-onauthstatechange) and [ordered pagination](https://supabase.com/docs/reference/javascript/range).
