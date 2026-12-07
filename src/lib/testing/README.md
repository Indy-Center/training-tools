# Test stand-ins

Shared by the tests; nothing in the app imports them. Each stands in at a seam the app
already has (`fetch`, the `LARRY` binding, the database): nothing is mocked with `vi.mock`.
Every id, name and key in them is made up. A new test of an action on a card uses these
rather than writing its own; an older test moves onto them when its file is next touched.

- `identity.ts`: identity over `fetch` (`fakeIdentity`, `identityBeside`), a signed-in
  `testSession`, and `cookieJar`.
- `jira.ts`: TRK, the training board, over `fetch` (`fakeBoard`). Cards by key with their
  status, fields and `updated` time; issue reads, searches, field writes, transitions,
  comments, edit metadata and the changelog. A move changes the card's status and
  `updated`, so a read-back sees it. Any call can be made to fail (`fail`, `refuseMoves`),
  and every comment, move and write read back. `JIRA_ENV` is the Worker's settings for it.
- `vatusa.ts`: VATUSA's training records over `fetch` (`fakeVatusaRecords`): list, file,
  update, delete. Filing with `test=1` saves nothing; update and delete ignore it. Any verb
  can answer 200 with `data.status: "error"`, answer OK with no id, refuse with a message,
  fail at the network or never answer (`answer`). Records what was sent.
- `vatsim.ts`: VATSIM's member API over `fetch` (`fakeVatsim`): the callsign each member
  given is connected under (a 404 for anyone offline) and their finished ATC sessions.
  `fail` makes every read, or those picked, fail; `calls` holds every request.
- `larry.ts`: larry at the `LARRY` binding (`fakeLarry`). Records channel messages, direct
  messages, group posts, edits, deletes and `syncMembers`; answers `no-account` and
  `no-room` / `not-live` when told to; any method can be made to throw (`refuse`).
- `cms.ts`: payload's courseware reads over `fetch` (`fakeCms`): the course list, a
  course's current edition, any published edition by id, the catalogue; 401 without the
  training token, 404 for a draft or unknown edition. `fakeEdition`, `fakeLessonPlan`,
  `fakeScale`, `fakeGradePoint` and `fakeCatalogue` build made-up documents the app's
  schema passes, each with overrides. `publish` adds an edition; `fail` and `recover`
  take the CMS down and bring it back. `CMS_ENV` is the Worker's settings for it.
- `cache.ts`: the Workers Cache API in memory (`fakeCache`), for a read through
  `vatusa-cache.ts`: pass its `cache`, or stub `caches` with `{ default: cache }`.
- `seed.ts`: `seedStudent`, a student with a request: roster member, teacher, the
  teacher's qualification and the request, each with overrides; `seedGradesheet`, a
  gradesheet filed for that request, with overrides.
  `seedCover`, a second teacher (`COVER`) who is not on the request; `ADMIN`, a training
  admin's CID and name; `setRequest` and `requestOnFile`, to change the seeded request and
  read it back.
- `setup.ts`: runs around every test (`setupFiles` in `vite.config.ts`). The console is
  quiet, and stubbed globals, spies and fake timers are put back afterwards, so no test
  file does either. `vi.spyOn(console, 'error')` returns the spy already there, to assert on.
- `event.ts`: the event a `load` or form action is called with (`loadEvent`, `formEvent`),
  typed by where it is passed; `thrownBy`, for a redirect or error it throws; `answerOf`,
  an action's answer with a `fail()` flattened; `TEST_ENV`, identity's, the CMS's and Jira's
  settings together.
- `fetch.ts`: `routeFetch`, putting several `fetch` fakes behind one by origin; wrap it in
  `identityBeside` for identity.
- `named-actions.ts`: the guard every route with form actions carries.

Together, for a route action:

```ts
const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
const ctrs = fakeVatusaRecords();
const larry = fakeLarry();
vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs), { users }).fetch);
const env = { ...TEST_ENV, VATUSA_API_KEY: 'made-up-key', LARRY: larry.binding };

const session = testSession(ADMIN, ['training:admin']);
const answer = await actions.place(formEvent({ id: 'req-1' }, { db, session, env }));
```
