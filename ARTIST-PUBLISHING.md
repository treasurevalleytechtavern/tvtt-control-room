# Artist music publishing

## Upgrade the TVTT project once

Use [the multi-artist migration](supabase/migrations/20261222000200_artist_publishing.sql) in the Supabase SQL Editor as project owner. The original Oathbound catalog, campaign and publishing migrations must already be installed. Close any open release editors before running it. The script runs in a transaction and returns site_connected, anonymous_editor_blocked and the number of Oathbound destination records. Expect true, true and the number of existing releases including teasers. Do not re-run old installation scripts afterward.

The migration adds a dedicated Oathbound Music website to the current client if needed, keeps auto-match for events off on that new website, links the existing Oathbound artist, copies releases and tracks once, and preserves the existing public function name. It compares the catalog and numbered and named responses in the transaction. Ambiguous ownership or changed results abort installation. An SQL editor warning may refer to the new save function replacing a release's own destination associations. The installation never deletes original release or track rows. The original tables remain a point-in-time copy, not a second writable catalog. The old writer loses direct browser access. Existing tour campaigns, site preferences, GitHub Pages and DNS stay in place.

Refresh Control Room. Choose Oathbound, open Music and compare 001, 002 and the unlisted 003 with the existing site. Under Websites use Edit both sites for Oathbound's existing tour and music settings. The compatibility editor remains available to platform administrators before migration.

## Connect another artist

Apply [the music artist guard](supabase/migrations/20261222000300_music_artist_eligibility.sql) after the multi-artist migration. Expect music_artist_guard_installed to be true. This enforces the same rule on new database inserts as on the Music screen. Existing releases remain available for editing.

Open Music and choose an artist from the Artist dropdown. Platform admins can start from All clients. Choosing an artist also selects the corresponding client. All music artists shows the current client's catalog. Client members only see their own organization's choices.

Primary artists need a Website artists link to a connected music domain for that client. A lineup appearance, client directory entry, tour website link or featured credit alone grants no release access. Development sites allow drafting. Public visibility still requires an active website, enabled release and approved destination.

1. Select the organization under Client. Create it first if needed. In Artists create or edit the artist and assign that organization. The primary artist owns the release number and page name.
2. In Websites create a dedicated website for the music subdomain, with the same organization and a unique slug. Use Artist for website type and publishing scope. Disable automatic event matching for a music-only site. Keep the site in development until it should serve music.
3. Under Websites choose Connect music site on that record. Enter a hostname such as music.example.com. Link the primary artist. Save, then add more artist links here or in Manage records → Website artists. Each site's navigation, branding, background, copyright, tagline and credit can be edited separately. Use HTTPS addresses. Public media uploads are immediately accessible to anyone with the URL, even before announcement.
4. Download site ZIP, extract it and upload the full contents to the root of the artist's GitHub repository on main. Include .github/workflows/refresh.yml and .nojekyll. Use a clean repository for each hostname. The ZIP contains no private data. In GitHub Pages choose Deploy from a branch, main, / (root), verify the custom domain, then set the DNS provider's CNAME to the GitHub account's Pages hostname. Enable HTTPS when available. Connecting the site in Control Room does not create a GitHub repository or change DNS.
5. Set the website active in Control Room. Run Refresh music pages in GitHub Actions after Pages is enabled. Confirm the domain and the first release. If the hostname changes, update the Pages custom domain and DNS, download a fresh package and update the project's config.js and CNAME. Review any absolute menu links. Routine releases require no GitHub edits.

## Publish a release

- Choose Client → Music → New release. Select the primary artist before choosing the permanent code. The next number is suggested independently per artist. Add optional featured credits from the list or by name. Credits are saved as display names and do not grant access.
- Enter tracks, lyrics, meanings, links, art and videos. Under Publishing, check the suggested destinations. Only linked websites for this organization are eligible. Remove sites you do not want. Each chosen website reserves its URLs. Different artists can each have 001 on separate sites. A shared site requires unique paths.
- Enable publication and select Approved on each destination that may go public. Newly suggested destinations start pending. Pending, rejected and draft destinations stay private. Uncheck Use default release dates for site-specific announcement and release times. The approved sites share release content and video premiere times. A later announcement still blocks earlier video premieres until the announcement.
- Preview a destination and stage before saving. The preview simulates content and dates even when the site is inactive or pending. Publication uses server time. The numbered teaser is unlisted but guessable. Store only safe copy there. Full material and the named URL open on release.
- The public feed changes on the next load. GitHub Actions refreshes physical paths and search metadata about every 30 minutes. A new URL can display via the fallback with HTTP 404 until a build finishes. GitHub may pause scheduled workflows on inactive repositories. Public caches and Git history may retain formerly published metadata.
- To withdraw a single destination change its approval to draft. Disable publication to withdraw all destinations. Removing a Website artists link or deactivating the website also blocks the public feed.

## Access

Platform administrators configure domains, manage client records, upload media and approve publication. Active organization owners and admins can publish within their own client and maintain connected music site settings. The existing combined Oathbound tour and music settings stay platform-admin only. Editors can prepare drafts and request approval. They cannot approve or change a release that already has an approved destination. Viewers and contributors have no music editor access. Members of an organization with multiple artists share that organization's catalog. Use separate client organizations for artists who need private workspaces.

## Testing

Use Node 22+ and @electric-sql/pglite. Set MUSIC_ROOT to the local Oathbound-Music repository and run node tests/artist-publishing.test.mjs. The test uses an in-memory database and mock identities. It never contacts production.
