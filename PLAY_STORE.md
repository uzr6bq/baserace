# Getting BaseRace onto Google Play

BaseRace is built as a PWA, so it can be wrapped as a Trusted Web Activity (TWA) with
PWABuilder (pwabuilder.com) or Bubblewrap without rewriting it.

Ready now: full manifest (id, name, icons 192/512 + maskable, screenshots, categories),
service worker with offline support, and a `.well-known/assetlinks.json` template.

Still to do when you're ready:
1. **Domain for Digital Asset Links.** Android checks `https://<domain>/.well-known/assetlinks.json`
   at the domain root. A project site like `uzr6bq.github.io/baserace/` can't serve that, so either
   use a custom domain (e.g. baserace.app on GitHub Pages) or create a `uzr6bq.github.io` repo that
   hosts the assetlinks file. Without it the app still works but shows a browser URL bar.
2. **Google Play developer account** (one-time US$25) and identity verification.
3. **Package it** with PWABuilder: enter the site URL, choose Android, pick a package name
   (e.g. `app.baserace.twa`). Put the package name and Play App Signing SHA-256 fingerprint
   into `assetlinks.json`.
4. **Privacy policy URL.** Required by Play. The app stores team and kids' first names in Supabase.
   If listed for kids, Play's Families policy applies; a "for parents/coaches" audience is simpler.
5. **Store listing:** use the screenshots in `screenshots/`; a 1024x500 feature graphic is also required.
6. **Testing track:** new personal developer accounts must run a closed test with at least 12 opted-in testers for
   14 days before going to production. Check Play Console for the current requirement.
