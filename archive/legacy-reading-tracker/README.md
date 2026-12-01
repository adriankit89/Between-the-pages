# Archived legacy reading-tracker and discovery source

This folder preserves the complete app source from before the legacy-feature retirement review.

- `app-before-tracker-retirement.html` is an exact snapshot of `Between_the_Pages_Launch_Ready/app/index.html` at the time of archiving.
- The snapshot includes the old reading dashboard, reading log/progress controls, annual reading challenge, Year in Review, Book Watch, followed-author discovery, and associated helper functions.
- It is retained for recovery/reference only. Do not deploy this archived copy as the live app.
- No Supabase tables, user records, book entries, reviews, ARC records, or backups have been deleted or modified by this archive.

## Identified legacy areas

The snapshot contains the legacy `home()`, `readingPage()`, `challengePage()`, `saveChallenge()`, `openLog()`, `yearReviewPage()`, and reading-progress rendering/helpers.

It also contains the old Book Watch and Discover area: manually watched books, publication-date review reminders, followed authors, and Open Library release lookups.

## Current-app safety notes

The active app source defines the ARC renderer (`arcRender`) and then assigns it to `render`, replacing the earlier legacy router for the live app. The current primary navigation is Home, My ARCs, Reviews, and Settings. The ARC inbox uses its own ARC deadline and review workflow.

The legacy functions remain in the active source for now. This is intentional during the safety review: some book, review, import, settings, and backup helpers are shared, and saved legacy fields remain part of the existing data/backup format. Do not remove shared helpers or stored fields until each dependency and migration path is verified.

No production source was changed as part of this archive inventory update.
