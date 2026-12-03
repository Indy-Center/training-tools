# training-tools

Controller training management for Indy Center (VATSIM ARTCC), at
`training.flyindycenter.com`. SvelteKit on Cloudflare Workers + D1.

**The project notes are not in this repo.** They live on the maintainer's machine
at `~/ai-notes/training-app/`: decisions in `decisions/`, integration research
in `research/`, session notes in `notes/`. Read its `README.md` before making
architectural changes, and add to the notes as you go — especially when
something surprises you. Do not recreate a `.ai/` folder here.

A path such as `decisions/0014-enrollment-status-from-jira.md` in a code comment
is relative to that folder.

## Four constraints that are not negotiable

1. **This must stay a Cloudflare Worker on account
   `afd63515948c9b2188ce14ef1504b2c1`, served from `*.flyindycenter.com`.** Other
   Workers reach it, and it reaches larry, over service bindings, which don't
   cross accounts; and identity signs in an unregistered client only on that
   domain (or localhost). (`decisions/0046`)
2. **Sign-in is identity's OAuth flow, over HTTPS, in
   `src/lib/server/identity.ts`.** No OAuth or OIDC library, no service binding,
   no `fic_session`. Two clients: `training-tools`, unregistered and with no
   secret, signs members in, and must not be registered; `training-api`,
   registered with `users:read`, reads teachers
   (`src/lib/server/discord/identity.ts`). This app never writes to identity.
   Every request asks identity who is signed in; keep no claims past it.
   (`decisions/0046`)
3. **Route gating goes in `handle` (`src/hooks.server.ts`), never in a
   `+layout.server.ts`.** Layout loads don't re-run on nested navigation, form
   actions run before any load, and `+server.ts` endpoints never run one — a
   layout gate silently stops protecting things.
   (`decisions/0004`)
4. **A return URL is absolute, and the app's own.** `/login` takes `event.url.href`
   / `page.url.href`, never anything derived from `window.location`, which is
   undefined during SSR; anything not on this origin becomes `/` (`ownUrl()`).
   Identity's `/logout` refuses a bare path with a 400.

## Roster ownership

This app is the ARTCC's roster and (eventually) certification system of record.
`roster_members` is a soft-removed **mirror** of the VATUSA roster, refreshed by
the cron in `src/worker.ts`.

- Training data we own keys on `cid` and **never** takes a foreign key onto
  `roster_members` — a VATUSA removal must not delete training history.
- Active-roster queries filter `removedAt IS NULL`.
- **D1 allows only 100 bound parameters per query.** The facility has ~157
  members, so `IN (...)`/`NOT IN (...)` over the full CID list throws at
  runtime. It typechecks and passes unit tests, so it only shows up when the
  cron runs. See `src/lib/server/roster/sync.ts` for the patterns that avoid it.
- The sync refuses to apply on a failed fetch _or_ an empty roster; a stale
  mirror beats one that marks the whole facility departed.

## Conventions

- **Svelte 5 runes** (`$props`, `$state`, `$derived`, snippets). No stores;
  `$app/state`, not `$app/stores`.
- **Tailwind v4 with Centerline** — there is no `tailwind.config.js`.
  `src/app.css` imports `@indy-center/centerline-tokens`, whose `@theme` brings
  the colour roles, light and dark. The member picks the scheme in the header's
  user menu; dark is the default. The header and footer are Centerline's
  (`@indy-center/centerline-svelte`). Pages not yet moved to Centerline keep
  their stock-palette, **sky**-accent classes on the layout's dark backdrop,
  which is Centerline's dark scheme (`data-theme="dark"`); their links are
  Centerline's `Link` all the same.
- **Icons**: new icons are `@mdi/js` paths. The `unplugin-icons` imports from
  `~icons/mdi/*` (aliased `IconFoo`) remain until their pages move. Not lucide.
- **Prettier only, no ESLint.** Tabs, single quotes, no trailing comma, 100 cols.
- **Server-only code lives under `$lib/server/`.** Anything a component imports
  must not be in there — that's why the login/logout URL builders sit in
  `$lib/identity-links.ts`.
- **Database access is `locals.db`**, set in `hooks.server.ts`. Never a
  module-level singleton.
- **Migrations**: `npm run db:generate` (drizzle-kit writes SQL) then
  `npm run db:migrate:local` (wrangler applies). Never `drizzle-kit migrate` or
  `push`. Never `wrangler d1 delete`/`create` to fix local state — they hit
  production.
- A session's user fields are all nullable but the CID. Go through `$lib/user.ts`
  rather than reading them directly.

## Before opening a PR

```bash
npm run format:check && npm run build && npm run check && npm test
```

That is exactly what CI runs. **`build` must come before `check`** —
`src/worker.ts` imports the adapter output at
`.svelte-kit/cloudflare/_worker.js`, so checking first fails on a clean
checkout. A working tree with build artifacts hides this, so verify
order-dependent changes in a fresh `git clone` + `npm ci`, not in place. The org's definition of done also includes "the
README still describes reality" — update it when behaviour changes.
