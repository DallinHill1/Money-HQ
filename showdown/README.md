# Saturday Showdown

Public URL: https://money-hq-production.up.railway.app/showdown/

Runs inside the existing Node service to fit the account's Railway Free resource limits. The existing Money HQ UI, authentication, Plaid endpoints, database tables and environment variables are unchanged. `server.js` adds one import and one router mount before Money HQ authentication. Saturday Showdown only queries the `showdown` PostgreSQL schema; its accounts, hashed passwords, revocable sessions and picks are separate. It shares the infrastructure and database pool, not Money HQ's account permissions.

## Football data and rules

- ESPN public college football scoreboard provides schedules, rankings, scores and DraftKings spreads. No API key or new paid subscription. This is an undocumented public feed, so availability is not guaranteed; existing schedules/picks survive an outage and the UI shows a delayed-data notice.
- Eight upcoming games per week, prioritizing ranked matchups and always including ESPN team IDs 252 (BYU), 254 (Utah), and 2483 (Oregon). If mandatory games ever exceed eight, the slate expands rather than dropping one. If fewer games exist, all available games are used. Calendar weeks start Monday in America/Denver.
- Postseason bowls and all CFP rounds share one Bowl Season slate, including January games in the original football season. Every postseason game is featured with its event name; there is no eight-game cap. Existing game IDs, picks and frozen spreads survive regrouping. Earlier regular-season and conference championship slates remain accessible. TBD playoff matchups appear immediately and accept picks once both teams are confirmed.
- A slate auto-publishes once and is retained, even as ranks change. Spreads freeze on first import, shared by all players; picks remain open without a line, with no bonus unless a line arrives before kickoff. Live spreads do not replace the original line.
- Both modes pick the outright winner. Straight Up scores one point. Spread Challenge awards one point for every correct winner, plus one bonus for an underdog below +5.5 or two bonus points at +5.5 or above (2 or 3 total). Covering is never required and a losing team earns zero, even if it covers. Missing lines and pick’em winners earn one. Ties, canceled and postponed games score zero. Only provider-confirmed finals are graded. Existing picks and weekly/season boards are recalculated automatically from these rules; no picks are deleted.
- Database time enforces kickoff locks on every write. Public pick reveals are blocked until kickoff. Weekly and season standings are computed from persisted picks and final results.
- The public preview needs no login. Saving picks needs a separate Showdown account (10–128 character password). Display names and records are public; email and password hashes are never returned by public APIs. Password reset is not currently implemented.
- Signed-out visitors see a sign-in prompt instead of a zeroed personal record. After kickoff, View picks remains available even when the signed-in player's own pick has already been graded.
- Each team card shows its overall record and signed spread. Visible spreads refresh before kickoff, independently of the original frozen line retained for historical bonus scoring. Missing lines and unresolved teams are labeled explicitly. Records are refreshed from ESPN and missing records for completed games are backfilled. Spread Challenge is temporarily hidden from navigation, standings and pick reveals; saved picks and historical scores remain stored.

## Refresh and costs

Active browsers and the running server refresh every fifteen seconds. Concurrent refreshes share one operation; saved pages and pick writes do not wait for the football provider. The updater tries ESPN's site API, web API, and CDN scoreboard in order, with six-second request timeouts. Saved unfinished slates are recovered by date and individual game summaries independently of the current scoreboard, including older games and incomplete finals. Final results cannot regress to scheduled/live or lose their scores. Standings are computed from saved results on every read, so retries cannot duplicate points. Failed game recovery keeps the delayed-data notice visible.

The `showdown-sync.yml` GitHub workflow calls the public status endpoint daily during August–January and every fifteen minutes on Saturdays into Sunday morning UTC, including when the Railway service has slept. GitHub schedule timings are best-effort, and GitHub can disable scheduled workflows after prolonged repository inactivity. Manual workflow dispatch is supported.

Railway Free currently provides a small shared monthly usage credit. Additional visitors and refreshes consume it; sharing an existing service does not provide unlimited free hosting. Services can pause if the account runs out of credit. No plan or billing changes are made by this integration.

## Validation and rollback

`npm test` runs the existing Money HQ regression suites and the PostgreSQL-compatible Showdown integration suite. The latter covers scoring boundaries, BYU/Utah inclusion, auto-publication, immutable lines/slates, sessions, CSRF, source protection, rate limiting, kickoff locks, live/final scores, weekly/season records and outage fallback.

Rollback the integration commit in GitHub/Railway to remove the router. No existing tables were modified and no budget migration is required. Leave the `showdown` schema intact to retain saved picks. Disable the scheduled refresh workflow if rolling back.
