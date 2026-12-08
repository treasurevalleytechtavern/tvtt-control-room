# Research Workbench

Open **Research Workbench** in the platform administrator sidebar. The configuration uses Control Room's field metadata, checked against the December 5 live-audit TVTT Core Data Dictionary. Junction-backed fields use `artist_genres`, `event_artists`, `event_promoters`, `event_genres` and `ticket_links`. Profile assets carry credit and usage evidence as separate values.

## Run an assignment

1. Choose Artists, Venues, Events, Promoters, or Genres, a research mode, the fields and a batch size. The client filter scopes existing records by Core ownership. Genres are shared.
2. Leave the record list blank to find published existing records with gaps or to verify published records. A supplied list can mix new and existing records. For an unpublished record, enter its Core ID followed by `|` and a public search name, or use its exact name followed by `|` and a public clue. Include a city or date when needed to distinguish same-name entries.
3. Prepare the packet and inspect **Preview outbound JSON**. Download the research packet for ChatGPT. Save the assignment to the shared queue when available, or download the private workbench file to resume later. The private file contains Core identifiers, assignment-time values, and review evidence and should stay with TVTT reviewers.
4. Import the results JSON and scan the field names and proposed values. Check **Approve** or choose **Reject** on each row. Use **Approve missing fields** to accept found values for empty fields on the current record. Existing values, relationships, media, and unresolved findings can be reviewed individually. Open **Details** for the full value, sources, corrections, and Core match choices.
5. Choose **Apply approved changes** to save approved fields and resolved links for the entire assignment. Confirm once, then check **Last application** for any records that need attention. The workbench saves the decisions and result log to the shared queue when available. A field changed in Core since review began is held for review. Edits to live records can appear on connected sites. New events start private, and new registry profiles start unlisted. Research ticket URLs start private. Media and uncertain matches remain in evidence review.
6. To prepare public references, approve individual URLs under an approved finding and download **Approved references**. The export is limited to existing records visible in a public view when the assignment was created. It includes the Core record ID, field, source title, URL and access date. A future site integration should recheck current visibility at publication time.

## Update or archive a review

- Use **Upload updated JSON** on the review screen for a new results file from the same packet. Findings that changed go back to pending. Decisions for identical findings carry forward, and **Download private review history** includes the previous imports and decisions.
- Use **Start another assignment** when the record list or requested fields change. Open that assignment before uploading its results.
- Use **Archive review** to close an assignment and retain its history. Reopen a saved review under **Shared assignments** with **Archived only** checked. Unsaved assignments can be preserved with **Download private workbench file**.

## Resolve an event lineup

Open **Review lineup** on the Performers finding. Choose a Core artist for each entry, or use **Add artist to Core** to save a named performer as an unlisted artist. Saving checks the live catalog for matches and selects a newly created artist for the lineup. Use **Skip this performer** for an entry you cannot identify. Then choose **Save and approve** and apply the approved changes to save the event and its lineup.

## Resolve an event venue

Open **Review venue** on the Venue finding. Search the Core list by venue name, or choose **Add venue to Core** to create an unlisted venue. The imported venue name is prefilled when available. Add the address, city, and region if verified. **Save venue** checks the live catalog for matches and selects a newly created venue for this event. It is also available for the next event. Choose **Save and approve** and apply the approved changes to save the venue with the show.

## Review artist genres

Choose **Artist genre classification** as the research workflow. The missing mode finds existing Core artists with no primary, no secondary tags, or both. It includes artists with a public identity on Scene or in the public Core registry. An explicit artist list or the unpublished-artist option also supports research on existing records with names you can share. Review **Artist genre gaps in this packet** before downloading it.

The packet requests one sourced primary genre and every distinct, reliably supported secondary genre. A missing secondary tag is a prompt to research, and some artists may have one defensible label. Import the results and review one artist at a time.

Core matches are refreshed before each record. Confirm the role and, for any new or incomplete genre, approve its description and select a parent or explicitly confirm it is a root. **Save genres and next** saves the classification before opening the next artist, so newly created genres can be reused. A previous primary stays linked as secondary when you choose a replacement.

If a parent is missing, review it under **Save missing parents first**, or choose **Add parent genre** beside the child's parent picker. Save the broadest missing parent first. Each save refreshes Core matches and selects the saved parent for its dependent genre. Saving a parent adds it to the catalog. Artist tagging is a separate decision in the artist review.

Use **Genre catalog cleanup** to find and complete existing genres with missing descriptions or hierarchy. The [genre review SQL](supabase/proposals/006_genre_review.sql) adds an explicit root marker and an administrator-only transaction for saving taxonomy and artist links together. Preview and packet exchange are available before the SQL is installed. Existing tasks and old research packets retain their original format.

## Staged database changes

The workbench can run with private files immediately. The [shared queue SQL proposal](supabase/proposals/005_research_workbench.sql) adds an administrator-only append-only revision store, a latest-revision view, and a transactional save RPC. Apply it in staging first. Validate denial for anonymous and client users, shared visibility across administrators, retry handling, stale revisions, and immutable imported evidence. The proposal does not change canonical records or publication policies.

The live dictionary shows `sources` and `verification_records` already exist. Verification requires exactly one event, artist, venue, promoter or tour parent and currently has no genre parent. The current workbench retains verification and attribution in its private snapshots. A subsequent transaction can promote selected evidence to those existing tables after a Core record is saved. That step needs a genre relationship decision and a durable link from the reviewed revision to its applied Core record, including newly created records. It should preserve the original private evidence and use the existing source and verification types.

For hosted Sources & References, add an explicit approved-public citation mapping to the applicable Core record and gate it with each destination's existing visibility rules. Expose only the citation fields sites need. Keep source notes, observed values, media permission evidence and review history private.

Additional providers can produce the same versioned results envelope against an assignment. Its provider label is stored alongside the findings. The current workflow uses file exchange.
