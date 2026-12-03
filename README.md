# TVTT Control Room

Centralized music and venue management platform powered by TVTT Core. Event management, artist registries, promotional tools, media management and multi-website publishing.

Control Room gives TVTT Core platform administrators an operations workspace and gives members a workspace for each assigned organization. The original `tvtt-show-manager.html` and its workbook and JSON workflows remain available beside it.

## Start locally

On a fresh clone, copy `config.example.json` to `config.local.json` and fill in the project URL (`https://<project-ref>.supabase.co`) and browser publishable key from TVTT Core. Git ignores the file. The loopback server sends only the browser configuration fields to the app. Use a key beginning with `sb_publishable_`.

On Windows, double-click `Start Control Room.cmd`. It uses the bundled Codex Python runtime when present and otherwise uses an installed Python 3. You can also open a terminal in this folder and run the server yourself.

```powershell
python serve.py
```

Open [TVTT Control Room on localhost](http://127.0.0.1:46119/) and sign in with your TVTT Core Supabase Auth email and password. The launcher starts the server that the sign-in page needs. Sign out from the account menu when finished. Stop the server with Ctrl+C.

On first run, the server downloads the pinned Supabase browser SDK and verifies its SHA-256 checksum before saving it locally. Later starts use the verified local copy. The server listens only on loopback and serves only the application files. The browser SDK is licensed under MIT. [SDK license](vendor/LICENSE)

The app sends Auth and administrator-authorized record requests to TVTT Core and uses browser local storage for its Supabase session. Workspace data is held in memory and cleared on sign-out.

## Invite users and recover accounts

Issue invitations from the TVTT Core Supabase dashboard. New users can accept the invitation, set a password, and sign in from the Control Room homepage. Use **Forgot your password?** on the homepage to request a reset. See the [account onboarding guide](AUTHENTICATION.md) for email templates, dashboard settings, and release checks.

Existing users can request **Email me a sign-in link** from the homepage. Open **My Account** from the signed-in header menu to update personal account details and view assigned memberships. See the [My Account and passwordless sign-in setup](AUTHENTICATION.md#my-account-and-passwordless-sign-in) for the required migration and templates.

## Use it from another computer

Someone with access to the GitHub repository can clone it or download the source ZIP, configure the project URL and publishable key, and run a local copy. Each person signs in with their own TVTT Core account. The operations workspace requires platform administrator access. An organization landing page requires an active membership in an active organization.

## Prepare a hosted build

See the [public release and hosting guide](PUBLIC-RELEASE.md) for the static build, custom domain, Auth settings, and staging checks.

## Assign an organization membership

Platform administrators can open **Access Management**, choose an organization, and paste the user's UUID from **Authentication → Users** in the TVTT Core Supabase dashboard. Look up the membership, choose a role and status, and save. The account must already exist in Supabase Auth. Set an existing membership to **Inactive** to revoke organization access. If someone else changed the membership, look it up again before saving.

Apply the [membership editor migration](supabase/migrations/20261201000100_control_room_membership_editor.sql) as the `postgres` role in the TVTT Core SQL Editor before publishing this version. It adds the audited save function and uses existing organization and membership policies. Apply the [organization access migration](supabase/migrations/20261201000000_control_room_organization_access.sql) in environments that lack the client landing page endpoint. This workflow uses the browser publishable key and the administrator's signed-in session.

## Client submissions and website approval

- **Contributors** can start an event, save incomplete drafts, edit their own drafts, add artwork, request missing directory entries and submit for review. A submission needs an event name and show date.
- New submissions use the selected organization as the client. A venue organization’s venue is preselected when it can be identified. An artist organization’s artist is added first in the lineup. When several owned records match and no single record has the organization’s name, the submitter chooses the right one.
- **Editors** can also propose changes to existing events and review submitted work. **Apply to TVTT Core** saves the accepted change when the event has no website approval. Changes affecting already approved events require an Owner or TVTT administrator.
- **Owners** can apply and publish to active websites owned by their organization. They can manage organization artwork and grant Editor, Contributor, or Viewer access to existing, confirmed accounts. TVTT still issues Auth invitations and grants Owner and organization administrator access. The legacy organization `admin` role has Owner permissions. Platform administrators review submissions across organizations and handle events that feed multiple organizations’ websites.
- Artists, promoters, and venues open their directory profiles from the event. The record’s owning organization controls profile editing. TVTT platform administrators can edit any profile through the existing record manager.

**Booking status** uses the existing event status, independent of website approval. Unknown admissions and availability use the existing **Unknown** options. The official event or announcement link uses the existing event information URL. Directory requests appear in the submission and create research tasks when submitted. The workflow uses one private submission table for revisions and the existing event, ticket, directory, media, membership, and publication records when applying changes.

The artwork picker accepts JPEG, PNG, WebP, GIF and PDF up to 20 MB, and external image URLs. TVTT-hosted uploads stay in private Storage through review. On approval, the existing website workflow serves JPEG, PNG and WebP artwork as WebP. GIF and PDF copies retain their formats. Owners can open the private upload from the organization artwork library. Detaching artwork removes the event link. External images remain hosted by their original provider. Website consumers can use the additive `external_url` field in `published_event_assets` to display approved external artwork.

Apply the [submissions migration](supabase/migrations/20261202000000_control_room_event_submissions.sql) and then the [linked directory profiles migration](supabase/migrations/20261202000100_control_room_linked_directory_profiles.sql) to staging before deploying the app. They depend on the existing organization, event history and unified editor SQL. The submissions migration retires the prior client save, confirmation, and publishing RPCs. Deploy the database and app changes together. In staging, verify signed Storage reads and uploads with Contributor, Editor and Owner accounts, approve and replace a live poster, and confirm the existing website consumers load the approved feed. Retry interrupted artwork transfers from **Resume approval**. If a canonical event changes during an artwork release, TVTT can decline the stale submission and review the prepared public files before opening a new proposal.

## Manage genres

TVTT platform administrators can open **Genres** under **Shared registries** to edit a genre’s name, slug, description, or parent genre. Choose **None** to clear a parent.

## Artist ordering and tables

Alphabetical artist lists ignore leading standalone **A**, **An**, and **The**, capitalization, and decorative punctuation. Artist names display exactly as entered. Apply the shared comparator after any client or local grouping and keep event billing order as entered. Other TVTT sites can import `compareArtistNames(left, right)` from the versioned public module. [Shared artist sort module](https://app.treasurevalleytechtavern.com/artist-sort-v1.mjs)

Choose a sortable table heading to change the order. Choose it again to reverse the order.

## Edit an event and connect a website

Choose **New event** or **Edit** in Events. Event details, Lineup, and Tickets and admission start open. Expand the other sections to add promoters, descriptions and SEO, media, tours and genres, publishing, and private notes or sources. Add existing artists and venues from the registry or create missing ones inside the draft. **Save event** saves the draft and its links together once the event migration is enabled. Keep the editor open while working on an unsaved draft.

The client selection preselects a sole active linked venue on a new event. Linked venues appear first in the full registry, and associated artists can be added as pending. Venue timezone and age policy are editable defaults. The publishing section suggests destinations based on existing organization and website links. New events start private, new website destinations start in draft, and new ticket links have website visibility off.

TVTT Core has the [event save migration](supabase/proposals/004_unified_event_editor.sql) installed. If you point a local build at a different project without that migration, open **Enable saving complete event drafts** to copy or download the SQL. See the [staging verification and security review](COMPLETENESS-AUDIT.md#unified-event-editor) before applying it. **Check setup** detects the migration while keeping the open draft. While setup is pending, **Save event** can save event details alone.

In **Media and promotional assets**, attach an existing Media record or select JPEG, PNG, WebP, GIF or PDF files. The transaction first creates and attaches private Media records. If a later file transfer fails, retry in the editor or reopen the event and resume beside the pending attachment. Reuse the same Media record across events, and use **View asset** to see which events reference it.

Image attachments display in a 74 × 99 px thumbnail frame. **Copy file link** copies the URL and shows **Open file**. Private Storage links expire after five minutes. Imported paths like `/street-team/kits/flyer.jpg` resolve against the client's website. When the files are hosted on a different origin, set `assetBaseUrls` in `config.local.json`, using the client slug as the key and the HTTPS origin as the value.

For first-time setup, open an event's **Media** tab and choose **Enable attachment removal**. Control Room can copy the [relationship migration](supabase/proposals/001_detach_relationship.sql) and open this project's SQL Editor. Run the SQL there, then return to Control Room and choose **Check setup**. **Remove from event** will appear beside attachments. It removes only that event's link. The original file and Media record remain available for reuse.

The same setup enables **Remove link** in the related-record lists for event, artist, venue and tour media, event lineups, genres, promoters and tours, artist genres, and website artist, venue and promoter targets. Removing a link keeps both records. Ticket links can be marked **Inactive** and website destinations can be marked **Unpublished** through their respective editors.

Use the **New** button or a row's **Edit** action on Events, Artists, Venues, Promoters, Tours, Media, Publishing, or Tasks. **Back to** returns to the list you started from. **Manage records** also covers contacts, notes and verification and lets you work with related records such as lineups. See the [functional completeness audit](COMPLETENESS-AUDIT.md) for field coverage, pending workflows and proposed SQL.

In the event panel, **Lineup** and **Website destinations** have direct add and edit controls. **Notes and tasks** contains shortcuts to create either record with the event linked. **Back to event** returns to the same event.

Website publication uses the existing published views. A site's integration should use `published_events` filtered to its `website_slug` and the related published views for lineups, tickets and media. Global and website approvals and timing control which rows are returned. Once a website is reading those views, an edit to an approved event can appear after the website refreshes its data. The event edit form keeps publication approval separate.

Apply the [Local Support migration](supabase/migrations/20261201001200_event_artist_local_support.sql) before releasing the new lineup role. Website templates can use `published_event_artists.role = 'local_support'` to highlight these artists and continue ordering the lineup by `billing_order`.

## Optimize new image uploads

The event inspector, event editor, and client artwork picker prepare new images in the browser before uploading to Supabase. Check the preview, original and optimized sizes, and selected dimensions before saving. By default the app uploads one file, using the optimized version when it is smaller. It targets 1800 px on the longest edge and 85% WebP quality for photos, keeps the aspect ratio, and never enlarges images. Transparent PNGs use PNG and keep their alpha channel. Smaller transparent images and already-sized WebP images keep their source bytes.

Choose **Preserve original quality** to send the source bytes when an optimized version is offered, for example for fine lettering, print artwork, or embedded credits. Asset credit and alt text fields follow the existing workflow. GIF, animated WebP, animated PNG, and PDF retain their source bytes on upload. Export SVG artwork as a transparent PNG for a managed upload, or use a hosted image URL in the client artwork picker. The separate website approval step still prepares PNG artwork as WebP, so use GIF or animated WebP when animation must carry through website approval. The optimizer runs only for new file selections. Existing Media records and imported links are left as stored.

Adjust `imageUpload.maxDimension` and `imageUpload.webpQuality` in `config.local.json` for a local installation. The hosted build uses the defaults in [`image-upload.mjs`](image-upload.mjs). If a draft transfer fails, retry while the editor stays open. If you reopen it, choose the exact prepared file from **Download optimized file**, or reselect the source using the same browser and optimization settings. The app checks the selected MIME type and byte count against the pending record before completing the upload.

## What to test

1. Sign in and open a dashboard queue. Select a record to inspect its lineup, tickets, linked media and publication destinations.
2. Switch clients and confirm an event appears for its owner and any client whose website has a publication row. Check that artists, venues and promoters are still shared.
3. Compare global approval and website approval in Publishing. These are separate database fields.
4. Search Events by artist, venue or tour. Try a status filter and toggle past events.
5. Sign out and check that the sign-in screen returns.
6. Upload a large JPEG from the event inspector, event editor, and client artwork picker. Compare the displayed preview and sizes with the uploaded file and Media record. Repeat with **Preserve original quality**, a transparent PNG, and an animated GIF. In the client picker, check that alt text and credit save alongside the uploaded artwork. Interrupt a draft upload and retry it.

Pending media is derived from linked asset statuses and open missing-asset tasks. The missing-ticket queue looks for usable public URLs on paid or ticketed events, with exemptions for free shows, door sales, or concluded sales. Client selection organizes the administrator's workspace. Database authorization is enforced by TVTT Core.

Keep client imports, exports, private media and database snapshots outside the repository or under ignored directories. Put reviewed schema-only SQL under `supabase/migrations/` and keep import and seed data out of that directory. Git ignore rules match filenames and paths, so review SQL contents before staging a migration.

See the [implementation plan and feature parity checklist](IMPLEMENTATION.md) for the migration roadmap and [database proposals](DATABASE-PROPOSALS.md) for unexecuted SQL. Supabase documents [password sign-in](https://supabase.com/docs/reference/javascript/auth-signinwithpassword), [session events](https://supabase.com/docs/reference/javascript/auth-onauthstatechange) and [ordered pagination](https://supabase.com/docs/reference/javascript/range).
