# Public release and hosting

Repository visibility controls access to the source, Git history and GitHub Actions records. TVTT Core controls access to events, clients, files, and administrator operations. [GitHub visibility changes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

## Build the static site

In a clean checkout, set `TVTT_SUPABASE_URL` and `TVTT_SUPABASE_PUBLISHABLE_KEY` in the hosting build environment and run:

```powershell
python serve.py --build-static
```

Publish only `dist/` on the static host. The build uses the same app files and verified SDK as the local server. It writes a browser `config.json` with the project URL and publishable key. If imported media needs additional public origins, set `TVTT_PUBLIC_ASSET_BASE_URLS` to a JSON mapping of client slugs to HTTPS origins. That mapping is public. Test a clean build with staging values before setting the production project. The build refuses to reuse an existing `dist/` directory.

Supabase secret or service-role keys, database credentials, Resend API keys, and deployment tokens belong in the applicable provider or server-side secret store. The current browser app has no Resend integration. Never place a server credential in static configuration, a frontend build variable, a command printed by a workflow, or a client export. [Supabase API key types](https://supabase.com/docs/guides/api/api-keys) · [Resend API key management](https://resend.com/docs/dashboard/api-keys/introduction)

## Deploy to GitHub Pages

Set the Pages publishing source to **GitHub Actions**. Add `TVTT_SUPABASE_URL` and `TVTT_SUPABASE_PUBLISHABLE_KEY` as repository Actions variables, plus `TVTT_PUBLIC_ASSET_BASE_URLS` if needed. The Pages workflow runs the static build on pushes to `main` and publishes its `dist/` artifact. You can also run it from the Actions tab. The browser SDK and `config.json` are generated during the build. [GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Configure the hosting origin

- Configure the static host for `app.treasurevalleytechtavern.com` with HTTPS and an HTTP-to-HTTPS redirect. Serve `.mjs` as JavaScript and `.json` as JSON. Disable caching on `index.html` and `config.json`.
- Configure the host to send `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a Content Security Policy with `frame-ancestors 'none'`. Preserve the existing HTML policy for scripts, styles, images and Supabase requests. Enable HSTS for this host after verifying HTTPS.
- The app currently uses Supabase email/password sign-in for provisioned platform administrators. Disable public signup for an administrator-only Auth project. Confirm whether another app shares this project before changing that setting. Review leaked-password protection and the administrator recovery process. [Supabase password security](https://supabase.com/docs/guides/auth/password-security)
- Set the Auth Site URL to `https://app.treasurevalleytechtavern.com` when the production origin is ready. Use exact allowlisted redirect URLs for supported staging and recovery or invitation flows. The current app ignores auth URL fragments and has no recovery handler, so verify an administrator recovery process before relying on links to this origin. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

## Verify before launch

1. Test signed-out access, an ordinary authenticated account and an administrator in staging. Confirm that server-side RLS and RPC checks protect data regardless of what the UI shows. Keep organization-scoped client access a separate release gate.
2. Confirm that the owner-run public views expose only the intended content. Review public event descriptions, ticket notes, contact fields and media paths. Test private uploads, expired signed URLs and anonymous and non-admin access to private Storage. An object in the public bucket can be fetched by URL regardless of an announcement or publication date. [Supabase Storage access models](https://supabase.com/docs/guides/storage/buckets/fundamentals)
3. Check the installed event save migration against a staging copy. Run the role, rollback and replay checks in the functional audit.
4. Check Git history, all refs, pull requests, releases, Actions logs and artifacts for sensitive data before public visibility. If a secret is found, revoke or rotate it first, then coordinate cleanup from Git history, logs, caches, and any other copies before changing visibility. [GitHub sensitive data removal](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
