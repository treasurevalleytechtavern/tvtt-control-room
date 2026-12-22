> For current installations, use [Artist publishing](ARTIST-PUBLISHING.md). The instructions below describe the original Oathbound-only setup.

# Oathbound publishing in Control Room

## One-time setup

Run [the publishing migration](supabase/migrations/20261222000100_oathbound_publishing.sql) in the existing TVTT project SQL Editor as owner. It expects the existing Oathbound music tables, active organization and platform administrator helper. Public uploads reuse the campaign bucket and its existing administrator policy. Three true values in the final row confirm that the functions are installed and anonymous users cannot execute the editor.

The migration preserves the catalog and schedule. Blank site preferences leave the public defaults in place. Only platform administrators can use the new editor. Select Oathbound or All clients, then refresh. Other clients are excluded in the interface and in PostgreSQL.

## Releases

- Open Music and choose Edit beside an existing release or New release. Keep the permanent three-digit number. Use a unique lowercase page name such as until-its-gone. A new release starts disabled.
- Release stores cover, format, credits, notes and platform links. An uploaded file is immediately public by URL, including on disabled releases. Keep embargoed art out of public storage. Existing /assets/ cover paths work without uploading again.
- Tracks controls order, durations, listening links, lyrics and song notes. Videos accepts a YouTube URL or ID per track and an optional premiere. A track moves with its video.
- Publishing accepts browser-local times. An enabled teaser with no dates stays unlisted. The number is guessable. Only enter public-safe copy. Announcement opens the numbered page to the catalog and can include a pre-save and premiered videos. The release date opens the named URL and all track details. A later video premiere still applies.
- Preview shows unsaved release content in each stage. The date simulation controls video visibility. Video links replace embedded players in the editor. Dates on the public pages use Pacific time.
- Save commits the whole release together. Disable publication and save to withdraw it. If a conflict occurs, copy your edits, close the dialog, refresh the list and reapply them. Another administrator may have saved newer data.

## Website settings

Open Websites → Edit both sites. Tour and Music have independent ordered header and footer links, logo, background and accent. Copy footer links when desired. Shared footer controls copyright, tagline and Powered by credit. Clearing the credit name hides it. Use complete HTTPS links. Active tour campaigns override the default branding. Keep managing events and tickets in Events and campaigns in Tours.

The sites read saved settings and music on each new page load. GitHub Pages also refreshes physical release paths and search metadata from the public catalog on the music repository schedule. New slugs may use the 404 fallback until that build completes. The next three sequential numbers are reserved without listing private releases. The public Git history can retain previously published metadata.

## Verification

Use Node 22+ with @electric-sql/pglite installed. Set MUSIC_SCHEMA to the music repository's music.sql path if the two repositories are not siblings. Run node tests/oathbound.test.mjs. It uses a disposable database with simulated admin roles and never writes to the TVTT project.
