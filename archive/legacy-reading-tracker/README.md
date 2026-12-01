# Archived legacy reading-tracker source

This folder preserves the complete app source from before retirement of the old reading-tracker interface.

- `app-before-tracker-retirement.html` is an exact snapshot of `Between_the_Pages_Launch_Ready/app/index.html` at the time of archiving.
- The snapshot includes the old reading dashboard, reading log/progress controls, annual reading challenge, Year in Review, and associated helper functions.
- It is retained for recovery/reference only. Do not deploy this archived copy as the live app.
- No Supabase tables, user records, book entries, reviews, ARC records, or backups have been deleted or modified by this archive.

## Identified legacy areas

The snapshot contains the legacy `home()`, `readingPage()`, `challengePage()`, `saveChallenge()`, `openLog()`, `yearReviewPage()`, and reading-progress rendering/helpers.

These functions are still referenced by the current page router in the source snapshot. They must be disconnected from navigation and rendering before any of them can safely be removed from the active app. Shared book/review helpers must remain until their dependencies are checked.
