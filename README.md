# training-tools

Controller training management for Indy Center, at
[training.flyindycenter.com](https://training.flyindycenter.com). Students enroll,
track their progress toward certification, and see where they are on the
waitlist; instructors and training staff manage that process.

Part of [DEV-99 — Controller Training Platform](https://zidartcc.atlassian.net/browse/DEV-99).

## For other facilities

This was built for Indy Center (ZID), but most of it is the same problem every
VATUSA facility has: a waitlist, teachers with limited slots, a ladder of
certifications, written courses and rating exams, and a lot of people to keep
told. If you are thinking about running something like it, **we are glad to
help** — to walk you through it, to answer questions about why a thing is the
way it is, or to work with you on adapting it. Open an issue on this
repository, or reach the Indy Center staff through
[flyindycenter.com](https://flyindycenter.com).

**What it does**

- **One page per controller.** Signed in, `/` shows the one thing that applies
  to them: enroll, their place on the waitlist, their teacher, their exam, or
  how to join. It works out the next course from what they hold.
- **A staff waitlist** that assigns the VATUSA Academy course, sees when it is
  passed, and lets staff assign a teacher who is qualified for the course and
  taking students.
- **A teacher's page**: their students, and a training report form that files
  straight into VATUSA's CTRS and can end the training or record an exam result.
- **Certifications and endorsements** as the facility's system of record, granted
  automatically when a course is finished and on arrival by rating.
- **Groups for Discord**: one per credential and one per teacher, which larry
  turns into roles and private rooms; the pairing message, rating exams for
  evaluators to claim, and alerts to staff.
- **A background job every 10 minutes** that keeps all of it honest, with a
  page showing each job's last run.

**What it leans on, and what you would swap**

| Piece                | Here                                                           | At another facility                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting              | Cloudflare Workers and a D1 database                           | The same, on your own account                                                                                                                                                                             |
| Sign-in              | Indy Center's identity service, through its OAuth flow         | Your own VATSIM Connect sign-in. The seam is `getSession()` in `src/lib/server/identity.ts`: anything that returns a CID, a rating and a list of roles                                                    |
| Roster               | VATUSA's public roster for `FACILITY_ID`                       | Change `FACILITY_ID` in `src/lib/config.ts`                                                                                                                                                               |
| The queue staff work | A Jira project (`TRK`) the app files cards into and reads back | Your own Jira project. Field ids are in `src/lib/server/jira/fields.ts`, course options in `src/lib/courses.ts`, statuses are matched by name. A different tracker means replacing `src/lib/server/jira/` |
| Discord              | "Larry", our bot's Worker, over a service binding              | Optional. Without the binding every notice is logged and skipped. Roles and rooms are larry's, made from `getGroups()`. The seams are `src/lib/server/notify/` and `src/lib/server/discord/larry.ts`      |
| VATUSA               | A facility API key, for Academy courses, transcripts and CTRS  | Your facility's key. `CTRS_SUBMIT` set to `test` makes VATUSA check a report and save nothing                                                                                                             |

**What is yours to rewrite**

- **The ladder**: `src/lib/certifications.ts` is the catalogue of certifications
  and endorsements, their order and what each requires; `src/lib/courses.ts` is
  the courses. Most rules read these rather than naming a code. The ones that
  do name codes are few: which course needs which written course
  (`vatusa-academy.ts`), which courses end in a rating exam (`teachers.ts`),
  what a rating earns on arrival (`RATING_GRANTS` in `certifications.ts`), and
  consolidation hours (`config.ts`).
- **The wording** students and staff read: markdown under `src/lib/content/`.
- **The facility's constants**: name, time zone, addresses and Discord channel
  names, all in `src/lib/config.ts`.

**What to expect.** It runs with pieces missing: with no Jira credentials a
request is saved and filed later, and with no Discord binding nothing is sent.
That makes it possible to stand up the roster, certifications and enrollment
first and add the rest. The parts tied most tightly to how we work are the Jira
workflow and its status names, and the end-of-course steps built on them;
[The end of a course](#the-end-of-a-course) and [Enrollments](#enrollments)
say what those assume. The rest of this document is the reference for how each
part works, written for whoever maintains it.

## HTTP surface

| Route                                           | Auth          | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                                         | public        | Sign-in CTA signed out; signed in, the view for their situation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /`                                        | required      | `?/enroll` submits an enrollment; `?/withdraw` withdraws an open one; `?/editAvailability` edits its availability                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /login`                                    | public        | Starts signing in; `?return_url=` is the page to come back to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /login/callback`                           | public        | Where identity sends the browser back to, with a code for a token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /logout`                                   | public        | Signs out here, then of every app through identity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/jira/webhook`                        | HMAC          | TRK "issue updated" deliveries; re-reads the issue's status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /enroll/tier-2`                            | required      | The self-led Tier 2 course, for anyone with E-RC but not T2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /waitlist`                                 | required      | Per-course counts and your own place; for staff, everyone waiting too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /stats`                                    | required      | Redirects to `/waitlist`, which replaced it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /enroll`, `/dashboard`                     | required      | Redirect to `/`, which replaced both                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /students`                                 | staff         | Find a controller: the roster and anyone with a request, by CID or name, searched as you type; `?open=1` keeps those with an open one; `?page=` pages them, 50 to a page (past the end shows the last)                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /students/{cid}`                           | staff/teacher | One controller: their Log, every request, VATUSA training records with every gradesheet of every request among them (alone when VATUSA can't be read), (staff) email and credentials                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /students/{cid}`                          | staff/teacher | `?/setCertification`, `?/toggleEndorsement` (staff); `?/comment` (whoever may open the page)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /students/{cid}/enrollments/{key}`         | staff/teacher | One request by its TRK key: its Timeline (the request's steps, linking to its records page) and where its training stands (Passed linking to its report page); (`training:students:manage`) the card read live, Enrollment details read only, and staff's actions while open; (admin) Enrollment details to change, Who taught them and the lessons open on it; (teacher) `/teach`'s actions                                                                                                                                                                                                |
| `GET /students/{cid}/enrollments/{key}/records` | staff/teacher | A request's training records, for whoever may open the request's page (else 404): VATUSA's narrowed to it and every gradesheet of it; (admin) other facilities' records                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /students/{cid}/enrollments/{key}/report`  | staff/teacher | A request's report page, for whoever may open the request's page (else 404): its Lesson plans; (admin) its report, Averages, Reasons and Times                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /students/{cid}/enrollments/{key}`        | staff/teacher | `/waitlist`'s actions on the request (Change next lesson, `?/place`, `?/allowExaminer` and `?/discardLesson` included), as `POST /waitlist` takes them; `?/edit` (admin), as Edit card; `?/editAvailabilityAndContact` (admin, and the request's assigned teacher; others 404); `/teach`'s actions (teacher), as `POST /teach` takes them; `?/releaseExam` (admin too)                                                                                                                                                                                                                      |
| `GET /certifications`                           | required      | Redirects (308) to `/students`, keeping `q`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /certifications/{cid}`                     | required      | Redirects (308) to `/students/{cid}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /waitlist`                                | staff         | `?/assignVatusa`, `?/completeVatusa`, `?/assignTeacher`, `?/changeTeacher`, `?/changeNextLesson`, `?/place`, `?/allowExaminer` (admin), `?/discardLesson` (admin), `?/withdrawStudent`, `?/editAvailability`, `?/removeStudent`; each refused at Audit (409)                                                                                                                                                                                                                                                                                                                                |
| `GET /waitlist/enroll`                          | staff         | Enroll a controller: anyone on the roster, in any course a student can enrol in; `?cid=&course=` shows an open request (refused) and the requirements not met (warned)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /waitlist/enroll`                         | staff         | `?/enroll` files the request through `enrol()`, as `/`'s `?/enroll` does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /teach`                                    | teacher       | Lessons open for other teachers, a teacher's own students (next and last lesson, their actions), rating exams, slots, qualifications, resources                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /teach`                                   | teacher       | `?/changeNext`, `?/completeTraining`, `?/claimExam`, `?/releaseExam`, `?/completeExam`, `?/failExam`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /teach/students`                           | teacher       | Teach another student: gradesheet students they may teach who are not theirs, each with its actions; searched by name or CID on the page                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /teach/students`                          | teacher       | `/teach`'s actions, for the rows here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /teach/report/{id}`                        | teacher       | A training report form for one of their students                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /teach/report/{id}`                       | teacher       | `?/submit` files the report in VATUSA's CTRS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /teach/lesson/new?student={cid}`           | teacher       | Set up a lesson for a gradesheet student; to their open draft if there is one; 404 for anyone else                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /teach/lesson/new?student={cid}`          | teacher       | `?/start` makes the lesson's draft and opens it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /teach/lesson/{id}`                        | teacher       | Teach from a lesson's draft; only its own teacher, on the roster; 404 for anyone else                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /teach/lesson/{id}`                       | teacher       | `?/save` saves the outline's ticks (409 from an older revision); `?/discard` deletes the draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /teach/lesson/{id}/finish`                 | teacher       | Finish a lesson: what is left to fix, its result, next, time and position; its own teacher only, 404 otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /teach/lesson/{id}/finish`                | teacher       | `?/file` saves the gradesheet and deletes the draft (400 with what to fix, 409 from an older revision); a Next that ends the course moves the card                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /gradesheets/{id}`                         | member        | One gradesheet as filed: its student, a teacher on the roster at Training, Teacher, or Teacher and Evaluator on its course, a training admin; 404 for anyone else, and for its student when voided as filed for the wrong student                                                                                                                                                                                                                                                                                                                                                           |
| `GET /records`                                  | member        | (Linked from the header and `/` for anyone with any Indy Center training record, `hasRecordsToShow()`: a gradesheet, an open request, or an Indy Center CTRS record on VATUSA, read through the shared cache only when the first two don't settle it; with VATUSA unreadable, the first two alone.) Your own training records, newest first: every gradesheet of yours (a voided one marked, one filed for the wrong student left out) and Indy Center's CTRS records with none, exams included; "VATUSA's records can't be read right now." with the gradesheets alone when VATUSA is down |
| `GET /records/{id}`                             | member        | One of those CTRS records by VATUSA's id, its notes cleaned to VATUSA's own tags; 404 for any other id (another student's, another facility's, a gradesheet's)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /gradesheets/{id}`                        | admin         | `?/void` voids it (403 for anyone else, 400 without what was wrong and why, 409 from an older revision or one already voided)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /gradesheets/{id}/correct`                | teacher/admin | `?/save` corrects it: its teacher while they can still read it and until a later one is filed, an admin always; 404 for anyone else (400 with what to fix, 409 from an older revision)                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /teachers`                                 | admin         | The teacher roster, open slots                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /teachers/{cid}`                           | admin         | One teacher's profile, students and Log                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /teachers/{cid}`                          | admin         | `?/updateProfile`, `?/updateAdmin`, `?/setQualifications`, `?/comment` (admin, never on their own page)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /admin`                                    | admin         | Health: a held roster change, requests that never reached TRK, gradesheets not on VATUSA, card moves Jira refused, TRK's teacher dropdowns to change                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /admin`                                   | admin         | `?/retry` files a stuck request again; `?/applyRosterHold` applies a held roster removal now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /admin/audit`                              | admin         | Finished courses waiting on the TA                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /admin/audit`                             | admin         | `?/complete` moves the card to Completed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /admin/currency`                           | admin         | The currency report: who met a quarter's activity requirement; `?quarter=2026-Q4` picks the quarter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /admin/currency`                          | admin         | `?/message` messages the selected controllers on Discord; `?/markEmailed` notes them as emailed; `?/exempt` and `?/clearExemption` set and clear an exemption; `?/remove` removes those Not current from the roster on VATUSA, once the quarter has ended                                                                                                                                                                                                                                                                                                                                   |
| `GET /admin/cards/{key}`                        | admin         | Redirects (308) to `/students/{cid}/enrollments/{key}`, the request filed as `key`; 404 for a key no request has                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /stats/courses`                            | admin         | The courses (not Custom Training): gradesheets on or off, current edition, requests In Training, requests waiting                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /stats/courses/{code}`                     | admin         | One course: its gradesheets switch and its report on the edition `?edition=` names; 404 for Custom Training and a code that is no course                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /stats/courses/{code}`                    | admin         | `?/switch` switches the course on or off for gradesheets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`?/editAvailability` (a student's own, and training admins' on `/waitlist`, through
one dialog, `$lib/components/AvailabilityDialog.svelte`) saves the availability
text: required, 1,000 characters, at Waitlist, In Training and Needs CATP only.
Any other status, a paused or closed request, or one not the caller's refuses with
"That request is no longer open. Reload the page." (404). The Jira card is written
first and read back onto the row (Jira refusing leaves everything as it was; a
request with no card yet takes the row alone and the filing carries it); an admin's
change is noted on the card with their name. The assigned teacher gets a Discord
message of the new text; saving the same text tells nobody. Last save wins.
`$lib/server/enrollments/availability.ts` holds it.

On a request's page the same dialog, with a "Contact by" select (Discord or Email),
is opened by the Training panel's "Edit availability and contact" for a training
admin and the request's assigned teacher, staff who manage students included
(`?/editAvailabilityAndContact`, `availabilityActions` in the student-actions
module; the stages are `staffOffers()`'s). Contact is written to the card's
`Notification Prefrence` in the same Jira call as the availability, then both are
read back onto the row (the status read takes the card's contact option, and an
empty or unknown one never erases ours). The card is noted with the editor's
name. The teacher is told of a changed availability or contact, in the same message
("{student} now prefers to be contacted by Discord message | Email."), unless they
made the change, as a teacher or as an admin who is that teacher; the same holds for
`/waitlist`'s availability edit.

`?/enroll` and `/enroll/tier-2` are open only to members `/` offers them to —
both gate on `loadTrainingContext()`, the same call `/` renders from.
`/students` requires `training:certifications:edit`. These are enforced in
the load **and** in every action that needs it — `hooks.server.ts` only checks
for a session, and a form action runs before any load. `?/withdraw` is only
scoped to the caller's own request. Because `/` is public, its two actions
check for a session themselves; no other route has to. The exception is
everything under `/admin` and `/stats/courses`, which `hooks.server.ts` itself
keeps to training admins (`ADMIN_PATHS`), sending anyone else signed in to `/`;
those pages' loads and actions check again all the same.

`training:admin` implies every other `training:*` role, so a training admin
reaches `/students` without holding `training:certifications:edit` itself.

`/students/{cid}` also opens to a **teacher of theirs**: an active teacher (on the
roster, not on LOA) qualified as Teacher or Teacher and Evaluator on the course
of one of the controller's requests at In Training, Rating Exam or Needs CATP,
never their own (`mayOpenRequest()` in `$lib/teachers.ts`). They see the
timeline, the requests and what the controller holds; not the email, and not the
controls. Anyone else, and a CID with no roster row and no request, is a 404.
Training admins open each request with a card, a teacher those they may open.
A request's page, `/students/{cid}/enrollments/{key}`, opens to the same
teacher for that request alone (`teacherOnRequest()` in the student-actions
module), and to `training:students:manage` (training admins included), who get
staff's page there even if they also teach the student; it is a 404 to anyone
else, certification staff included. `mayOpenRequestPage()` in the
student-actions module says who, for the page's load and for every link to it;
`openRequestPage()` there is the one gate of the page's load and of its report
and records pages', `/students/{cid}/enrollments/{key}/report` and `…/records`, which open to the same people.
Only training admins can change Enrollment details there (staff read it), and
only they see other facilities' records and
Who taught them on it.
Roles are assigned in identity, not here.

`/teach` is for anyone on the **teacher roster** — derived from VATUSA's `ZID:INS`
and `ZID:MTR` roles, not from an identity role. `/teachers` needs
`training:teachers:manage` (implied by `training:admin`), and so does
`/teachers/{cid}`: a teacher who opens their own is sent to `/teach`, anyone
else home. Status and qualifications are for training admins, and initials are
set by the teacher on their Indy Center profile, not here. `/teach` is where a
teacher edits their own details: its "Availability and slots" panel has an Edit
dialog (slots, availability, message to students) that saves through the same
`saveTeacherProfile()` as `/teachers/{cid}`, and under their students it shows
the training records they filed, as that page does. **A person's Log is for
training admins, about them:** `/teach` shows a teacher none.
Granting the role
needs no identity code change — it is one row in identity's `user_roles`. Its
`user_id` is identity's own `users.id`, not the CID, and `granted_at` is in
milliseconds.

`/` is public only so it can render the sign-in CTA. `/waitlist` needs a session:
any signed-in VATSIM member may see the counts, plus their own position. The
other public paths are the three sign-in routes (see [Sign-in](#sign-in)) and
`POST /api/jira/webhook`, which authenticates Jira by HMAC signature instead of a
session.

Signed in, `/` **is** the student's view — there is no separate enroll page or
dashboard. The nav links to it as **My Training** with a request open and
**Enroll** without. Which of nine views it renders is decided by
`resolveTrainingFlow()`: an open request first, then the roster. Which request
is open to the student, and what counts as held, is decided in one place,
`ownStanding()` in `src/lib/own-standing.ts` (read by `getOwnStanding()`), for
`/`, the header, enrolling, Tier 2, withdrawing and the student's own place on
`/waitlist`. At Audit a request is **closed to its student** (decision 0050), and
its course counts as held, held for evidence or not, for the next course, Tier 2
and whether training is finished; the credentials shown to them are only those
really held. Staff screens, sync, larry's groups, the audit queue and the
read-back still see it open, so `CLOSED_ENROLLMENT_STATUSES` leaves Audit out.

| View                | Who                                                                    |
| ------------------- | ---------------------------------------------------------------------- |
| Waitlist            | open request on the waitlist: place in the queue                       |
| In training         | open request with a teacher: last and next lesson, teacher             |
| Rating exam         | open request at the exam: the examiner                                 |
| Enrollment form     | **home**, below the highest certification, consolidated                |
| Consolidation       | **home**, below the highest certification, short of the hours          |
| Extra courses       | **home**, holds the highest certification (E-RC)                       |
| Visiting controller | on our roster as a **visitor**                                         |
| Transfer or visit   | not rostered; in the VATUSA division **and** rated S1+                 |
| Become a controller | not rostered; anyone else (VATUSA observers, other divisions, unknown) |

An open request shows whatever the member's roster status is now, so someone who
leaves mid-training can still see and withdraw it. Roster membership is checked
**before** rating — the roster contains OBS controllers, so rating-first would
misroute people already training with us. "On another VATUSA roster" is inferred
from the division identity reports plus the rating; we only mirror our own
roster. Anyone on our roster holding E-RC but not `T2-CTR` is also offered the
self-led Tier 2 course, on the extra-courses and visitor views.

With no open request, `/` is drawn in Centerline: signed out a `PageHero` with
the sign-in button; signed in a `PageHeader`, "Your training", over the view's
panels. `homePanels()` in `src/lib/home-panels.ts` says which panels and where.
Anyone on the roster gets two columns from `md`: what to do next in the main
one (two thirds), and **Extra courses** beside it; due Tier 2, the offer leads
and a visitor's own panel moves beside it. Extra courses alone (the top of the
ladder, Tier 2 held) is the main panel, one column. Off the roster: one column.
One column is `max-w-3xl`, at the header's left edge. Extra courses lists the
load's `extraCourses`, none yet, so it shows "No extra courses right now."

With an open request, `/` is the student's page (`src/routes/OwnRequest.svelte`,
decision 0051), in Centerline. In the main column,
what to do now: the last lesson filed (to review), then at In Training the next
(its time, teacher, outline as titles alone, resources not for teachers only, a
resource linking only when its address is an absolute `https` one and showing as
plain text otherwise, and "View in the library"), or the status's own panel (the waitlist with their place,
the rating exam, Needs CATP). **No task information**, teacher notes or
teacher-only resources reach the page or its data. Beside it: "Your training
request", "Your teacher" (name, operating initials and pronouns from identity;
**never a CID**, a card naming its teacher by CID shows none), the availability
(read only) and Withdraw. On the waitlist, at the rating exam and at Needs CATP the request
takes the main column and the status's panel leads on a phone; at the rating exam and Needs CATP
the last lesson has no panel (it is a line of the request). Left the home roster, the paused panel alone;
back and not restored, an info bar over it. The lessons come from
`ownLessons()` in `src/lib/server/enrollments/own-request.ts`: the kept edition
(`getKeptEdition()`), the gradesheets and `$lib/passing` for next (the one the
last lesson chose, else the first plan not passed). With the CMS down and no
copy, the next lesson gives way to "You’re in training". Library links are
`LIBRARY_URL`'s `/courses/{code}` and `/courses/{code}/lesson-plans/{id}`.

"Your training request" is `ownTimeline()` in `src/lib/own-timeline.ts`, a
plain function the load (`ownTimelineSteps()`) feeds: joined; VATUSA's written
course where the course has one; the teacher (the card's date), and the
teacher and VATUSA Academy steps are worded by state (`stepWords()`: for
example "Teacher assignment", "Waiting for a teacher assignment", "Teacher
assigned"); the
edition's lesson plans, or one Training step; "Rating exam not passed"
(`unmet`, said "not passed", on the card's `RE Failed` day) whenever the card has one, kept once
the exam is later passed; the Corrective Action Training Plan, being put together at Needs CATP and `done` after a failed exam once they are recommended again (Rating Exam and later; it has no date); the rating exam, unless they already hold its rating and never sat it (see [The end of a course](#the-end-of-a-course)); "Course complete". Plans are listed when the request
has a kept edition, or on the waitlist of a course switched on (its current
edition); the CMS down with no copy gives the Training step. Each lesson is a
line by its start, with a "Gradesheet" link: `done` passed, `unmet` not passed
or incomplete (a screen reader hears which), `note` short of a plan already passed or credited, `cancelled` ("voided")
voided, none filed for the wrong student; a credited plan is `skipped`. Each
lesson's result is its gradesheet's stored one and the plans passed are the
request's (`lesson_passes`); nothing is judged again. Past the waitlist, VATUSA's records
of ours since the request's day that no gradesheet filed, exams left out, are
`note` lines among them: "Network monitoring" when live, else "Training record", linked "View";
VATUSA unreadable leaves those out. The load passes each lesson's stored
result, the lessons that were voided, the request's passes and the plans a
placing credited (`own-request.ts`).

`?/withdraw` refuses a request paused by a roster removal ("Your request is
paused.", 409), one at Audit ("Your training is finished, so there is nothing to
withdraw.", 409), and one already closed or not the caller's ("That request is no
longer open.", 404). Its confirmation says, in training, that lessons passed
don't count towards a new request. `?/editAvailability` takes only the request
open to them.

A student whose request is at Audit gets the next course's view, as if it were
closed, under a line of congratulations ("Good job: you’ve finished Simple Local
Control (S-LC)!"), and may enrol; enrolling for the audited course is refused as
one not offered. A student may then have two live requests: the page shows the
open one (the newer, if a card is dragged off Audit by hand), and withdrawing it
doesn't bring back the audited one.

The enrol form (`src/routes/EnrollmentForm.svelte`) is "Before you enroll",
then one panel, "Your training request": your details, the course (one card,
or two side by side), the VATUSA Academy note when the chosen course has one,
availability, contact, the agreement and submit. It is `novalidate`: the
`?/enroll` action's answers replace the browser's. Field errors show under
their controls and in a summary above the panel, each linking to its control,
with focus on the first; a refusal of the whole form is an alert alone,
focused (`src/lib/enrollment-form.ts`). For a
**teacher** with nothing left to take — the highest certification (one at Audit
counts), Tier 2, and no open request — the site opens on `/teach`: the bare `/` redirects there. The
student view is still on their menu, linked as `/?view=student`, which is what
gets past the redirect.

Consolidation is hours logged on certain positions before enrolling in a
course, set per course in `CONSOLIDATION_REQUIREMENTS` in `src/lib/config.ts`:
30 on `_GND` or `_TWR` for A-LC, 50 on `_TWR` for T-RC, and 50 on `_APP` or
`_DEP` for E-RC. Positions are read from the callsign suffix of each session in
VATSIM's public member history, at any facility. A course not listed there has
no requirement. If VATSIM cannot be reached the member is held back rather than
let through.

Those statuses, the assigned `Teacher` and the rating exam's `RE Instructor` are
read back from the TRK issue two ways: a Jira webhook (`POST /api/jira/webhook`) within seconds of a change, and
the 10-minute cron sweep as the backstop. A request the student withdrew here is
never reopened by Jira.

## Scheduled work

Every 10 minutes (`*/10 * * * *`), in this order:

| Job                       | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| settings                  | Checks the Jira sign-in, Jira webhook secret, VATUSA API key and `LARRY` binding are set, never their values; fails naming each that is not, so the tech team is told (`checkSettings`)                                                                                                                                                                                                                                                                                                                                                                                     |
| roster sync               | Refreshes the VATUSA roster mirror, and tells larry who changed rating, joined, returned or left so their roles catch up (`syncRoster`)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| arrival certifications    | Grants arrivals what GCAP entitles them to (`grantArrivalCertifications`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| atc sessions              | Reads 6 controllers' finished VATSIM sessions a run, those unread longest first, each about once a day (`collectAtcSessions`); see [Currency](#currency)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| teacher roster sync       | ZID INS/MTR → teacher roster; qualification rules (`syncTeacherRoster`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| jira teacher dropdowns    | Compares TRK's Teacher/RE Instructor options with it (`checkTeacherDropdowns`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| jira board import         | Creates rows for TRK issues filed by hand on the board (`importBoardIssues`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| enrollment reconcile      | Files enrollments that never reached Jira (`reconcileEnrollments`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| enrollment status sweep   | Reads TRK status, Teacher and RE Instructor back (`sweepEnrollmentStatuses`), then dates up to 20 open rows from the changelog (`backfillStatusSince`)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| owed editions             | Keeps the course's current edition for requests owed one since the CMS could not be read; asks the CMS nothing when none is owed (`fillOwedEditions`). While the CMS can't be read it reports how many are still owed and doesn't fail, until it has been unreadable for an hour, when it fails (one alert to the tech team, and one when it recovers); requests on a course with no published edition are reported once a day                                                                                                                                              |
| roster removals           | Removes requests whose student left the home roster, restores them on return (`processRosterRemovals`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| lesson drafts             | Deletes the lesson drafts of requests closed for good, such as a restore window that ran out (`deleteClosedDrafts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| gradesheet filing         | Sends the gradesheets not on VATUSA yet, oldest first, ten a run, after looking for each among the student's records, then alerts the training admins to one unfiled after an hour or too long, then sends the corrections VATUSA is behind on and alerts the training admins to one behind an hour, then retries the card moves gradesheets owe and alerts the training admins to one Jira has refused for an hour, then deletes the VATUSA records voided gradesheets owe and alerts the training admins to one still owed an hour after the void (`runGradesheetFiling`) |
| examiner cleanup          | Removes RE Instructor from cards back in training (`clearReturnedExaminers`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ctrs records              | Moves a Rating Exam card on a pass or fail, and an In Training card on a Recommend, filed on VATUSA's own form (`checkCtrsRecords`); saves each teacher's share of a Rating Exam student's training (the 40% rule)                                                                                                                                                                                                                                                                                                                                                          |
| certification updates     | Applies what a finished course earns (`applyPendingCertificationUpdates`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| vatusa course completions | Dates the card when a VATUSA written exam is passed (`completePassedVatusaCourses`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| vatusa course reminders   | Messages students about an assigned VATUSA course (`sendVatusaReminders`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| teacher pairings          | Tells a student and teacher they are paired, in the teacher's room, through larry (`announcePairings`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| announcements             | Tells evaluators and training admins what has arrived (`announceArrivals`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

The list lives in `src/lib/server/scheduled.ts`; `src/worker.ts` only runs it.
Each job records how its run went in `job_health` (one row per job, latest state
only), and so does the Jira webhook, at most once for each verified delivery: as
failed when it answers 502, or when the passes that follow a card's change could
not read teachers' initials from identity, and as working otherwise. A delivery
that changes no card runs no such passes, so while the row's last failure is
one of those failed reads it is not recorded, and the failure stands until a
card's change reads initials again. The job alerts read it back (see
Notifications); `/admin` does not show it.
Each job is guarded separately: VATUSA being down must not stop enrollments
reaching the staff board, Jira being down must not stop the roster refreshing,
and VATSIM being down must not stop either. A job logs a one-line summary only
when it did something, and the first failure is rethrown after every job has run.

The jobs that match or write teachers by their initials (the teacher roster
sync when it has a leaver or a lowered qualification to report, the dropdown
check, the roster removals, the CTRS records, the pairings and the
announcements) read them from identity, and share one set of reads in a run:
each teacher is asked about once, one the run has just added included. If
identity can't be asked about any teacher, each of those jobs stops before it
writes anything, is recorded as failed, and is retried on the next run;
the other jobs run as usual. See [Teachers](#teachers).

Order matters twelve times, and each is commented in `scheduled.ts`: certification
and the teacher roster read the roster the sync just wrote; the dropdown check
reads the teacher roster; the import runs before the reconcile so an
issue whose key write-back failed is adopted rather than filed twice; and the
sweep runs after it so an issue filed moments ago is read back in the same run;
the roster removals run after the sweep, so each card is judged where it is now,
and before the announcements, so a restored request is not announced as an arrival;
and the examiner cleanup and certification pass run after it, so a card the sweep
has just seen go back into training, or arrive at Audit, is dealt
with in the same run; the CTRS records job runs before the certification pass,
so a card a record filed on VATUSA has just moved to Audit is certified in the
same run; and the announcements run last, so a card certified a
moment ago is announced in the same run.

## Sign-in

Members sign in through identity's OAuth flow, at `id.flyindycenter.com`
(decision 0046). `src/lib/server/identity.ts` is all of it:

- **`/login`** keeps the return URL in a cookie named for this sign-in's `state`,
  good for ten minutes, and sends the browser to identity's `/oauth/authorize`.
  One cookie per sign-in, so two tabs signing in at once both finish. A return
  URL that isn't this site's own becomes `/`.
- **`/login/callback`** takes the code identity sends back, exchanges it at
  `/oauth/token`, and keeps the access token in `training_token`, an HttpOnly
  cookie on this host only. A `state` this browser began no sign-in with is a
  400, and touches no cookie.
- **Every request** asks identity's `/oauth/userinfo` who the token belongs to;
  nothing is kept past the request, so a sign-out, a ban or a role change counts
  at once. Identity refusing the token (401) clears the cookie. Identity being
  down signs out that request only, and keeps the cookie for when it is back.
- **`/logout`** clears the cookie and goes on to identity's `/logout`, which ends
  the member's sessions in every app. It reads no session, so it works while
  identity is down.

The app signs in as `training-tools`, a client that is **not registered** with
identity and has no secret: identity allows that on `*.flyindycenter.com` and
localhost. Reading other members is a second client, `training-api`, which is
registered with `users:read` and has a secret (see
[Groups](#groups-and-discord-through-larry)).

Everything not on the public allowlist redirects to `/login`, with an absolute
return URL. The gate lives in `src/hooks.server.ts`, not in a layout load: layout
loads do not re-run on nested navigation, form actions run before any load, and
`+server.ts` endpoints never run one.

The session type is `Session` in `src/lib/user.ts`; `toSession()` in
`src/lib/server/identity.ts` is the one place identity's claims become one.

Every signed-in request also records the member's VATSIM email from identity
onto their roster row. VATUSA's public roster never includes emails, so
`/students/{cid}` shows one only for people who have signed in here at
least once.

## RPC for other Workers

`src/worker.ts` exports a `TrainingRpc` `WorkerEntrypoint` beside its fetch and
scheduled handlers. Another Worker on the account binds to it:

```jsonc
"services": [{ "binding": "TRAINING", "service": "training-tools", "entrypoint": "TrainingRpc" }]
```

It has two read-only methods. `getRoster()` returns:

- `credentials`: every available credential, certifications lowest to highest
  and then endorsements. Each has `code`, `kind`, `name`, `order` (from 1) and
  `description`.
- `members`: everyone on the controller roster now. Removed members are left out.
  Each has `cid`, `firstName`, `lastName`, `namePrivacy`, `rating` (short code),
  `facilityJoinedAt`, `roles` (VATUSA facility roles at ZID, such as `ATM` or
  `MTR`), `certification` (the highest held, or null) and `endorsements`.
  `lastName` is present even when `namePrivacy` is set; a caller must not show it
  publicly then.

The answer holds only what is held now: no history, revoked credentials or grant
details. It is two queries whatever the roster's size
(`src/lib/server/roster/read.ts`).

`getGroups()` returns `{ groups }`, the app's groups in the shared groups
contract that larry turns into chat roles and rooms without knowing why they
exist. Each group has a `key` (stable), a `name`, `members` (VATSIM CIDs, each
once), and optionally a `room` (`name`, and a `fallbackName` for when two rooms'
names collide in the chat system) and `hold`. There are two kinds:

- **`credential:<code>`**, one per credential in the catalogue, named by its
  code, with no room. Its members are everyone `getRoster()` says holds it or a
  credential above it, top down: a credential implies each code in its
  `requires` that is a plain string, transitively, and an any-one-of group
  implies nothing. So a T-RC holder is in T-RC, A-LC, S-LC, A-GC and S-GC, and
  an S-GC holder with S-LC is in S-GC and S-LC only. A group nobody holds is
  still served.
- **`teacher:<cid>`**, one per teacher on the teacher roster (LOA included),
  named by their initials as identity holds them (their CID when they count as
  having none). Its members are the teacher, then by CID their students at
  In Training, Rating Exam or Needs CATP. The room is named for the teacher
  (`src/lib/teacher-groups.ts`): their preferred name, else the roster's first
  and last name; with VATUSA name privacy, the first name and CID, and a
  preferred name counts only if it isn't just their full name. Its fallback is
  the first word of the name and the CID; a name that already holds the CID is
  its own fallback. A teacher who has left isn't served.

`hold: true` means keep the group exactly as it is: don't manage its members,
rename or delete it. It is set on a teacher with no initials or no usable name,
and on the newer holder of a pair two teachers share, so a room they already
have is kept and none is made. It is set on every teacher's group while identity
can't be asked about any teacher, so an outage doesn't rename a room to the
roster name and back, or pass a shared pair to its newer holder. A held group's
other fields are for reading only. No chat-system IDs are served. The plan is one pure function,
`src/lib/groups.ts`; `src/lib/server/groups.ts` reads its inputs.

The contract is `rpc/src/index.ts`. Adding a field or a method is made there in
place. A breaking change (renaming, removing or retyping a field) goes into a new
entrypoint class, `TrainingRpcV2`, beside the old one, so a caller never breaks
mid-deploy. The only caller so far is community-website (DEV-116).

**Types for callers** are published to npm as `@indy-center/training-tools`,
like `@indy-center/indy-larry-worker`. Install it as a dependency
(`npm install @indy-center/training-tools`) and type the binding in the
caller's `Env` as `TRAINING: TrainingBinding`; `Roster`, `RosterMember`,
`AvailableCredential`, `GroupsAnswer` and `Group` are exported too. `Group`,
`GroupsAnswer` and `GroupSource` (which `TrainingRpc` extends) are larry's, from
`@indy-center/indy-larry-worker` 2.1.0 or later, a dependency of the package. It is types only, built from `rpc/src/`;
callers also need `@cloudflare/workers-types` (or `wrangler types`) for
`Service` and `Rpc`. It is public, so it installs with no npm login, and it holds
nothing that isn't already in this repository.

`rpc/src/index.ts` is also where `src/worker.ts` takes the entrypoint's types
from (as `$rpc`), so the class and the package can't drift: the class
implements the published `TrainingRpc` interface, and `src/worker.test.ts` fails
`npm run check` if the class has a method the package doesn't declare.

To publish a change to `rpc/src/`: bump `version` in `rpc/package.json` and
merge. The `publish-types` job in `build-and-deploy.yml` runs after the deploy,
publishes any version npm doesn't have yet, and does nothing when the version is
unchanged. It uses npm's trusted publishing, so there is no token to keep: on
npmjs.com the package's settings name this repository and the workflow file
`build-and-deploy.yml`, with no environment. To publish by hand instead, run
`npm ci && npm run release` in `rpc/` (needs publish rights on the
`@indy-center` npm org). `release` builds `dist/` and then publishes; a bare
`npm publish` builds only through the `prepack` hook, which npm skips when it is
set to ignore scripts, and would then publish nothing but `package.json`.

## Bindings

| Binding     | Type                                                       | What it's for                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LARRY`     | Service (→ `indy-larry`)                                   | Discord notices, and the group calls; see Notifications and Groups                                                                                                                                                                                                                                                                                                                                                                                   |
| `COMMUNITY` | Service (→ `community-website`, entrypoint `CommunityRpc`) | A teacher's bio, for the student's "Your teacher" panel: `getBio(cid)`, plain text, asked for on each visit (not for a paused request, whose page draws no teacher panel) and kept nowhere. Null, an error, no binding or no answer in 2 seconds leaves the panel without it, logged. There is no types package: `src/lib/server/community.ts` copies `CommunityRpc` from community-website's README ("RPC for other Workers"); change both together |
| `DB`        | D1 (`training-db`)                                         | Roster mirror, and the training data this app owns                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ASSETS`    | Static assets                                              | SvelteKit client build                                                                                                                                                                                                                                                                                                                                                                                                                               |

| Var                      | Value                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `PUBLIC_IDENTITY_URL`    | `https://id.flyindycenter.com` (override locally in `.dev.vars`)   |
| `IDENTITY_CLIENT_ID`     | `training-tools` — the unregistered client members sign in through |
| `IDENTITY_API_CLIENT_ID` | `training-api` — the registered client that reads teachers         |
| `JIRA_BASE_URL`          | `https://zidartcc.atlassian.net`                                   |
| `JIRA_PROJECT_KEY`       | `TRK` — the Student Tracking waitlist                              |
| `CTRS_SUBMIT`            | `live` files reports and gradesheets; anything else only checks    |
| `CMS_URL`                | `https://cms.flyindycenter.com` — payload; see Teacher resources   |

| Secret                       | What it is                                                       |
| ---------------------------- | ---------------------------------------------------------------- |
| `JIRA_USER_EMAIL`            | Atlassian account the API token belongs to                       |
| `JIRA_API_TOKEN`             | Classic API token, from id.atlassian.com → Security              |
| `JIRA_WEBHOOK_SECRET`        | Secret on the TRK webhook in Jira; verifies each delivery        |
| `VATUSA_API_KEY`             | ZID's VATUSA facility key; set by the deploy from the org secret |
| `TRAINING_API_TOKEN`         | Reads training content from payload; see Teacher resources       |
| `IDENTITY_API_CLIENT_SECRET` | The `training-api` client's secret, from identity's operator     |

**Signing in needs no secret**; see [Sign-in](#sign-in). Without
`IDENTITY_API_CLIENT_SECRET` every teacher lookup fails. Atlassian isn't on our
Cloudflare account, so Jira is reached over plain HTTPS with basic auth.

Set them with `npx wrangler secret put JIRA_API_TOKEN`. Leave them unset and the
app still works: enrollments save to D1 and the cron files them once credentials
exist.

## Project layout

```
src/
├── worker.ts                  worker entry: SvelteKit fetch, the cron, and the TrainingRpc entrypoint
├── hooks.server.ts            colour scheme + db client + session load + the route gate
├── app.d.ts                   App.Locals / App.Platform, and the secrets
├── lib/
│   ├── config.ts              facility id, rating thresholds, consolidation hours
│   ├── certifications.ts      credential catalogue + the GCAP rating table (client-safe)
│   ├── teachers.ts            teacher roster rules: evaluators, slots, initials (client-safe)
│   ├── teacher-roster.ts      how /teachers says slots, levels, initials and roles
│   ├── groups.ts              pure group plan for getGroups(): credential groups top down, then teacher groups
│   ├── teacher-groups.ts      a teacher's group and how their room is named
│   ├── activity.ts            activity_log event vocabulary and labels (client-safe)
│   ├── certification-grant.ts pure arrival-grant logic (DEV-115)
│   ├── content/               site copy as markdown, compiled at build time (DEV-119)
│   ├── course-placement.ts    pure "which course is next" logic (DEV-119)
│   ├── course-completion.ts   pure end-of-course rules: who may act, what it earns
│   ├── card-page.ts           a request's page path and the card's editable date fields (client-safe)
│   ├── courses.ts             the six courses + their Jira option ids (client-safe)
│   ├── own-request.ts         a student's lessons on `/`: outline titles, student resources, library links
│   ├── own-timeline.ts        pure: "Your training request" on `/`, the request's steps with a line per lesson
│   ├── own-standing.ts        pure: the one place that decides a student's own open request (Audit is closed to them) and what counts as held
│   ├── course-report.ts       pure: a course's or one request's report: averages, reasons, most often below, times (see "The gradesheet report")
│   ├── staff-actions.ts       pure: which of staff's actions a request's stage allows, and why one is refused (every one at Audit)
│   ├── enrollment.ts          pure enrollment-form validation
│   ├── identity-links.ts      login/logout URL builders (client-safe)
│   ├── training-flow.ts       pure request+roster+rating → view logic
│   ├── home-panels.ts         pure: which panels `/` shows with no open request, and in which column
│   ├── enrollment-status.ts   status and contact-method labels for `/waitlist`, `/teach` and the notices; `/students` and `/teachers/{cid}` use the shorter set in `routes/students/status.ts`
│   ├── consolidation.ts       pure hours-on-position check that gates enrollment
│   ├── user.ts                the session's shape, with display name + rating helpers
│   ├── components/            shared components, by what they are for; at the top, Centerline student-page parts:
│   │   ├── CopyPanel.svelte   a copy block as a Centerline Panel: icon, Prose body, the page's data, buttons
│   │   ├── PageColumns.svelte a page's body under its PageHeader: main and side columns, or one
│   │   ├── NewTabMark.svelte  the new-tab icon and its screen-reader words, last in a link or button
│   │   ├── teachers/          a teacher's controls on a student, and a teacher resource's icon
│   │   ├── lessons/           TeacherNote: a note only teachers see (callers pass it only to them; empty draws nothing);
│   │   │                      TaskRows: a lesson's tasks in areas that fold, with the page's controls under each task
│   │   ├── reports/           Report: the gradesheet report's tables; Dumbbell: two values on one scale, first against latest
│   │   ├── PagedList          a panel's list in pages under Centerline's Pagination, its tallest page's height throughout, with "Page x of y" under the pager (`PagerRow`/`PageCount`, hidden from screen readers as the pager names the page; `/students` has it too); a page change scrolls the list's top into view when it is off screen and focuses the list (`$lib/show-list-top.ts`, shared with `/students`)
│   │   ├── PersonHeader       a person's page header: name, CID, rating, what they are here
│   │   ├── Timeline           a person's timeline on Centerline, five to a page
│   │   └── TrainingRecords    the Training records panel: VATUSA's records and gradesheets, ten to a page
│   ├── error-page.ts          the error page's tab title by status, and its links (a 404, signed in)
│   ├── format.ts              date formatting, pinned to one locale
│   ├── job-health.ts          the cron's interval (client-safe)
│   ├── health.ts              /admin's summary: a line per panel that shows, linking to it
│   ├── db/schema/             drizzle tables (roster, enrollments, certifications, teachers, activity_log, comments, job_health, cms_copies)
│   ├── types/vatusa.ts        VATUSA API shapes
│   ├── types/vatsim.ts        VATSIM v2 API shapes
│   ├── server/
│   │   ├── identity.ts        signing in through identity, and who is signed in
│   │   ├── guards.ts          requireSession / requireRole, for every load and action
│   │   ├── vatusa.ts          VATUSA roster fetch (no API key needed) and the academy
│   │   ├── vatusa-records.ts  VATUSA's training records (CTRS): the only code that calls them
│   │   ├── vatusa-cache.ts    VATUSA reads kept 15 minutes, shared by every viewer
│   │   ├── training-records.ts the Training records panel's records and gradesheets, and narrowing them to a request
│   │   ├── own-records.ts     a student's own `/records`: gradesheets and CTRS records with none
│   │   ├── ctrs-notes.ts      a CTRS record's notes, cleaned to VATUSA's own tags for showing
│   │   ├── vatsim.ts          VATSIM v2 controlling history, and a member's connection now (no API key needed)
│   │   ├── roster/            roster lookup, search, the reconciling sync, and the RPC's roster read
│   │   ├── groups.ts          the RPC's groups read: the group plan's inputs, from D1 and identity
│   │   ├── certifications/    grant/revoke, and the arrival pass
│   │   ├── teachers/          teacher roster sync, profiles, qualifications, dropdown check
│   │   ├── notify/            Discord notices, queued through Larry
│   │   ├── timeline.ts        one controller's history, merged from every source
│   │   ├── student-page.ts    /students/{cid}: who may see it, and what each viewer gets
│   │   ├── comments.ts        comments on a timeline: who may see them, and the save
│   │   ├── activity.ts        activity_log writes
│   │   ├── enrollments/       submit and `enrol()` (the one way a request is filed, for a student and for staff), withdraw, waitlist position and stats, the Jira passes, keeping a student's edition, and a member's own standing (`getStanding()`, `getOwnStanding()`)
│   │   ├── courses/           the gradesheets switch: which courses are on, and switching one; `report.ts` reads a course's or a request's gradesheets and the CMS for `$lib/course-report`
│   │   ├── lessons/           lesson drafts: starting, finding, saving (by revision), discarding (by its teacher, or an admin) and filing one;
│   │   │                      opening one for its teacher; the position Finish offers first; reading the
│   │   │                      gradesheets filed for a request, and who may read one; sending a gradesheet
│   │   │                      to VATUSA, the job that tries again and alerts the training admins; who is
│   │   │                      told when one is saved; who may correct one, saving a correction, and
│   │   │                      sending it to VATUSA; voiding one and deleting its record from VATUSA;
│   │   │                      `rejudging.ts` judges a request again for a filing, a correction or a
│   │   │                      void and writes what that changes, so `gradesheets.result` stays right
│   │   ├── scheduled.ts       the cron's job list, in order, and the runner that guards each
│   │   ├── job-health.ts      records each job's last run, and alerts the tech team on a change
│   │   ├── training-flow.ts   loadTrainingContext(): the one gate for / and /enroll/tier-2
│   │   ├── jira/              Jira client, field ids, issue payload builder, live card reads
│   │   ├── cms/               the one CMS (payload) reader, through copies kept in D1
│   │   └── db/                drizzle client factory
│   └── utils/permissions.ts   training:* role vocabulary
└── routes/                    plain nested folders, no route groups
    └── students/[cid]/enrollments/[key]/report/  a request's report page: Lesson plans, and (admin) Averages, Reasons, Times

rpc/                           the npm package @indy-center/training-tools (its own package.json)
└── src/index.ts               the TrainingRpc contract: getRoster()'s and getGroups()'s answers and the binding type (types only)
```

### Roster data

This app owns roster data for the ARTCC. `roster_members` is a **mirror** of the
VATUSA roster, refreshed by cron and **soft-removed** — departed members keep
their row with `removedAt` stamped, so we can tell "never on the roster" from
"left last week". Active queries filter `removedAt IS NULL`.

`leftHomeAt` dates the end of a home membership: the sync stamps it when a home
member is absent or turns up as a visitor, clears it when they are home again,
and otherwise leaves it, so it is the first day of the current time away. It is
written with `removedAt`, so a held removal stamps neither. It is not served by
`getRoster()`.

`rosterJoinedAt` is when the sync first found a member on the roster, or found
them back after a removal. VATUSA's `facility_join` can't say that for a
visitor: theirs is the day they joined their home facility. It is null for
anyone on the mirror before the column was added (January 2027), and on a first
population. Not served by `getRoster()`.

VATUSA can answer with a short roster that looks like a valid one, so the sync
**refuses to remove more than 5 members, or 5% of the active roster, in one
run**. Everyone present is still updated and added; the removals are held (in
`sync_state`) and the job fails, which alerts the tech team. Members who come
back leave the hold. Whoever is still missing 24 hours later is removed, or
sooner if the hold shrinks to the limit. `/admin` shows a held change, with
who is held and when it applies by itself, and **Apply now** (`training:admin`)
posts the CIDs shown into `sync_state` `roster-removal-release` and syncs at
once. The sync applies early only when every CID it finds missing was in that
release; if someone else has gone missing since, the hold stays and the page
says how many more. The release is good for one run. The teacher roster sync refuses, with no
hold, to remove or take a role from more than 2 teachers at once; an admin
checks those.

Training data this app owns (certifications, endorsements, currency) keys on
`cid` **independently** and must never take a foreign key onto `roster_members`
— otherwise falling off the VATUSA roster would delete someone's training
history.

**D1 allows only 100 bound parameters per query** and the facility has more
members than that, so never write `IN (...)` over the full CID list. The sync
documents the patterns that avoid it. Tests can run code against real queries
with `testDb()` (`$lib/server/test-db.ts`): an in-memory D1 over `node:sqlite`,
with every migration applied, which throws past 100 parameters as D1 does.

### Certifications and endorsements

**This app is the certification system of record for the ARTCC.** Both kinds live
in one `certifications` table, separated by `kind`, keyed on `cid` with no
foreign key onto `roster_members`.

`$lib/certifications.ts` is the catalogue — the vocabulary, the top-down `rank`,
the prerequisites (`requires`) and the GCAP rating table — as **data rather than
branches**, so changing what the ARTCC issues is a config edit.

Note two things that bite if you assume otherwise:

- **S-LC is an endorsement, not a certification.** That is why the top-down
  "hold one certification" rule needs no exception, and why S-LC renders beside
  the ground certification for free.
- **An endorsement is only held with what it `requires`.** T2-CTR needs E-RC;
  S-LC needs S-GC or A-GC. Staff cannot grant one otherwise, and changing a
  certification revokes any endorsement that no longer fits (S-LC on reaching
  A-LC, either with no certification). Rows from before this rule are left as
  they are.
- **`rank` is the ladder; there is no `tier` field.** Tier 1 / Tier 2 are GCAP's
  terms for classifying endorsements, so the word is left to mean that.

**Rows are never deleted and there is no expiry column.** A credential is held
while `revokedAt` is null and is history once it is set, so the grant/revoke
columns are the audit trail. community-website expires certifications instead
and bumps them each sync — a difference DEV-116's cutover has to reconcile.

A **partial unique index** on `(cid, code) WHERE revoked_at IS NULL` is what
stops a member who leaves and returns being granted a duplicate.

Arrivals are granted automatically each cron run from their VATSIM rating, but
only if they have controlled in the last six months — read from VATSIM API v2,
which needs no API key. SUP and ADM are not controller ratings, so their earned
rating is inferred from logged hours and always flagged for a TA.

All grants and revocations go through `grantCredential` / `revokeCredential` in
`$lib/server/certifications/` — the arrival job, the import and the staff edit
page all call them, so there is one place to hook notifications onto later.

### Teachers

The **teacher roster** is everyone holding `ZID:INS` or `ZID:MTR` on the VATUSA
roster, kept in `teachers` by the cron — never entered by hand. Leaving
soft-removes the row. The profile this app owns (status, availability, slots)
is edited on `/teachers/{cid}`.

Each teacher holds a **qualification per course and endorsement**: No Qual,
Training, Teacher, or Teacher and Evaluator. Only the four rating-exam courses
can have an evaluator — S-GC (S1), A-LC (S2), T-RC (S3), E-RC (C1). Instructors
evaluate all four **automatically**, and are Teacher on every other course and
endorsement automatically too; an S3+ mentor may be made an S-GC evaluator
by hand; nobody else may evaluate. The cron drops any evaluator who no longer
qualifies to Teacher. `teacher_qualifications` is an all-time log — a change
ends one row and starts the next — and **six months off the teacher roster ends
every qualification**; someone back sooner still holds them.

**Slots**: `in-training` students use a slot; `rating-exam` students are listed
as assigned but do not. A teacher on **LOA** keeps their slots visible but none
count as open anywhere. On `/teachers` and in the assignment dropdown a teacher's
count is yellow with room to spare, green when exactly full, red when over their
slots, and grey with no slots set (`slotsTone()` in `$lib/teachers.ts`). On LOA
the dropdown greys it, and `/teachers` shows an orange "LOA" pill in place of the
count; `/teachers` also greys a 0 / 0 count (`slotsPill()` in
`$lib/teacher-roster.ts`). `/teachers` says when identity
couldn't be read for a teacher's initials.
Students are matched to a teacher by TRK's `Teacher`
value — their initials, or their CID while they count as having none. A teacher
can also be a student; they are never listed as their own.

**This app is the source of truth for TRK's `Teacher` and `RE Instructor`
dropdowns**, but cannot edit them: TRK is a team-managed Jira project, and Jira
has no supported API for a team-managed field's options. The cron compares them
with the roster and tells training admins what to change by hand, once per new
difference; Health (`/admin`) shows the same list while there is a line to change. `Teacher` should offer every active
teacher, `RE Instructor` every active teacher who evaluates anything.

**Initials come from identity.** A teacher's operating initials are identity's
`operating_initials`, which they set on their Indy Center profile
(`https://flyindycenter.com/profile?edit#controlling`). This app keeps no copy
and sets none: `/teachers/{cid}` shows them, with that link, and says so while
identity can't be asked rather than calling them missing. Everything that
needs a teacher's initials reads them through `readTeachers()` in
`$lib/server/teachers/initials.ts`, for every teacher, former ones included (a
card or a notice can still name them), with one lookup each
(`lookUpTeachers()`, below) kept for one request or one cron run at most.

- **No initials.** A teacher with none in identity, or one identity doesn't
  know (they have never signed in to an identity app), has none here: their
  group is held, TRK should offer their CID, and cards are matched to them by
  CID. `/teachers/{cid}` says so, with the link.
- **A pair two teachers share.** Identity lets two members hold the same pair,
  and here a pair has to mean one teacher. Among the teachers on the roster who
  hold it, the oldest keeps it: the earliest `teachers.joined_at`, then the
  earlier roster `facility_joined_at` (none counts as latest), then the lower
  CID. Every other holder counts as having no initials, their group held as
  `shared-initials`, and their page names who keeps the pair. It is worked out
  on every read, so when the older teacher leaves or changes pair the next one
  keeps it. A former teacher is never compared: they keep their own pair for
  labels that name them (`labelInitials`), and hold nobody. A card naming a
  pair that a teacher on the roster holds is that teacher's, never a former
  teacher's; a former teacher is matched by their pair only while nobody on
  the roster holds it (`readTeachers()` in
  `src/lib/server/teachers/initials.ts`).
- **A pair that changes.** The next read uses the new one. Cards and TRK
  options still carrying the old pair match nobody, and show as any value
  nobody holds does; nothing rewrites them.
- **The CID behind a name this app writes.** A request holds the CID of the
  teacher and of the examiner the app put on its card
  (`enrollments.teacher_cid`, `re_instructor_cid`;
  `src/lib/server/enrollments/held-cids.ts`), written straight after Jira
  accepts the field: assigning or changing a teacher holds the teacher's, a
  claim the examiner's, whichever value TRK's list names them by. A release
  clears the examiner's, and Change course clears both.
- **The CID behind a name on a card that is read.** Every read of a card
  (`applyIssueMove()`: the webhook, the sweep, the read-back after a step
  here) settles the CID behind `Teacher` and behind `RE Instructor` in the
  same write as the name (`heldCidAfter()` in `held-cids.ts`). An empty field
  holds nobody. A held CID stays while the card shows the value our row has,
  whatever its holder's pair is now, and when the card shows what the app
  writes for its holder (their CID, or the value TRK's list names them by):
  the read after the app's own write. Any other value is one the app didn't
  write (typed on the board, set by Edit card, filled by the CTRS read-back,
  or a name from before the columns), and whoever was held is let go: it
  becomes the active teacher whose CID it is, or the one active teacher who
  holds it as their pair in identity. A pair two active teachers hold, or
  none, holds nobody, and initials decide as below. While identity can't be
  asked about every teacher, no pair is resolved and a held CID the card's
  new value can't be checked against is let go; only a CID on the card is
  matched. A CID resolved this way stands like one the app wrote: it changes
  only when the card's value does.
- **Whose a request is.** One function says, `isTheirs()` in
  `$lib/teachers.ts`, as its teacher or as its examiner, and every check asks
  it: who may end the training, change the next lesson, edit availability and
  contact, record or release the exam, whose students `/teach` lists, who is a
  cover, who the 40% rule's assigned teacher is, whose CTRS record moves a
  card. Where the request holds a CID behind the name, that CID alone decides,
  whatever pair the card shows and whoever holds that pair now: a teacher who
  changes their initials keeps their students, and one who takes a
  colleague's pair gets nothing of theirs. Where it holds none, the card's
  value decides, by initials or CID (`isAssignedTo()`), under the rules above.
  A card read live just before a write (a release, Edit card's examiner) is
  judged by the held CID only while it still shows the value our row has
  (`heldBehind()`).
- **Identity can't be asked** (it is unreachable, answers anything but 200 or
  404, or `IDENTITY_API_CLIENT_SECRET` is unset). That is not the same as a
  teacher having none. A page shows the teacher without initials. A form action
  that matches or writes a teacher by initials (assigning or changing a teacher
  and Restore now on `/waitlist`, every `/teach` action and the training
  report, Edit card) refuses with a 503 and "Couldn't read initials from
  Indy Center sign-in. Try again in a few minutes.", before anything goes to
  Jira, VATUSA or D1, so an outage never writes a CID where initials belong.
  Assigning and changing a teacher ask the request's stage first, so at Audit
  (or a stage the action isn't for) the stage's 409 answers whether identity is
  up or not. A
  cron job that needs them stops (see [Scheduled work](#scheduled-work)), and
  every teacher's group is served on hold.

### Groups, and Discord through larry

**This app serves groups; larry does the chat system** (decisions 0044 and
0045). The app says who belongs together and what to call it — one group per
credential, held top down, and one per teacher with their students and a room
(see `getGroups()` under RPC for other Workers). larry turns them into Discord
roles and private channels, adopts existing ones by name, keeps their IDs,
renames them, deletes a teacher's a grace period after they stop being served,
and puts the roles on each member's account. The app holds no Discord role or
channel IDs, and never makes or changes a role or channel itself. Where the
rooms go, who else sees them, the grace period, and whether it is live
(`GROUP_SYNC_TRAINING`: `off`, `dry-run` or `live`) are larry's settings for
the `training` source.

Two calls go the other way, through `$lib/server/discord/larry.ts`:

- **`syncMembers(cids)`**, after a change that can move someone between
  groups: a credential granted or revoked (`setCertification()`,
  `toggleEndorsement()`, the arrival job, a finished course), and an
  enrollment's teacher or status changing (the Jira read-back in
  `applyIssueMove()`, a withdrawal, a card imported from the board). larry
  reads the groups again and syncs those members within a minute, instead of on
  its next run. Once per change, never per write: larry reads every group on
  each call. A failed call is logged and left to larry's next run; it never
  fails the write.
- **`postToGroup()`**, for the pairing message: see Notifications.

**Teachers are read from identity** by `lookUpTeachers()` in
`$lib/server/discord/identity.ts`: `GET /api/users/{cid}` for each, as the
registered client `training-api`, with one token for them all. It gives their
preferred name, initials and pronouns (pronouns for their students' `/`), and tells a teacher identity doesn't know (a 404:
they have never signed in to an identity app) from one it couldn't be asked
about. With no `IDENTITY_API_CLIENT_SECRET`, or the token refused, that is all of
them. Nothing is written to identity. Only `readTeachers()` calls it
(see [Teachers](#teachers)). Nothing else asks identity about another member.

### Timelines and the activity log

`/teachers/{cid}` and `/students/{cid}` show one log per controller, in a panel
titled **Log** ("timeline" on a page means a request's steps; the code here
keeps its older names, `getTimeline()` and `Timeline.svelte`):
roster joins and departures (every controller), teacher roster, role and profile
changes, qualification changes and certification grants and revocations. Roster
and teacher events are in `activity_log`; the rest is read from each table's own
history. `$lib/server/timeline.ts` is the only reader, because all of this is
meant to move to a **central log on identity** — that is the file to repoint.
`activity_log` also holds each change of a course's gradesheets switch
(`course.gradesheets`), under the CID of the admin who made it; no timeline
shows those.

A request's actions are logged on the **student's** CID through `logRequestEvent()`
(`$lib/server/activity.ts`), under the actor who took them: an exam claimed or
released (`exam.claimed`, `exam.released`), an examiner allowed over the 40% rule,
a placing, a discarded lesson. They show on `/students/{cid}`; the exam two also
show on the examiner's `/teachers/{cid}` (`getTimeline(…, { examiner: true })`).
A placing's reason (`detail.reason`) is read by training admins only. A changed
availability is logged too (`request.availability`, by `saveAvailability()`),
under whoever changed it, with the course and never the text.

**What happens on a request is logged for audit** (`logOnRequest()`), on the
student's CID with the request's course (`detail.course`, the line's tag).
Where a card is read (`applyIssueMove()`: the webhook, the sweep, the read-back
after a step here), what it came to hold is logged: its stage
(`request.status`, `from`/`to`), its teacher (`request.teacher`), the VATUSA
course's dates (`request.vatusa-assigned`, `request.vatusa-completed`) and a
failed exam (`request.exam-failed`). The rest is logged where it happens: a
request made (`request.made`), a student's own withdrawal (a `request.status`),
a changed course or next lesson, keep in line and its end, close for good, a
training admin's retry of a filing (`request.filing-retried`, with how it
went), a lesson started, a session report filed. A member's `roster.left` is
under the training admin when they let a held roster removal apply, and under
nobody when the cron removed them.

**Who did it is not passed down.** `locals.db` is made for each request, and
`handle` names the signed-in member on it (`actingAs()`) for any request but a
GET; a line written while that request is served is theirs (`actorOf()`). The
cron's handle and the webhook's name nobody, so a card changed in Jira, or by a
job, has no actor. A page load never names anyone: a card read back while a
page loads was not changed by whoever opened it.

**A student's earlier training is drawn, not logged.** `/students/{cid}` passes their
requests and gradesheets (`getTimeline(…, { student })`, `fromStudent()`), and
each gives lines of the Log with the course as its tag: "Requested training"
(and who enrolled them, when staff did), "VATUSA Academy course assigned" and
"passed", "Teacher assigned", "Rating exam not passed" (the card's days, shown
as a date with no time), each lesson under its teacher with its stored result,
a lesson corrected or voided, and where the request stands or how it ended on
`status_since` (`statusLine()`: "Moved to In Training", "Recommended for the
rating exam", "Moved to Needs CATP", "Moved to Audit", "Course completed",
"Removed from training", "Withdrew from training"). So every student has them
with no backfill. A request keeps only where it stands now, so stages passed
through before logging began, and changes of teacher then, have no line; from
then on each is logged, and a logged line stands in for the drawn one with the
same words on the same course that day (`withoutLogged()`). A lesson's lines
link to its gradesheet, and a request's, drawn or logged, to its page once it
has a card. The page then adds its training records (`withRecords()`): a
"Training session" line for each session VATUSA holds that no gradesheet
stands for, and a line for each exam a record carries (passed, not passed,
recommended), unless the Log already says it that day. Only records the
reader may read are added, and none when VATUSA can't be read.
`/teachers/{cid}` has none of
these. On `/students/{cid}` the Log sits under Enrollments. The
student's own `/` never reads `activity_log`. A refused action logs nothing.

**Comments** are notes staff and teachers leave about a controller (`comments`
table, `$lib/server/comments.ts`), shown in the timeline. They are never shown to
the controller they are about, on any page, and go to neither Jira nor Discord;
they cannot be edited or deleted. `maySeeComments()` is the one rule for who
reads and posts them (anyone who may open the page except the controller
themselves), and `addComment()` is the one save, called by every page's
`?/comment`. `getTimeline()` leaves comments out unless `{ comments: true }` is
passed, so a page that never asks can never show them.

### Notifications

`$lib/server/notify` queues notices on **Larry**, the Indy Center Discord bot,
over the `LARRY` service binding to its send Worker (`indy-larry`). Larry
delivers them, retrying rate limits and Discord outages. Callers say who to
tell (an audience) and what to say (a `Notice`); `NOTIFY_CHANNELS` in
`src/lib/config.ts` maps each audience to a channel **name** from Larry's
`SEND_CHANNELS` setting, which lives in the Indy-Center/indy-larry repo. A notice
never fails the change it describes: no binding, an unknown channel or Larry
being down is logged and nothing else.

| Audience          | Channel                 | Told about                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `training-admins` | `training-admin-alerts` | a new enrollment through the form; teacher availability/slot changes; a teacher going on LOA, or leaving the teacher roster, with students assigned; qualifications the rules lowered or ended; a student withdrawing; an arrival's certification that needs review; finished courses to audit; a certification held because its card is incomplete; a card at Needs CATP; a request removed because its student left the home roster; a pass, fail or Recommend filed on VATUSA that the app did not act on (a pass or fail filed by the student's teacher; a Recommend filed by someone else, or on a card with no teacher; any Recommend for a gradesheet student, with what they still have to pass; any of them naming no instructor; or a record for a Custom Training course that could be either of two); a gradesheet not on VATUSA an hour after it was saved, or too long to send; a gradesheet's card move Jira has refused for an hour; a correction VATUSA hasn't taken an hour after it was saved; a record missing on VATUSA after a correction (it isn't filed again); a voided gradesheet's record still on VATUSA an hour after it was voided |
| `instructors`     | `instructor-actions`    | a rating exam waiting to be claimed, pinging the evaluators on that course the 40% rule lets examine (read live)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `tech-team`       | `tech-team-alerts`      | things only the tech team can fix: a background job failing and recovering; a request stuck before TRK; TRK dropdown drift; cards on the board the app cannot read, including a status it does not know                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

The rating exam post is the one notice this app goes on looking after. It
carries a **Status** line ("Waiting for an examiner", then "Claimed by …") and
an **Open Teach** button, is changed in place as the exam is claimed, and is
deleted once the exam is over (`updateExamPosts` in `enrollments/announce.ts`).
A claim released, here or by clearing `RE Instructor` on the board, posts it
afresh, pinging the evaluators again, and deletes the claimed post once the new
one is out; a pass counts it as updated.
That needs Larry 1.2.0 or later.

**A status renamed on the board stops the app reading every card in it.** The
board import checks each card's status on every run and tells the tech team
once per distinct set of problems (`sync_state`, like the dropdown check), so
a rename shows up within ten minutes rather than when a student asks.

A card at Needs CATP is described as a failed exam only when it arrived from
Rating Exam; staff can also move one there from In Training.

**People are named by CID**, in a mention or a private message. Larry finds each
one's Discord account: the one they linked, else the one VATUSA holds. A mention
of someone with no account is left out, and a private message to them is
reported as not sent (`no-account`). Larry refuses a notice while it can't look
someone up, and that counts as a failure. This needs Larry 2.1.0 or later. Only
the people a notice names are pinged; nothing typed into a field can mention
anyone, and a change to a post pings nobody. **Students and teachers are messaged by the app in four cases**: a
pairing, posted in the teacher's room by larry (see [The waitlist, for
staff](#the-waitlist-for-staff)), reminders about an assigned VATUSA course,
sent privately, a roster removal or restore, sent privately to the student,
their teacher and their examiner (see [Enrollments](#enrollments)), and a
gradesheet being saved, sent privately to the student and, on a cover, their
teacher (see "Who is told when a gradesheet is saved"). Those do not use
an audience from the table above. In a message to teachers that names a
student (the exam post, a cover's gradesheet or report, a voided gradesheet, a
restore), the student's name links to the request's page
(`teacherLinkedName()` in `$lib/server/enrollments/notices.ts`); a request with
no card names them unlinked. The pairing post, which the student reads too, and
a removal, after which the page is closed, are not linked.

**Arrivals are announced once.** `enrollments.announced_status` records the last
status a request was announced at; `announceArrivals()` handles any request
whose status has moved on, however it got there, then the cron, the webhook and
each end-of-course step run it. A retake that leaves Rating Exam and comes back is
announced again. The audit notice waits until the certification is applied.

A failed job is announced when it **starts** failing and when it **recovers**,
not on every run.

The types for the binding come from `@indy-center/indy-larry-worker`.

### Enrollments

**This app owns the enrollment record; Jira owns the queue.** Submitting the
form writes an `enrollments` row and commits it, _then_ files a Student
Enrollment issue in Jira project `TRK` and writes the key back. A Jira outage
therefore delays the filing rather than losing the request — the cron retries
anything with a null `jiraIssueKey`, capped at 5 attempts.

A new request has status **`waitlist`**, which is TRK's initial status. Note the
workflow changed once during DEV-108 (a triage step in front of the waitlist was
removed), so re-verify the statuses before relying on them — and read them by
creating a test issue, not by listing the board, which hides any status no issue
is currently sitting in. The field and option ids the app uses are in
`src/lib/server/jira/fields.ts` and `src/lib/courses.ts`.

**Issues staff file by hand on the board get rows too.** Most of TRK predates
this app — the backlog was moved onto the board by hand on 2026-09-05 — so the
cron's board import creates an `enrollments` row (with `importedAt` set) for any
Student Enrollment issue no row holds, queued by its `Waitlisted` date. Those
students then see their request on `/`, are counted on `/waitlist`, and cannot file
a duplicate. An issue with no usable CID, course or date is skipped and logged
each run until someone fixes it on the board. The import is the only code that
creates rows from Jira; the sweep and webhook only update existing ones. A card
matching a request the roster removals job took off before it was filed is
adopted onto it while it is in its restore window (the window closes as
`moved-on-board`, the card's stage stands, nobody is told). Once that window has
closed, and while it is still the student's latest request for the course, the
card is left unlinked, no row is created, and the training admins are told once
per card (`sync_state` key `import-left-unlinked:<TRK key>`).

**`status_since` is the day a card entered its current status.** It is set only by
the write in `applyIssueMove()` that changes `status` (to the move's observed
time, else now), and to `createdAt` for a row the form creates. Rows that predate
it are null; the status sweep job back-fills up to 20 open ones per run from the
issue's changelog (the latest status change, else the issue's `created`), leaving
a row whose Jira read failed null for the next run. Closed rows stay null. Nothing
serves it.

**`/waitlist` shows headcounts and estimates, not measured rates** (DEV-111). Each
course's length is `estimatedWeeks` in `$lib/courses.ts` — one lesson a week,
plus 20% on the high end — and is labelled as an estimate. There is no
"you'll start in N weeks": nothing records when students move between stages,
so there is no throughput to base one on.

**Custom Training** is a seventh option on TRK's course select, for training
outside the six courses. Staff put it on a card by hand; the app imports and
shows such a request like any other, but never offers it on the form and refuses
a POST naming it (`boardOnly` in `$lib/courses.ts`). It earns no credential, and
`/waitlist` lists it only while someone is in it. **Whether it ends in a rating exam
is the teacher's choice**, made on `/teach` as they mark the training complete:
to Rating Exam, or straight to Audit. Having no qualification of its own, its
exam may be claimed by anyone who evaluates any course — still never the
student's own teacher, since the 40% rule can't tell shares for it.

One open enrollment per CID — you train one course at a time. Students can
withdraw, which comments on the Jira issue **and** transitions it to `Withdrawn`
— kept distinct from `Removed`, which is what staff do.

**A student who leaves the home roster comes off their request by themselves**
(decisions/0037, the `roster removals` job). Once their `left_home_at` is more
than 24 hours ago, an open request at Waitlist, In Training, Rating Exam or
Needs CATP (never Audit) that is not **kept in line** is removed: the card's
`Removal Reason` is set to Roster removal, the card is
commented on ("Left the ZID home roster on … restored to … if back on the home
roster by …"), moved to Removed and read back, then the row is stamped with
`roster_removed_at`, the stage it left, the student's `left_home_at` and
`restore_by` (30 days after leaving). Jira refusing the reason is logged and the
removal goes on; refusing the comment or the move leaves the row for the next
pass. A request not yet filed is stamped and set to `removed` here; neither the
reconcile nor `/admin`'s Retry ever files it, and `/admin` does not list it as
unfiled. The rule is `$lib/roster-removal.ts`. While
`roster_removed_at` is set and `restore_closed_at` is not, the request is **in
its restore window**: it still counts as the student's open request (so they
cannot file another, and `/` says it is paused), but not as waiting, so the
people behind it on `/waitlist` move up. The training admins are told, and the
student, the teacher (if at In Training) and the examiner (if one had claimed it)
are messaged privately; anyone with no Discord account linked or whose message
was refused, initials that match nobody on the teacher roster, and a student who
chose email are named in the admins' notice instead. **A request whose student left more
than 30 days ago** when it comes due (on the first run, after Stop keeping in
line, or after Jira refused its removal for a month) has no window left: it is
removed and closed at once, as `expired`, with one summary per pass for the
admins and no DMs.

**A student back on the home roster gets the request back** (`roster-restores.ts`,
the same job, before the removals). A request in its window whose student is on
the mirror as `home` again is moved off Removed to the stage it left (by the
transition named `Restore to <stage>`, or `Needs CATP`, which TRK offers from
Removed only), its `Removed` date cleared and a comment added ("Back on the ZID home roster. Restored to …"), then
read back and finished: the restore columns cleared, `announced_status` set so
it is not announced as an arrival, `createdAt` untouched so it is back at its old
place. In Training whose teacher is off the teacher roster or on LOA goes to
Waitlist instead, with `Teacher` cleared on the card once it has moved. An
unclaimed Rating Exam gets a fresh exam post; a claimed one keeps its examiner.
Jira refusing leaves the row and the card as they were for the next pass, and
the training admins are told once per request (`restore_refusal_told_at`). A
refusal for a card that has already left Removed (another restore got there
first) is not counted as one. **A card moved off Removed any other way**
counts the same: at Waitlist, In Training or Rating Exam (or Needs CATP, if it
was removed from there) it is finished as restored, and kept in line by the
board (`kept_in_line_by` null) if the student is still away; at Withdrawn,
Audit or Completed, or Needs CATP from another stage, the window closes as
`moved-on-board` and nobody is told. The
training admins, the student, the teacher it was restored to and an examiner
still on the card are told. Until the pass runs, `/` tells a returning student
the request is being restored, and they cannot enroll again.

**A window that runs out is closed** (`roster-expiry.ts`, the same job, after the
restores and before the removals). A request in its window whose `restore_by` has
passed gets `restore_closed_at` and `restore_closed_reason = 'expired'`; the
training admins get one line, Jira is not touched and the student is not told.
A student who is back on the mirror as `home` is never expired: if Jira is still
refusing their restore at `restore_by`, the window stays open and the restore
keeps retrying until it goes through or they leave again.
Once closed it counts as open no more, so the student may enroll again, at the
back of the line, and it is never removed or restored again. In the same place the
job clears `kept_in_line_at` and `kept_in_line_by` on an open request whose student
is on the mirror as `home` again, so a later departure counts from scratch.

**The form offers the next course in the student's progression, and sometimes
one beside it.** It comes from the certifications this app holds, walking the
`rank` ladder and each credential's `requires` — so an advanced-ground controller
is sent to S-LC before A-LC, because A-LC requires it. Where an endorsement the
ladder needs later is already open to them the order is theirs: a simple-ground
controller is shown S-LC and A-GC side by side, S-LC first and selected
(`options` in `resolvePlacement`). It is recomputed server-side on submit, and a
POST naming any course not offered is refused. (DEV-119 originally let the student
pick any course and flagged the difference to staff; that was reversed when `/`
became the one student view.) Someone the app
has placed wrongly needs their certifications corrected before they can enroll.

The student must accept the terms in `agreement.md` to submit. The enrollment
records **when** and **which version** (`agreedAt`, `agreedTermsVersion`), since
the wording will change and an acceptance date alone cannot say what was agreed.

### The waitlist, for staff

`/waitlist` is one page for two audiences. Every signed-in member sees their
own place, if they are waiting, and the counts per course. Someone with
`training:students:manage` (which `training:admin` covers) sees their own place
and then the staff sheet in place of the counts. Staff can be on the waitlist
themselves.

**The sheet's rows are loaded only for that role, not hidden from everyone
else.** The page is open to every member and the rows name people, so the load
never reads them without the role; `page.server.test.ts` pins that.

**Staff enrol a controller** at `/waitlist/enroll` (Enroll a controller, linked
from the sheet's header). The controller is anyone on the roster, home or
visiting; the course any a student can enrol in; contact by Discord or email;
availability optional, stored empty if left so (the student may fill it on `/`).
No reason is asked. Saving is `enrol()` (`$lib/server/enrollments/enrol.ts`),
the same function `/`'s `?/enroll` calls: it reads the student's standing
(`ownStanding()`) and refuses when a request is open to them (paused counts, Audit
does not; "<name> already has an open request for <course name>.", the course by
name as Change course's refusal has it), then files the row, the card, the earlier-VATUSA-pass check and the
training admins' notice. The row keeps who enrolled them (`enrolled_by`), which the
card and the notice say, and the terms agreement stays empty. A student who chose
Discord is messaged. What a student would be held to only warns
(`$lib/enrol-warnings.ts`): what the course asks for, their next course, and
consolidation hours; "Their hours can't be checked right now." when VATSIM can't be
asked.

**The sheet lists every request staff are still working**, grouped by course in
the order the courses are taken: on the waitlist, in training, at the rating
exam, and needs CATP. Audit has its own page and closed requests are left out.
Chips along the top switch a status off, and a dropdown narrows to one course.

**Contact** is a way to reach the student by the means they chose: their email
address, or for Discord a link to their Discord profile (`discord.com/users/<id>`,
where Message opens a DM), from the Discord id VATUSA has linked to them in its
roster record. Where we hold neither, it names the means alone. `/teach` gives
a teacher the same for each of their own students, under the student's
availability.

What staff do from a row:

- **The VATUSA written course**, for the three courses that need one assigned
  (S-LC → S2, T-RC → S3, E-RC → C1; `$lib/vatusa-academy.ts`). **Assign** dates
  `VATUSA Course Assigned` on the card and assigns the course on VATUSA itself
  through its API, in the name of the facility's TA — or the ATM when there is no
  TA. VATUSA emails the student. S-GC has none: the basic exam is passed before
  anyone joins a facility.
  Someone who has **already passed** the exam — for another facility, or on an
  earlier request — is not enrolled again: their transcript is read when they
  file the request and again when Assign is pressed, and the card is dated as
  completed with the day they passed (`recordEarlierVatusaPass`).
  Once it is assigned the student has 30 days: they are messaged privately on
  Discord when it is assigned, with 22 and 16 days left, and when the time is up
  (`$lib/vatusa-reminders.ts`, `sendVatusaReminders`). The training admins are
  told when the time is up, and get any reminder for a student with no Discord
  account linked to pass on.
- **Assign a teacher**, for someone on the waitlist. The dropdown lists active
  teachers qualified to teach that course, most open slots first. Choosing one
  sets `Teacher` and `Teacher Assigned` on the card and moves it to In
  Training. It is refused until the written course is passed, where there is one.
- **Change the teacher**, for someone who already has one. Only `Teacher`
  changes; the card stays where it is.
- **Either way the pair is told, straight away.** larry posts in the teacher's
  room (`postToGroup()`, the group `teacher:<cid>`), giving the student the room
  first, and mentions both, with who they are paired with, the course, how the
  student prefers to be reached (never an email address) and when they can
  train, with the teacher's own message to their students if they have written
  one on `/teachers/{cid}` (`announcePairings`, `pairing-message.ts`). It is a
  plain notice: larry escapes it, so nothing the student typed can ping anyone.
  If larry says the room doesn't exist yet (`no-room`) or its group sync isn't
  live (`not-live`), the pairing waits unannounced for a later pass.
- **Withdraw** (the student is giving it up) or **Remove** (staff are ending
  it). The card moves to Withdrawn or Removed, kept apart so a report can tell
  the two; either closes the request. Either way the card's `Removed` date is
  filled in — see below. Remove asks why, with no default: No response, Not
  eligible, Duplicate or mistake, or Other (`Pick a reason for removing <name>.`
  if none is chosen, and nothing is written). The reason goes in the card's
  `Removal Reason` before the move, and the comment names it (`Removed by <name>: <reason>.`).
  The fifth reason, Roster removal, is set only by the roster removals job; a
  withdrawal has no reason, and a card dragged to Removed on the board has none.
- **Change next lesson**, for a gradesheet student in training: any lesson plan
  of their kept edition that is not an exam, even once every plan is passed.
  The student sees it on `/`; neither they nor their teacher is messaged, and
  the card is not touched. Their row shows that lesson in place of "In
  training", with "Repeat" when it has been taught before.
- **Change course**, on the waitlist alone (`Only a student on the waitlist can
change course.` at any other stage): any other course. The date joined and
  place stay. The card is written first, the `Course of Training` and, unless
  both courses need the same VATUSA exam (`keepsWrittenCourse()`), the cleared
  written-course dates together, with a comment naming who; our row follows once
  Jira has accepted (a card read doesn't apply the course), and Jira refusing
  changes nothing. A request not filed yet changes its row alone. The dates and
  reminders sent clear, and so do a kept edition, its passes, a placing and the
  plans it credited, the next lesson, and the CIDs held behind the teacher and
  the examiner; for a request back from Needs CATP
  (`gradesheets_ended_on` set), the day gradesheets ended and the day a teacher
  was assigned clear too, so the new course gets gradesheets, and the same card
  write empties the card's `Teacher Assigned` field, or the next card read would
  give the day back; an open lesson draft is deleted, and
  the request's `revision` moves on, so a Place dialog opened before is refused
  as stale. The dialog warns of each thing lost (`courseChangeWarnings()`:
  written-course dates, a placing and its credit, a kept edition). Enrollment
  details on the request page has the same change as a **Course** select after
  Stage (`courseField()`): open on the waitlist, where it saves through this
  action and shows the same warnings; disabled elsewhere with "Cannot be changed
  after training has started." Refused when they already have an open request for the course
  (`They already have an open request for <course>.`, by `isOpenToStudent()`).
  The student isn't messaged and requirements aren't checked.
- **Place at a lesson plan** (`?/place`: `plan`, `why`, and the request's
  `revision` as the page read it), on the waitlist or In Training, with the
  switch on or off; never once gradesheets ended (`They finish on training
reports after Needs CATP.`), nor at Rating Exam (`Place at a lesson plan is
for a student on the waitlist or in training.`). The edition is the kept
  one, or the course's current one, which placing keeps; either needs a number
  on every grade point (`<course> has no published edition with a number on
every grade point, so no one can be placed yet.`). Any plan that is not an
  exam; the reason is required (`Say why.`) and for staff only. Every plan
  before it that is not an exam is credited (`creditedBefore()` in
  `$lib/passing.ts`) and it becomes next; placing again replaces the credits,
  either way, and passes are never touched. Saved in one write with who and
  when (`placed_*`, `credited_plan_ids`), guarded on `enrollments.revision`,
  which each placing moves on by one: a placing from an older revision is
  refused (409, `This request was changed since you opened it. Reload to see
it.`) and nothing of it is written. Then the card is noted, without the
  reason (`Placed at <code> by <name>. The lesson plans before it are
credited.`); Jira down loses only the note. `$lib/placing.ts` and
  `$lib/server/enrollments/placing.ts`. Offered on a request's page and in
  each row's menu on `/waitlist` (the menu's "Place at a lesson plan": Start
  at, and Why, one dialog, `PlaceDialog.svelte`), for the same people: where
  the stage allows it and that edition reads and is fully numbered
  (`staffPlacing()` in the student-actions module, which `/waitlist` reads for
  each row as `row.place`); the page's Training panel shows "Placed: At
  <code>, <date>.", with the reason to staff only.
  **Credit counts wherever a pass does:** `settledPlans()` in
  `$lib/passing.ts` is the passes that count plus the plans credited, read by
  ending the course (`courseEndRefusal()`), the next lesson (`/`, `/teach/lesson/new`),
  Finish's endings and next, the student's timeline ("Credited"), and `/`'s
  withdraw warning that passed lessons don't carry over; the report page's
  Lesson plans shows a credited plan as "Credit", and the request page's Training panel's
  "Passed: n of N" counts it (`passedOf()`).
- **Discard the open lesson** (`?/discardLesson`: `id`, and `lesson`, the
  draft's id), for a training admin alone (anyone else is sent to `/`), on an
  open request at any stage but Audit. The draft is deleted in one write
  (`discardOpenDraft()` in `$lib/server/lessons/drafts.ts`), by its id and
  whatever its revision: the admin sees only its plan and teacher, which a
  save never changes. One filed or discarded meanwhile is refused (404,
  `That lesson has been filed or discarded. Reload the page.`); filing deletes
  its draft in the same batch as it saves the gradesheet, so a lesson is
  either filed or discarded, never both. Its teacher is messaged on Discord
  with its plan and who discarded it, never its content
  (`tellLessonDiscarded()` in `$lib/server/lessons/told.ts`), unless they
  discarded it themselves. The page's Training panel shows each open lesson to
  a training admin ("Open lesson: <code>, <teacher>"), and the menu a "Discard
  the open lesson" for each, asked first.

**Which actions a stage allows is one rule**, `staffOffers()` in
`$lib/staff-actions.ts`, re-exported by the student-actions module
(`$lib/server/enrollments/student-actions.ts`) with `staffActions`, which
`/waitlist` and a request's page both spread. A row offers what it allows, and
each action refuses by the same rule (`staffRefusal()`) before anything is
written: a teacher is assigned only on the waitlist and changed only after it
(409, today's wording), the next lesson changed only as above (409, `Change
next lesson is for a student in training with gradesheets.`), and a closed
request is gone (404). **At Audit every action refuses** (409, `This request is
at Audit, so it can only be completed.`, decisions/0050), keeping in line
included; Edit card refuses a stage change there with the same line.

**Some fields follow the card, not the button.** Whether the move was made here
or on the board, the app stamps them when it sees the card move
(`fieldsForMove`, `dateCardMove`), in one write per move:

| Move                                 | Field                | Value                       |
| ------------------------------------ | -------------------- | --------------------------- |
| into In Training                     | `Teacher Assigned`   | the day, if empty           |
| to Removed or Withdrawn              | `Removed`            | the day, if empty           |
| In Training → Rating Exam            | `Recommended for RE` | the day, if empty           |
| Rating Exam → Needs CATP             | `RE Failed`          | the day (latest), see below |
| Rating Exam → Audit, or → Needs CATP | `RE Attempts`        | the card's count + 1        |
| Removed → any open stage             | `Removal Reason`     | cleared                     |

"If empty" keeps a date entered by hand. `RE Failed` is kept when the card's is
already on or after `Training Completed`: that dates this exam, as the CTRS
read-back writes it from the session day before the move, while an earlier
attempt's fail is always before the retraining's `Training Completed`. Leaving Rating Exam for Removed or
Withdrawn is not an attempt. Each move is seen once however many deliveries and
sweeps report it, so an exam is counted once; a write Jira refuses is logged
and not retried, so the count can run short, never long.
`Training Completed`, `RE Completed` and `Certificate Updated`
are still stamped by the step that earns them, because the certification is
held on a card that reaches Audit without them.

**Reading a card also keeps four things on the request**, in the same write
that applies it (`applyIssueMove`, and the board import's insert), so the
webhook, the sweep, the read-back after a step here and the import all do it:

- **Teacher assigned** (`teacher_assigned_on`): the card's `Teacher Assigned`,
  or the facility day the card is seen to move into In Training when the card's
  is empty at that read. The first value is kept. An open request with none is
  filled at its next read; a closed one stays empty.
- **Gradesheets end** (`gradesheets_ended_on`): the facility day the card is
  first read at Needs CATP. For that request for good.
- **RE Failed** (`re_failed_on`): the card's `RE Failed`, the latest failed
  rating exam's day, as each read has it (an imported card's at its first read
  after the import); empty when the card's is. It shows as "Rating exam not passed" in the request's steps (the
  student's `/` and the request page's Timeline) and on the student's page timeline.
- **The edition** (`edition_id`, `edition_number`): the course's current
  edition, kept the first time the card is read as In Training with a teacher,
  when before that read the request was on the waitlist or had no teacher, and
  the course's gradesheets switch is on at that moment. A card filed by hand and
  imported already In Training with a teacher counts. It is never added by a
  change of teacher, by a return from Needs CATP (or any read after gradesheets
  ended), or by a move out of Removed, which is a restore. Once kept it is never
  changed or cleared: not by a change of teacher, a return to the waitlist, or
  the switch going off.

A request with an edition is a **gradesheet student's**: `isGradesheetStudent()`
in `$lib/gradesheet-student.ts` is the one place that says so, and
`getKeptEdition()` in `$lib/server/enrollments/edition.ts` reads the edition
from the CMS by its id (see Teacher resources).

The write only marks the request as owed an edition (`edition_owed_at`); the
reader then asks the CMS for the current one and keeps it (`keepOwedEdition`;
after the response, for the webhook). If the CMS can't be read and no copy is
kept, or its settings are unset, the request stays owed, and the `owed editions`
job keeps the edition that is current when it can, whether or not the switch
is still on. While a course's edition can't be read, the job fills the other
courses first and reports how many requests are still owed without failing; it
fails, so the tech team is told, only once the CMS has been unreadable for an
hour. A course the CMS says has no published edition leaves its requests owed,
and the job reports it once a day.

**Passing is picked up automatically.** The cron reads the VATUSA transcript of
everyone whose course is assigned and not yet passed, and dates
`VATUSA Course Completed` with the day they first scored 80% or more. **Mark
passed** on the page is the fallback.

Both dates, and **availability**, are read back from the card like `Teacher`.
Most cards were filed by hand and never came through the form, so the card is
the only place their availability is; an empty card never erases what a student
typed here.

**Left the roster** (decisions/0037; `roster-admin.ts`) sits below the sheet,
and only when a request is in its restore window: student, course, the stage it
left, teacher, left-home date and `restore_by` (facility days), soonest
`restore_by` first. **Restore now** runs the job's restore for that request at
once; if the student is still away it is also kept in line by the admin who
pressed it, and the card's comment says so. Jira refusing shows `TRK refused
"Restore to …": … Has the transition been added to the board?` and changes
nothing. **Close for good** ends the window as `closed-by-admin`, without
touching Jira, and the training admins get the expiry's line saying who closed
it; it is refused once the card has left Removed, which the next pass finishes
as a restore. On the sheet, a request whose student is off the home roster and not yet
removed has **Keep in line** in its menu (the job then skips it), and a kept
one is labelled "Kept in line by <admin | the board>" with **Stop keeping in
line**, after which the next pass removes it if the 24 hours have passed (and
closes it at once if 30 days have). Each
action checks the role itself and writes only while the row still holds what
the button was for, so a second press, or a second admin, gets a refusal ("This
request is no longer waiting to be restored.", "Already removed. Use Restore now
instead.") rather than acting twice.

**The page is Centerline's.** The sheet is a table from `md` up, one line above
each student and none inside, with their availability under the row only while
they are on the waitlist; below `md` it is a stacked list, a card per course.
A student's name opens the request's page (`/students/{cid}/enrollments/{key}`).
Left the roster is a table of its own that scrolls on a phone.

The page is built from small pieces in `src/routes/waitlist/`: `ManagePanel`
(filters, both layouts), `LeftTheRoster`, and per row `VatusaCourseCell`,
`TeacherCell` and `RowMenu`. What a row offers is `rowActions()`
(`row-actions.ts`), read only from the row's `offers` and what each step needs
besides its stage; nothing on the page decides a stage. The grouping, filtering
and counting are plain functions in `$lib/waitlist.ts`.

`VATUSA_API_KEY` is ZID's facility key. Without it nothing is assigned on VATUSA
and no transcript is read; the buttons still date the card. The deploy sets it
from the `ENV_VATUSA_API_KEY` organisation secret. The VATUSA calls were written
from its API description and public source and **had not been run with a real
key** when this was written.

### Training reports (CTRS)

**File training report**, beside each student on `/teach`, opens
`/teach/report/{enrollment id}` with the student and the instructor already
filled in. The teacher gives when it started (one date and time box in their
own zone, read back in Zulu, sent as UTC in `start`), duration, position,
where it took place, an optional progress rating (1–5), a lesson
number (put in front of the notes as `[A-GC-2]`, since VATUSA has no field for it),
and notes (sent as HTML paragraphs, `notesHtml`, because VATUSA shows notes as HTML and
plain line breaks would be lost); the report is filed in VATUSA's training records in their name
(`POST /v2/user/{cid}/training/record`, `fileTrainingRecord`).

- **Who may file one** is `reportRole` in the student-actions module
  (`$lib/server/enrollments/student-actions.ts`), for a student at In Training,
  Rating Exam or Needs CATP, never on their own request: the assigned teacher,
  the examiner on the card, or a cover, any active teacher qualified on the
  course (any teacher for Custom Training). Offered wherever the module offers
  it (`teacherOffers().report`), and checked in the load and again in the
  action. A cover's report can't end the training or give an exam result: those
  are not offered, and `checkReport` refuses them.
- **A cover's report tells the assigned teacher** by private Discord message
  (`tellCoverReport`): who covered, the student, when, the position, and a link
  to VATUSA's records for the student. Sent once VATUSA has the report; none
  when the student has no assigned teacher, and none in test mode.
- **A report can end the training.** The teacher whose training it is gets a
  tick box worded for the course (`finishChoices`): **Recommend for a rating
  exam** where the course ends in one, **Mark the course complete** where it
  does not, and both for Custom Training. Ticked, the report is filed first —
  flagged on VATUSA as a recommendation (`ots_status` 3) in the first case —
  and then the card is moved (`completeTraining`). If the card cannot be moved
  (or the step finds it isn't theirs after all) the report still stands, and
  `/teach` says to ask a training admin to move it. A teacher who filed the
  report on VATUSA's own site instead uses **Mark training complete** on
  `/teach` (below).
- **A rating exam result** (passed / not passed) is offered only to the
  examiner on the card, at the exam stage, and only when the 40% rule lets them
  examine (by the saved shares; the step reads them live again). Filing one
  **moves the card**: passed to Audit (`completeExam`), not
  passed to Needs CATP (`failExam`).
- **The card is dated with the session's facility day**, worked out from the
  report's `start`, not the day it was filed: a session at 02:30 Zulu is dated
  the day before. That is `Training Completed` for a ticked report,
  `RE Completed` for a pass, and `RE Failed` for a fail, written before the
  move.
- **The position is picked from the CMS catalogue's positions** (retired ones
  left out), read once by the page's load (`getCataloguePositions`, see
  Teacher resources for the read), each shown as its short name and callsign;
  search matches either. A callsign typed the way VATUSA takes it
  (`POSITION_PATTERN`) that the catalogue doesn't list is offered "as typed",
  so a relief login or another facility's position is never refused. With the
  catalogue unreadable the list is empty and only typed callsigns are offered;
  the failure is logged. The callsign is what's sent.
- **The form is checked against VATUSA's rules first** (`checkReport`), so the
  teacher hears everything wrong at once: each problem names its field, the
  page lists them above the form as links to their fields, shows each at its
  field and focuses the first. A refusal of the whole report (no key, initials
  unavailable, VATUSA's answers below) is one alert, focused, with the form
  kept as typed.
- **Before a report that moves the card**, in live mode, the page asks for
  confirmation (`reportConfirmation`).
- **Filed**, the action raises a toast ("Training report filed with VATUSA
  (record …)", and that the enrollment was updated when the card moved) and
  goes back to `/teach`, adding `card=stuck` when the card didn't move and
  `evaluate={cid}` after an exam, for `/teach`'s alerts.
- **Nothing is stored here**: the record is VATUSA's.
- **An unsent report is kept as a draft in the teacher's browser**
  (`localStorage`, one per request), so the form can stay open through a
  session and survive a refresh. It is cleared when the report is filed. The
  last-session tick and the exam result are not kept. A draft saved before the
  form took one start (`date` and `time`) gets its start from them when both
  are valid; else they are dropped and the rest kept (`reportDraft`).

`CTRS_SUBMIT` is `live`: reports are filed with VATUSA. Set it to `test` and
VATUSA checks the report and answers as it would, but saves nothing and moves
no card, and the page says so.

Every call to VATUSA's training records goes through
`$lib/server/vatusa-records.ts`: list a student's (`listTrainingRecords`), file
one (`fileTrainingRecord`), find one by a link in its notes
(`findRecordByLink`), update (`updateTrainingRecord`) and delete
(`deleteTrainingRecord`). It owns the API key and test mode, and decides what
counts as filed:

- **Filed** is a 2xx with `data.status` "OK" and an id. Anything else is
  refused, with VATUSA's message where it gave one. In test mode, filing is
  sent with `test=1` and an OK, id or not, counts as checked; update and
  delete are not called at all (VATUSA's delete ignores `test=1`).
- **No answer within 10 seconds** is a network failure, as is the network
  failing. The training report then keeps the form filled in and says
  "VATUSA may have this report. Check its records before sending it again."
  (502), and moves no card. A 200 that isn't OK or has no id is a refusal:
  "VATUSA refused the report: …", or, with no message, "VATUSA didn't say it
  kept the report. Check its records before sending it again."
- **An update** always sends the date and the notes (from the record as listed
  when not changed), with no newlines in the notes. VATUSA can't set the
  location to classroom or clear a score or the notes: those changes are named
  back to the caller and the rest are sent.
- **Find by link** lists the student's records and returns this facility's one
  whose notes hold the link whole (not as the start of a longer link), or none;
  a list that fails is an error, not none.
- **For a page** (`readTrainingRecords`), the list goes through
  `$lib/server/vatusa-cache.ts`, so VATUSA isn't asked on every page load. A
  copy is kept in the Workers Cache API (`caches.default`, under a made-up
  `https://vatusa-cache.invalid/…` address) and given to every viewer for 15
  minutes; within a Worker instance only one request per controller is in
  flight, and a load that finds one waits for it. When VATUSA refuses and a
  copy is kept (for a day), the copy is shown instead. Each request to VATUSA
  is logged by its path, without the key or the answer.

The **Training records** panel on `/students/{cid}` lists every record the
controller has, newest first, ten to a page; another facility's are for
training admins only. Each opens in a popup with its notes, cleaned to the
tags VATUSA keeps (`$lib/server/ctrs-notes.ts`: no attributes but a link's web
or mail address, no images, scripts dropped whole). When VATUSA can't be read
and no copy is kept, the panel says so and the rest of the page loads.

`/teachers/{cid}` has the same panel (`TrainingRecords` with `person="student"`:
each row and the popup name the student, linking VATUSA's page for them) for the
records that teacher has filed at Indy Center, all time. They come from the
facility's one list (`readFacilityRecords`, `GET /v2/facility/ZID/training/records`,
unpaged), through the same cache, so every viewer of every teacher's page shares
one request per 15 minutes; a record filed or changed shows up to 15 minutes
late. A former teacher's page has it too. It also lists every gradesheet the
teacher filed, on any request and whatever course it is on now, voided ones
included (`teacherPanelGradesheets()`, `readTeacherRecordsPanel()`): the same
rows as the request page, each linked only where `gradesheetReader()` lets the
viewer read it. A gradesheet whose record VATUSA holds stands for that record.
While VATUSA can't be read the gradesheets still list, under the line saying so.

### Lessons

A teacher teaches a gradesheet student's lesson from a **draft**. Setting one up
is `/teach/lesson/new?student={cid}`. It opens to a teacher on the roster and
active (not on LOA), qualified as teacher or evaluator on the course
(`mayOpenRequest()`), for a student who is not them, whose request is at In
Training or Rating Exam, has kept an edition and whose gradesheets have not
ended (`mayTeachLesson()` in `$lib/lesson-setup.ts`). Anyone else gets a 404. A
teacher who isn't the one on the card is **covering**, and the page says so;
while identity can't be asked for teachers' initials, which say whose student
it is, it answers 503.

- **Lesson:** any lesson plan of the student's kept edition (`getKeptEdition()`)
  but an exam. Their next is chosen: the one the last filing kept on the
  request, while the edition still has it and it isn't an exam, else the first
  that isn't passed. The form says when the plan is a repeat (one already
  taught, with the outstanding items it left, or "already passed"), practice at
  Rating Exam, or ahead of or earlier than their next.
- **Where:** asked only when the plan names several places; one that names none
  may be taught in all three.
- **Scenario:** in the sweatbox, when the plan has scenarios (retired ones are
  not offered), one is required, and a difficulty when its events have more
  than one.
- **Start** makes the draft and opens `/teach/lesson/{id}`; nothing is saved
  before it. A teacher with a draft open for the request goes to it instead,
  from the page or from Start.
- With the CMS down and no copy of the edition kept, the page says "Lessons
  can't be started right now: the course can't be read." and Start refuses.

`lesson_drafts` holds the drafts, one per teacher and request (a unique index);
two teachers may each have one for the same student. Each row is the plan, where,
the scenario and difficulty, when Start was pressed, the edition's `updatedAt`
then, the plan and scale as they were then (`plan_as_started`) and as the
edition last had them when the lesson was opened (`plan_last_seen`, written by
`readLesson()` alone, never moving the revision), what has been done so far
(`content`: the outline's ticks and the tasks' grades), and a `revision` that
counts saves. `$lib/server/lessons/drafts.ts` writes it, and `readLesson()` in
`open.ts` that one column.

The lesson itself is `/teach/lesson/{id}`, opened only by the teacher who
started it while they are on the teacher roster (anyone else, a removed teacher
included, gets a 404). A teacher taken off the student, or the student reaching
Needs CATP, doesn't close it.

- **The bar:** the lesson plan, the student, a timer from Start against the
  plan's time, and the Grading Scale. On a wide screen the plan (the scenario,
  then Outline, Scenario and Resources) sits beside the tasks; below `md` they
  are four tabs, Tasks first.
- **Grading** (`$lib/grading.ts`, plain functions): each plan task with a
  knowledge or skill statement takes one grade, a radio per point of the
  edition's scale by its label, or Not observed, and an optional comment;
  others are shown without. A grade is kept by the point's place, with its
  number and label. Below the plan's minimum (its place on the scale) a Reason
  (Knowledge, Skill, Situational awareness, Decision making) and the comment are
  required to file; raising the grade clears the reason and keeps the comment.
  "Set all to {minimum}" sets every task (on a repeat, only the outstanding
  items), asking first only when it would change a grade or not observed
  already given; comments stay, reasons clear. "Mark the rest not observed"
  marks every task with no mark, leaving tasks already met on a repeat blank.
  The heading counts the tasks graded, and on a repeat the outstanding items,
  with an "Already passed" chip that hides the tasks met before and not graded
  now. A lesson is a repeat once a gradesheet is filed for its plan on the
  request; here every filed lesson counts as earlier, and Finish goes by the
  Start it is given.
- **Passing, outstanding and next** (`$lib/passing.ts`, plain functions) is the
  one place that decides them; nothing else compares a grade with a minimum to
  say what passed. A lesson's result follows from every task on it
  (decisions/0054): any task graded below the minimum, optional or required,
  makes it not passed; otherwise a required task with no grade there (blank or
  not observed), and not met by its latest grade in an earlier lesson, makes it
  incomplete; otherwise it passes. An optional task with no grade changes
  nothing. Like not passed, incomplete leaves the plan outstanding. Earlier and
  latest go by the lesson's start, not by when it was filed. A pass is earned
  once and stands after a worse repeat, which is then neutral: neither passed,
  not passed nor incomplete. Each lesson is
  judged on the lines and minimum it was filed with, so an edit to the edition
  changes no result (`standing()`, `lessonResult()`). Outstanding items are the
  required tasks of the plan as it is now whose latest grade is below the
  minimum as it is now, or that have none (`outstandingOn()`, and `earlierOn()`
  for grading a repeat). Only the edition's own lesson plans count, never an
  exam: a plan added must be passed, one taken out no longer counts
  (`countingPasses()`, `plansOutstanding()`). Next is preset to the following
  lesson plan on a pass, or after the last the first still outstanding, and to
  the same plan otherwise; a plan no longer in the edition presets the first
  outstanding one whatever the result (`nextPreset()`); any lesson plan that is not an exam
  may be chosen (`mayBeNext()`).
- **A result's words** are `$lib/lesson-result.ts`'s, the one map every page,
  notice and VATUSA record reads: "Passed" (a green badge), "Not passed"
  (orange), "Incomplete" (yellow), and "Already passed" (grey) for a repeat
  short of a plan already passed; a sentence uses the same words in lower case.
  A lesson plan's standing on the request page is badged from it too.
- **Saving:** each change goes to the server within half a second through
  `?/save`, with the revision the page last had; a copy waits in the browser's
  `localStorage` until the server has it, and a failed save is tried again every
  five seconds (`$lib/lesson-draft-saver.ts`). A save from an older revision, as
  from a second tab, is refused with "This lesson was changed in another tab.
  Reload to carry on." Opening the page with a copy made from the latest
  revision that says something else restores it and says so.
- **Edition changes:** the plan is read from the kept edition as it is now, and
  the page lists what changed since Start (`planChanges()` in
  `$lib/lesson-draft.ts`). A retired scenario stays chosen. With the edition
  unreadable, or the plan gone from it, the plan as it was when the lesson was
  last opened with it (`plan_last_seen`, else Start's copy) is shown, and can
  still be graded and filed. A task taken out of the plan takes its grade with
  it (the list names it, a task added after Start included); one added arrives
  blank; a changed minimum applies at once. While the edition can't be read, no grade is dropped.
- **Discard this lesson** asks first, then deletes the draft and goes to
  `/teach`.
- **Finish**, in the bar and under the tasks, sends what is waiting at once,
  waits until the server has it (`DraftSaver.settle()`, through saves that
  fail), and opens `/teach/lesson/{id}/finish` read afresh.

**Finish** is `/teach/lesson/{id}/finish`, opened like the lesson only by its
teacher. Its rules are plain functions in `$lib/lesson-finish.ts`
(`checkFinish()`), run by the page as the teacher types and again by File. It
answers 503 while the edition or the catalogue can't be read.

- **To fix,** each linking to its task or field, and stopping File: a required
  task with no mark ("needs a grade, or not observed"; on a repeat only when no
  earlier lesson met it), a grade below the minimum with no reason or comment,
  a comment or the general comments with a character outside the basic plane
  ("VATUSA can't keep emoji: take it out."), and no position ("Pick the
  position the lesson was worked on.").
- **Result:** passed, not passed, incomplete, or on a repeat that falls short
  of a plan already passed, none of them: the request's lessons judged again
  with this one among them (`rejudged()`), as File stores them. Not passed and
  incomplete are each a caution headed by the result's label.
- **Next:** preset by `nextPreset()`; any lesson plan but an exam may be chosen.
  It, whether everything is passed and the endings below follow the plans
  passed once this lesson is filed, not this lesson's result alone: a start
  typed in before a lesson already filed can pass that lesson, and so the plan,
  though this one falls short, and the plan after it is then offered.
  A plan no longer in the edition presets the first outstanding plan. With
  nothing to preset (nothing outstanding: a pass that leaves nothing to teach,
  or a completed course) none may be chosen.
- **Ending the course** (decisions/0049): once this lesson leaves every lesson
  plan that isn't an exam passed or credited, Next also offers the assigned
  teacher, while the request is In Training, "Recommend for the rating exam",
  or "Training complete" where the course has no exam (Custom Training offers
  both). Where filing this lesson passed the last plan and the course ends one
  way, it is preset. A cover is offered neither and told "Every lesson plan is
  passed. Only {teacher} can recommend them for the rating exam." ("…can mark
  their training complete." with no exam); File refuses an ending not offered
  ("Choose a lesson."). Teachers are matched by identity's initials, so while
  they can't be read nothing is offered. The gradesheet keeps the ending
  (`ends_course`) and no next; its record is sent with `ots_status` 3 for a
  recommendation (see "Moving the card" below).
- **Start** is when Start was pressed, and may be changed, but not to the
  future. Earlier lessons are those that started before it. A start before a
  lesson already filed is never refused. Where filing it would change that
  lesson's stored result (`checkFinish()`'s `changes`: lessons that started
  after it whose result is no longer the one stored), a caution under Start
  says "Filing this with a start before a lesson already filed changes:" and
  lists each as "{plan code}, {date}: {old result} becomes {new result}", and
  File asks "File with an earlier start?" (Centerline's `ConfirmDialog`,
  confirm "File") before sending. One that changes no result shows neither.
  **Duration** is
  hours and minutes (`1:30`), preset from Start to now: more than 0 and under
  24 hours; under half the plan's time it warns and still files.
- **Position** is a facility and type such as `IND_GND`, picked from
  `positionChoices()`: each of the catalogue's positions in use whose callsign
  VATUSA would take, its middle part dropped, then `ZID_` with each type.
  One is offered first by where the lesson was taught (`presetPosition()` in
  `$lib/server/lessons/position.ts`), and only ever one from that list:
  - **Sweatbox:** the scenario's student position.
  - **Live network:** the student's connection now, from VATSIM's member
    status (`/v2/members/{cid}/status`); when they are offline (a 404), their
    last finished session (`/v2/members/{cid}/atc?limit=1`) if it ended within
    an hour of the lesson, from Start to the moment Finish opens. A lesson
    started a day or more ago has no end there, so no session is offered.
  - **Classroom:** `ZID_` and the type, when the student positions of the
    plan's scenarios in use all have one type.

  Anything else is left empty for the teacher to pick, because a wrong position
  offered may be filed unnoticed: a callsign that isn't on the list (another
  ARTCC's, an observer's; for a connection, no session is then looked at), and
  VATSIM failing to answer, which never stops Finish opening.

- **General comments** are optional.
- **Kept in the browser:** Next, Start, Duration, Position and General comments
  stay in the browser's `localStorage` until the lesson is filed, not on the
  server. A position kept there takes the place of the one offered.
- **File** (`?/file`, `fileDraft()` in `$lib/server/lessons/drafts.ts`) saves
  the gradesheet, gives the request's other lessons the result they now have
  (see "One source for a result" below), keeps the request's passes and next,
  and deletes the draft,
  in one batch that applies only while the draft is at the revision Finish was
  opened at; otherwise "This lesson was changed in another tab. Reload to carry
  on." (409); when the request is no longer at the status Finish was opened at
  (the hidden `status` field; checked first, since a status change doesn't move
  the request's revision), "{name}'s
  request moved to {status} while you were teaching, so this lesson can't be
  filed. Your draft is kept; ask a training admin." (409). A start that changes
  the result of a lesson already filed files only with `confirmed` naming
  exactly those changes (`changesKey()`, which the page sends once the teacher
  confirms); otherwise a 409 with them as `confirm` and nothing filed, on which
  the page reads the lessons again and asks. An empty Duration is
  in the to-fix list, linking to the field, as well as on its own line. The gradesheet takes the draft's id, so filing twice makes one,
  and the second goes where the first did: `/teach?filed={id}`, which says what
  was filed, its result and next, with a link to `/gradesheets/{id}`. Once
  saved, the student and, on a cover, their teacher are told, and the
  gradesheet is sent to VATUSA (see "Sending it to VATUSA" and "Who is told
  when a gradesheet is saved" below).
- **Too long for VATUSA:** File counts the bytes of the notes VATUSA would be
  sent (`gradesheetRecord()`, below) and, over 65,535, files nothing: "This is
  too long for VATUSA by about {n} characters. Shorten the comments." (400),
  n with a thousands comma, as Health words it.

`gradesheets` holds one row per lesson filed. It copies everything it shows, so
a later edit in the CMS changes none of it: the plan's code and title, the
edition (its id as the request kept it, its number as the edition read says
it), the outline's titles, each graded task (`lines`: plan task id, number,
name, required, the grade's place, number and label or not observed, reason,
comment), the minimum and the whole scale, where, the scenario and difficulty,
the position, start and duration, the teacher, the general comments, the result
and the next plan. A blank optional task is saved as not observed, or on a
repeat left out when already met. On a repeat, a blank required task already
met is kept in `lines` as a hidden line: no mark, and `metBy`, the gradesheet
that met it (`metEarlierBy()`). It is there so that correcting or voiding that
earlier gradesheet judges the repeat again, which is then incomplete if nothing
meets the task any more; it is not shown on the gradesheet or on Correct, not
sent in VATUSA's notes or progress, and not counted in a report's averages or
reasons (`shownLines()` in `$lib/db/schema/gradesheets.ts` is the lines
without them). A correction keeps it while an earlier lesson still meets its
task. **Once a filing, a correction or a void leaves its task met nowhere**
(no earlier lesson's latest grade on it reaches the minimum: `standing()`'s
`unmet`, the same test that makes a lesson incomplete), it becomes an ordinary
not observed line in its place (`linesShowingUnmet()`, written by
`resultWrites()` in the same batch; the repeat's own correction does it in
`correctedLines()`), and stays one: the gradesheet shows it as "Not observed",
Correct lists it and can grade it, VATUSA's notes list it as not observed (its
record is marked behind, as for a changed result), and outstanding items,
reasons and the course report count it as any not observed required task.
Repeats filed before hidden lines existed have none. `$lib/server/lessons/gradesheets.ts`
reads them (`filedLessons()` is what `$lib/passing` takes).

**A gradesheet as a CTRS record** is `gradesheetRecord()` in
`$lib/gradesheet-ctrs.ts`, plain functions that call nothing: the student, the
teacher as instructor, and the record `fileTrainingRecord()` takes.

- **Fields:** the start in Zulu, the position, the duration as `HH:MM`, where
  (0 classroom, 1 live, 2 sweatbox) and `ots_status` 3 when it recommended
  the student for the rating exam, otherwise 0.
- **Progress** (`vatusaProgress()`, VATUSA's `score`): the mean number of the
  graded tasks, not observed left out, stretched from the scale's lowest and
  highest numbers to 1 and 5, a half rounded up. Left out when nothing was
  graded, when no grade has a number, and when the scale has fewer than two
  different numbers.
- **Notes** (`gradesheetNotes()`): HTML in tags VATUSA keeps, with no newlines.
  The lesson plan, result, scenario and difficulty; the general comments; the
  outline's titles; each grade (task number and name, the grade, the reason in
  brackets, the comment); the tasks not observed, under "Not observed"; the
  next lesson plan, after "Next"; then the gradesheet's link
  (`gradesheetLink()`, `https://training.flyindycenter.com/gradesheets/{id}`),
  which is what `findRecordByLink()` looks for. No times. A part with nothing
  in it is left out. Everything typed or copied from the edition is escaped,
  and a line break typed is a `<br>`.
- **Size:** `bytes` is the notes' length in UTF-8, and `tooLongBy` how far that
  is over 65,535, which VATUSA's column holds and past which it cuts without
  saying so. The notes are never trimmed: over the limit the record isn't sent.

**Sending it to VATUSA** is `$lib/server/lessons/vatusa-filing.ts`, the only
code that writes a gradesheet's `vatusa_…` columns; every call to VATUSA stays
in `vatusa-records.ts`.

- **Straight after File saves it** (`sendGradesheet()`), once, with no search
  first. Filed, VATUSA's record id is kept (`vatusa_record_id`). Whatever
  VATUSA answers, the gradesheet is saved and the teacher goes on to `/teach`.
- **Not filed** (refused, a 200 that says error or gives no id, no answer, no
  key): it waits, with why in `vatusa_message` (VATUSA's words where it gave
  any) and when it was first and last tried.
- **The `gradesheet filing` job** (`sendUnfiledGradesheets()`) tries those
  waiting, oldest saved first, at most ten a run, with no end. Before sending
  it looks for the gradesheet's link among the student's records at Indy
  Center: found, that record's id is kept and nothing is sent, so a filing
  VATUSA took without answering makes one record; while the search fails, that
  gradesheet waits. One whose try began under a minute ago is left, since that
  try may still be under way.
- **Too long** (over 65,535 bytes): never sent, and it takes none of the run's
  ten tries.
- **Test mode** (`CTRS_SUBMIT` other than `live`) is decided once, when the
  gradesheet is saved (`saved_as_test`): VATUSA checks it and files nothing,
  and the gradesheet is marked as a test (`vatusa_test_at`). One saved as a
  test is only ever checked, even by a retry once `CTRS_SUBMIT` is `live`, and
  one saved live waits, unsent, while the app is in test mode. Nobody is
  alerted to a test.
- **Each queue takes turns** (`inTurn()` in `./turns.ts`): a run starts where
  the last one stopped, so gradesheets, corrections, card moves or deletes
  that keep being refused never hold up the ones behind them.
- **A filing that lands after a void** (the void found no record yet) makes
  the delete owed again (`vatusa_gone_at` is cleared), so the record goes.
- **The training admins are alerted once per gradesheet**
  (`alertGradesheetsNotOnVatusa()`, `vatusa_alerted_at`), by the same job after
  its tries (`runGradesheetFiling()`): to one still unfiled an hour after it
  was saved, and to one too long in the first run that sees it. The notice
  names the student, the lesson plan and the lesson's day, says what VATUSA
  said, and links to the gradesheet. If larry doesn't take the notice, the
  gradesheet is left unmarked and the next run tries again.
  `gradesheetsNotOnVatusa()` is the one list of them, which Health shows too.

**Moving the card** for a gradesheet that ended the course is
`$lib/server/lessons/card-moves.ts`, the only code that writes a gradesheet's
`card_…` columns (decisions/0053). The move is `completeTraining()`'s, to
Rating Exam or Audit, dated the lesson's facility day from its Zulu start.

- **Straight after File saves it** (`moveCardForGradesheet()`), after VATUSA is
  sent it and whatever VATUSA answered.
- **Refused** (Jira refuses the date or the move, isn't set up, or the course
  can't end after all): the move is owed, with when Jira first refused
  (`card_refused_at`) and why the latest try failed, in Jira's words
  (`card_message`). The teacher goes on to `/teach` all the same, which says
  "The card hasn't moved yet. The app will keep trying." under the filed
  gradesheet's line while the move is owed (`owesCardMove()`).
- **The `gradesheet filing` job** (`moveOwedCards()`) tries the owed moves,
  oldest saved first, at most ten a run, until Jira takes one
  (`card_moved_at`) or the card is read as no longer In Training (an admin
  moved it, or the request closed), which ends it with nothing moved. It moves
  it whoever the card's teacher is by then.
- **Test mode** moves nothing: a gradesheet saved then (`saved_as_test`) is
  marked (`card_test_at`) and never moved later, whenever its move is first
  tried, and the job moves nothing while in test mode.
- **Refused for an hour** (from `card_refused_at`) while the card is still read
  as In Training: `cardMovesRefused()` is the one list, which Health shows.
  After moving, the job alerts the training admins once per gradesheet
  (`alertCardMovesRefused()`, `card_alerted_at`) with the student, the card,
  the lesson plan, the lesson's day and Jira's message, linking the card's
  page; one larry didn't take is left unmarked and tried next run.

**Who is told when a gradesheet is saved** is `$lib/server/lessons/told.ts`
(`tellGradesheetSaved()`), with the words in `lessons/notices.ts`. File calls
it once, in the File that saved the gradesheet (`fileDraft()` says which),
before VATUSA is asked: people are told it is saved, not that it is filed.

- **The student**, by private Discord message, if they chose Discord: the
  lesson plan, the teacher, the next lesson plan and the link. Never the
  result. One who chose email, or whose request holds no choice, is not
  messaged.
- **On a cover, the student's assigned teacher too**, with the result. A cover
  is a lesson filed by anyone but the teacher the card names, matched by
  identity's initials as everywhere; while identity can't say whose the card's
  initials are, no teacher is told.
- A message larry refuses, or to someone with no Discord account, is not tried
  again, and stops neither the filing nor the send to VATUSA.

**A gradesheet's page** is `/gradesheets/{id}`. `gradesheetReader()` in
`$lib/server/lessons/gradesheets.ts` is the one place that says who may read
one: its student, a teacher on the roster whose qualification on its course is
Training, Teacher, or Teacher and Evaluator (on leave or not), and a training
admin. Anyone else
gets the 404 an unknown id gets, the teacher who filed it included once they
no longer teach the course. It shows the gradesheet's own copy and reads
nothing from the CMS: the result (and whether the lesson was a repeat), next,
teacher, when, length, where, position, scenario, the edition's number (when
the gradesheet copied one), the outline's titles, the
general comments, the tasks below the minimum, and every task with its grade,
reason and comment; the scale opens from its header. No averages. Everyone
but its student also sees the student's row. Staff, here training admins
alone, also see a VATUSA row (`vatusaStanding()`): "Filed, record {VATUSA's
id}", "Test: not filed", "Too long for VATUSA" or "Not filed yet", and the
lines about a void or a correction (who, when, what was wrong and why).
The student, and a teacher who isn't staff, are sent none of it; holding
`training:students:manage` without being a training admin opens none of it, and
the role opens no gradesheet by itself.

**Correcting a gradesheet** is `/gradesheets/{id}/correct`, with its rules in
`$lib/server/lessons/corrections.ts` and `$lib/gradesheet-correction.ts`. The
page's header offers Correct through `gradesheetActions()`, the one place that
says what its reader may do there.

- **Who** (`correctionAccess()`): a training admin, always; its teacher while
  they are on the teacher roster and still a reader of the gradesheet (qualified
  on its course, else a 404), the request is open and no later gradesheet
  that is not voided is filed for it, after which its page says "A later gradesheet is filed, so
  only a training admin can correct this one." Anyone else gets a 404. A
  teacher who may not is refused with "This request is closed, so only a
  training admin can correct its gradesheets." when it is closed.
- **What:** the start, duration, position, each task's grade, reason and
  comment, and the general comments, under Finish's rules (`checkFinish()`)
  and over the gradesheet's own copied tasks, scale and minimum, never the
  CMS's; and where it was taught, its scenario and its difficulty, under
  Setup's rules (`checkPlace()`), from the gradesheet's edition as it is now.
  What it already has always stands, and one not taught in the classroom can't
  be set to Classroom ("It can't be set back to Classroom: VATUSA can't take
  that change."). Its student, lesson plan, next lesson plan and card are not
  changed. Notes over VATUSA's limit are refused as at Finish.
- **Previewed as saved:** the result shown, and whether the request has the
  plan passed afterwards ("Only this lesson passed {plan}…", `passChange()`),
  are worked out with the request's `lesson_passes` (`rejudged()`), as the
  save does. When the correction would make a later lesson Incomplete by
  leaving a task met nowhere (`madeIncomplete()`, `noLongerMet()` in
  `$lib/no-longer-met.ts`), the page says, one line per lesson and task,
  "Correcting this makes {plan code}, {date} Incomplete: {task number} {task
  name} will no longer be met." It can still be saved.
- **Saved** by `saveCorrection()`, one batch (`saveRejudged()`, which a void
  shares), only from the revision the form
  was opened at (`revision`) and while the request is at the revision its
  passes were read at: otherwise "This gradesheet was changed since you
  opened it. Reload to see it." (409) and nothing is written. The latest
  corrector and when (`corrected_by_cid`, `corrected_at`) are shown to staff;
  earlier wording isn't kept.
- **The request is judged again** (`rejudged()` in `$lib/passing`, the one
  place a filing, a correction or a void re-runs `standing()`): `lesson_passes` and
  every lesson's result follow, so a lesson moves between passed, not passed
  and incomplete, a pass this gradesheet earned and no lesson earns any more
  is lost, and a later
  repeat's result moves with it: a repeat that left a required task to this
  gradesheet (its hidden line) turns incomplete once the task is no longer
  met, and a repeat of a plan still passed stays neutral. A pass another
  gradesheet earned stays, whatever this correction does to that lesson's
  result (see "One source for a result" below). The request's next lesson plan doesn't change, and the page
  says so. When any pass is lost (`rejudged()`'s `lost`), every card move the
  request still owes is stopped (`card_stopped_at`, `stopCardMoves()`): never retried, off
  Health's list, and the page adds "The card move waiting on this pass is
  stopped." The student is told, as for filing, that it was corrected.
- **VATUSA** (`./vatusa-update.ts`): once a gradesheet has VATUSA's record
  (and is not a test, nor in test mode, where a correction is ours only), a
  correction marks it behind (`vatusa_update_since`) and is sent at once: the
  student's records are listed to find it, then the whole body and date are
  sent. The `gradesheet filing` job sends it again every run while that fails,
  and the training admins are alerted once when it has been behind an hour. A
  value VATUSA can't take (back to the classroom, a cleared score) is saved
  here and kept in `vatusa_still`; staff see "VATUSA still shows {value}."
  When VATUSA no longer holds the record the training admins are told and it
  is never filed again (`vatusa_missing_at`). A gradesheet not filed yet is
  sent as it now is by the filing job; one the job finds on VATUSA by its
  link after a correction is brought up to date.

**Voiding a gradesheet** is a training admin's, from its page's header (the
`?/void` action; Void comes from `gradesheetActions()`, and anyone else is
refused with a 403). Its rules are `$lib/server/lessons/voiding.ts`; deleting
its record is `./vatusa-delete.ts`.

- **Asked:** what was wrong (the lesson didn't happen or shouldn't count, or
  it was filed for the wrong student) and why, both required (400). Made from
  the revision the page was opened at: a gradesheet corrected or voided since
  is refused as a correction is (409). A void can't be undone and a voided
  gradesheet can't be corrected (`correctionAccess()`).
- **Warned:** when voiding would make a later lesson Incomplete by leaving a
  task met nowhere, the dialog says so before the admin confirms, one line per
  lesson and task: "Voiding this makes {plan code}, {date} Incomplete: {task
  number} {task name} will no longer be met." (`noLongerMetBy()` in
  `rejudging.ts`, sent by the page's load to an admin who may void). The void
  still goes through.
- **Saved** by `saveVoid()`, one batch: `voided_at`, `voided_by_cid`,
  `void_wrong_student`, `void_reason` (staff see who, when and why; nobody
  else sees the reason), the revision up, and the request judged again
  without it (`rejudged()`, as for a correction: a repeat that left a
  required task to the voided lesson turns incomplete, and keeps a pass it
  had earned itself). It
  counts towards nothing: `filedLessons()` leaves it out, so passing, next's
  repeat check and every route that reads filed lessons never see it, and the
  student's last lesson skips it. The request's next lesson plan doesn't
  change, and the page says so. Its card move stops (`owesCardMove()`), and so
  does every move the request still owes when any pass is lost, with "The card move waiting
  on this pass is stopped."
- **VATUSA's record is deleted** at once and, while that fails, by the
  `gradesheet filing` job (`deleteVoidedRecord()`): the student's records are
  listed and the record found by its id, or if the gradesheet was never
  filed, by its link; found, it is deleted; absent, it is already gone or was
  never filed and that is done (`vatusa_gone_at`), after waiting a minute for
  a try at filing it that may still land. A voided gradesheet is never filed,
  retried or counted by Health. The training admins are alerted once when the
  delete is still owed an hour after the void. **Test mode never calls
  VATUSA's delete** (it ignores `test=1`): the delete stays owed until live.
- **Who still sees it:** staff, always. Its student and its teacher read it
  with "This lesson doesn't count." and no reason, and the student's timeline
  has a voided line for it. Filed for the wrong student, its student gets a
  404 and no line or record of it. Its student (unless filed for the wrong
  student, and only if they chose Discord) and its teacher are told, never why.

The request keeps two things from its lessons: `lesson_passes`, the plans
passed with the gradesheet that earned each, and
`next_lesson_plan_id`, the next chosen at the last Finish. Each filing, void and
correction writes them only while the request's `revision` is as it was read,
and moves it on, so two filings for one student at once, or a void landing
during a filing, can't write over each other: the later is refused as stale
(a 409 with the page's stale message) and nothing is written, the other
lessons' results included. A correction's and a void's writes each check the
revision that was read, the gradesheets first and the request last
(`saveRejudged()`), so a filing that landed in between with the same passes
is not mistaken for their own write.

**One source for a result.** A lesson's result is `gradesheets.result`, kept
right by every write that can change it; results go by start, and Start can be
typed in earlier than a lesson already filed, so any filing, correction or
void can change another lesson's. `$lib/server/lessons/rejudging.ts` is the
one place they work that out and write it:

- **`rejudgeRequest()`** judges the request again (`rejudged()`) with the
  lesson being filed, the correction or without the voided one, and gives
  the passes, the other lessons whose result is no longer the one stored, and
  those with a hidden line whose task is now met nowhere (`shown`).
- **Written in the same batch** as the gradesheet that caused it, under the
  same guards (`resultWrites()`): filed, corrected or voided and the others'
  results and shown lines all go in, or none does. The other gradesheets' `revision` doesn't
  move.
- **A pass stays** (`rejudged()`): a plan once passed is taken away only by a
  correction or a void of the gradesheet that earned it, and then only when no
  other lesson earns it. A filing never takes one, and neither does a
  correction or a void of another lesson, even one the earning lesson stood
  on: that lesson's result may turn incomplete while the plan stays passed,
  still naming it. A lesson after it that falls short of the plan is a neutral
  repeat, as after any pass (`standing()` is given the passes kept); one
  before it gets what the rule gives it.
- **VATUSA follows:** a gradesheet whose result changed this way, or whose
  hidden line was shown, has its
  record marked behind (`vatusa_update_since`) where VATUSA holds it (not in
  test mode, not a test, not missing), and the `gradesheet filing` job sends
  it as a correction is sent. One not filed yet is sent as it now is. A result
  or a shown line that changes while that gradesheet's own send is on its way
  is still owed: the first filing marks the record behind, and an update stays
  behind, when the result or the lines it shows (`shownLines()`) are no longer
  the ones sent (`stillAsSent()`; its `revision` alone wouldn't show it). A
  change to hidden lines alone shows nothing new, and owes nothing.
- **Every page reads it:** the gradesheet, "last lesson" on `/` and `/teach`,
  `/records`, Training records on the request's and the student's page
  (`panelGradesheets()`), Lesson plans (`planStandings()`, given each lesson's
  stored result by `namedLessons()`) and the student's timeline
  (`ownTimeline()`) all show the stored result, and take the plans passed from
  the request's `lesson_passes`. None calls `standing()`: it is run only to
  decide a write (`rejudged()`, which Finish and Correct also preview with,
  `passChange()` and the warnings of what is left met nowhere included), and by
  the course report for its own
  count of students who passed every plan.
- **A request's lessons are its gradesheets on its course now:** one filter,
  `onRequestsCourse()` in `src/lib/server/lessons/gradesheets.ts`, read by
  `namedLessons()` (so `filedLessons()`, passing, outstanding, next, the
  timeline, Finish and re-judging follow) and `lastLesson()`. After Change
  course the old course's gradesheets stay on the request as records: the
  Training records panels, `/records`, a teacher's page and `/gradesheets/[id]`
  read them by request, student or teacher, never through that filter. They
  count towards nothing on the new course, and correcting or voiding one
  (`leftCourse()` in `rejudging.ts`) changes that gradesheet and its VATUSA
  record alone: no lesson, pass or request revision is written, and no card
  move is stopped. A correction of one works its result from its own lines.

On `/teach`, a student's row offers **Teach** (to setup) when the teacher may
teach them a lesson, and **Resume** with the plan's code when the teacher has a
draft open for them. Its Last line says whether that lesson passed, as the
gradesheet kept it when filed. **Teach another student** (`/teach/students`)
lists every gradesheet student at In Training or Rating Exam whom the teacher
may teach a lesson and who is not their own (`teachesAnother()`), and those at
Needs CATP whose request page they may open (`listsAnother()`), each with its
status badge and the same controls, searched by name or CID on the page.

A request's drafts, every teacher's, are deleted when it closes for good
(`deleteClosedDrafts()`): completed or withdrawn, or removed and not
restorable. A roster removal in its restore window keeps them, and so does a
card read back as Removed before the window is stamped while the student is off
the home roster, since a roster removal looks like that in between. They go as
the close is seen (the Jira read-back in `applyIssueMove()`, a withdrawal,
Close for good), and the `lesson drafts` job catches the rest, a window that
ran out among them.

### The gradesheet report

`$lib/course-report.ts` (plain functions; `$lib/server/courses/report.ts` reads
for them, `$lib/components/reports/` draws them) is a course's report on
`/stats/courses/{code}` and one request's on its report page
(`/students/{cid}/enrollments/{key}/report`), for training admins alone. A course's is on one edition (`?edition=`, from the editions with
gradesheets and the current one); a request's is on its kept edition. Gradesheets
are read for one course and edition or one request, never by a list of CIDs.

- **What counts.** Not voided gradesheets, not tests (filed in VATUSA's test
  mode), on the edition, not exam plans and not credits.
- **First and latest.** An average is over each student's grade on each task of
  each plan, once: their first attempt (the first graded one, by the lesson's
  start) beside their latest grade. Not observed is no grade. Shown by course,
  module, plan, task group (the number's first part) and task, with counts and
  the share below the minimum at first (`isBelowMinimum()` against the minimum
  the lesson was filed with). Tasks are grouped by the gradesheet's task id and
  named by its latest copy.
- **Reasons** by course and plan, over first and later attempts alike.
- **Most often below.** The tasks most often below at first attempt, listed
  with a reason; a course's need five students, a request's one.
- **Times.** Per plan: planned (now, in the CMS), the average first lesson, the
  average total with repeats, and its students. A module's or the course's row
  counts the students who passed the whole of it (a plan is passed when it is
  among the request's kept passes, `lessonPasses`, as on the request's page; a
  request changed to another course keeps none); a module with
  only the rating exam has no row. With the catalogue unreadable and no copy,
  the report goes without task groups' names.
- With the edition unreadable and no copy (the CMS down), there is no report:
  exam lessons can't be told from the rest. `/stats/courses/{code}` and the
  request's report page say "The course report can't be read right now." instead.
- A course with no gradesheets says "No gradesheets yet."

### The end of a course

How a course finishes, and who moves it. The rules are pure functions in
`$lib/course-completion.ts`; the Jira writes are in
`$lib/server/enrollments/completion.ts`. Who may examine a student is asked of
one module, `$lib/server/enrollments/examiners.ts` (`mayExamine`: asynchronous,
and an answer carries a reason): by the exam post, `/teach`'s exam list, the
claim, the result, Edit card's examiner and the CTRS read-back. Each hands it the
student's shares (the 40% rule, below); none works one out itself. A candidate (who
the exam post pings) is active on the teacher roster, not the student, evaluates
the course (any course, for Custom Training) and the 40% rule allows them;
`/teach` and the claim ask the same of a teacher already found on the roster,
but not whether they are on leave; someone already on the card is judged only on the last two, and Edit card on the last alone, with
teacher and examiner compared as people (initials or CID). Each step there that ends training or
an exam (`completeTraining`, `claimExam`, `completeExam`, `failExam`) is told
who acts: a teacher, whom it holds to the rules itself, refusing with "That is
not yours to do, or it has already been done. Reload the page." (a 403 on
`/teach`), or a CTRS record the read-back has already judged. The pages ask the
same rules only to decide what to show. A claim is checked on everything but
whether the exam is taken, then reads the card for that: "This exam has already
been claimed by …" is the answer for a claimed card, not the refusal; a card
naming nobody is refused while our copy still names an examiner. The step is also given the day to
date the card: a training report's session day, today for `/teach`'s buttons,
a CTRS record's own day for the read-back.

**The 40% rule** (decisions/0049) is `$lib/server/enrollments/training-share.ts`.
A teacher who gave more than 40% of a student's training for the rating may not
examine them; exactly 40% may. `trainingShares()` works out each teacher's
share: their lesson time over everyone's, in the student's VATUSA records at any
facility, on the rating's positions (S-GC DEL and GND, A-LC TWR, T-RC APP and
DEP, E-RC CTR; its own list, not `positionTypeFor`'s), exams (`ots_status` 1 or 2) left out, since the student's latest passed exam on the positions of the
rating below (every record with none). A record with no duration or no
instructor counts for nobody, and a voided gradesheet's record counts for
nothing while VATUSA still holds it. Custom Training, any other course, or no
counted time is "can't tell": then everyone but the assigned teacher may
(`examinerShare()`). `readTrainingShares()` reads VATUSA live (no answer in ten
seconds is a failed read), and otherwise the shares the CTRS read-back saved
(`examiner_shares`), which it saves for every card at Rating Exam each run, and
which go when the card leaves Rating Exam (`forgetShares()`, as the move is read
back or the student withdraws).

Where each place reads the shares: the exam post, the claim and the result read
them live (`readTrainingShares()`); Edit card's examiner too, unless it names no
teacher (`VATUSA` always passes, without asking); the CTRS read-back judges a
pass or fail by the shares it has just read from the same records; `/teach`'s
lists, Teach another student, a request's page and the training report's form
use the saved ones (`listedShares()`, `readSavedShares()`). The refusals: a
claim or result, "You gave 45% of their training, so you can't examine." (403;
"more than 40%" where it would round to 40); Edit card, "Sam Teacher gave 45%
of their training, so they can't examine.", or "The examiner can't be the
student's teacher." where the shares can't be told. `/teach`'s Rating exams
lists an unclaimed exam an evaluator may not claim by the 40% rule alone, and
its row, like a request's page, says the claim's refusal instead of a Claim
button. The assigned teacher is judged the same way: at 40% or less their own
student's exam is listed there as well as under Your students. The training
report's form gives the examiner on the card over 40% the result's refusal in
place of the result. A pass or fail filed on VATUSA by someone over 40% moves
nothing and tells the training admins once.

**Allowing an examiner** (decisions/0049) is `$lib/server/enrollments/allow-examiner.ts`.
A training admin may allow one teacher who is refused by the rule for one exam,
confirming the Deputy Director Training Services approved it: the request's page,
at Rating Exam, "Allow an examiner" in the menu (`staffOffers().allowExaminer`;
`?/allowExaminer`, a training admin's, posts `teacher` and `approved`; "Choose a
teacher.", "Confirm the approval first."; answers 403 "Only a training admin can
allow an examiner." to anyone else). The teachers offered
(`examinerChoices()`) are active on the roster, evaluate the course, aren't the
student, and are refused now, by the shares read live, and not already allowed.
When two admins allow at once, the second (a teacher allowed already, or a write
that finds the allowances changed while the request is still at Rating Exam) is
refused with a 409 "<student>'s examiner was just allowed by someone else." and
the page reloads.
The allowance is kept on the request (`enrollments.allowed_examiners`: who and
when, several allowed), noted on the card, and shown as "Allowed examiner" in
the Training panel. The exam's post isn't sent again and the teacher isn't
messaged. It can't be withdrawn here: Edit card changes the examiner. It is read
in `mayExamine()` alone, in place of the share, so it reaches all six places
above; the roster, leave, course and student checks still apply, so an allowed
teacher who leaves the roster examines as no one. It is cleared, with the saved
shares, when the card leaves Rating Exam (`clearAllowedExaminers()`).

**What a person may do to a student's request** is one module,
`$lib/server/enrollments/student-actions.ts`, which every page that offers
actions on a student asks. For a teacher, `teacherOffers()` says which actions a
row shows (Teach or Resume, Change next lesson, File training report, VATUSA
evaluation form, Mark training complete, Claim, Passed and Not passed),
`examListed()` whether `/teach`'s Rating exams lists the student, and
`teachesAnother()` whether a gradesheet student who is not theirs is one they may
teach; `teacherActions` carries the actions out. Mark training complete and
Change next lesson wait on `courseStanding()`: the course's end rule
(`courseEndRefusal()`, so Mark training complete is offered only once it is met)
and the student's next lesson plan as they see it. Change next lesson is the
assigned teacher's, at In Training, while the next is not the exam; it sets any
lesson plan of the kept edition that is not an exam, the last save winning, and
moves nothing on the card. `$lib/components/teachers/StudentControls.svelte`
draws one row's set, for any page that spreads `teacherActions`. For staff,
`staffOffers()` says which actions a request's stage allows (none at Audit),
`staffLessons()` what a sheet row shows of a gradesheet student's lessons, and
`staffActions` carries them out: `/waitlist`'s, shared with a request's page
(see [The waitlist, for staff](#the-waitlist-for-staff)). Who may teach a
student is one rule, `teachRefusal()` in `$lib/teachers.ts` (active on the
teacher roster, not the student, Teacher or Teacher and Evaluator on the course,
any teacher for Custom Training), asked when staff give a student a teacher and
whenever a teacher reaches a student (`mayOpenRequest()`).

| Step                        | Who                                                                                    | What happens on the card                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Training report, ticked     | the teacher on the card (`/teach/report`)                                              | `Training Completed` dated; moved to Rating Exam, or — for a course with no exam, or a student who holds its rating — to Audit |
| Mark training complete      | the teacher on the card, at In Training (`/teach`)                                     | the same, with no training report filed                                                                                        |
| Claim this exam             | any evaluator on that course except the student's teacher (`/teach`)                   | they become its `RE Instructor`                                                                                                |
| Release this exam           | that examiner (`/teach`, the request's page), or a training admin (the request's page) | `RE Instructor` cleared, the reason in the card's note; still at Rating Exam                                                   |
| Training report: passed     | that examiner (`/teach/report`)                                                        | `RE Completed` dated; moved to Audit                                                                                           |
| Training report: not passed | that examiner (`/teach/report`)                                                        | moved to Needs CATP; `Training Completed` kept                                                                                 |
| Passed / Not passed         | that examiner (`/teach`)                                                               | the same, with no training report filed                                                                                        |
| _(automatic)_               | the app                                                                                | the certification is applied; `Certificate Updated` dated                                                                      |
| Audit complete              | a training admin (`/admin/audit`)                                                      | moved to Completed                                                                                                             |

TRK's status for a finished course waiting on the TA is **Audit** (Certification
Update until 2026-10-06). The app's own name for it is still
`certification-update`, and it reads either name off the board.

"The teacher on the card" and "that examiner" are whoever `isTheirs()` says
("Whose a request is", under [Teachers](#teachers)): the CID the request holds
behind the name, or the card's value where it holds none. Recording the result,
by the buttons or a training report, also needs what a claim needs: the
examiner is an evaluator on the course now (`mayRecordExam()`), unless a
training admin allowed them for this exam (`allowedExaminers`). One who no
longer is isn't offered Passed, Not passed, the evaluation form or the report's
result, and a post is refused as a claim is ("That is not yours to do, or it has
already been done. Reload the page.", 403); they may still release the exam.

Four courses end in a rating exam — S-GC, A-LC, T-RC, E-RC (`RATING_EXAMS`).
A-GC and S-LC do not, and go straight to Audit.

**A student who already holds the rating skips the exam.** Each exam examines
for a VATSIM rating (S-GC S1, A-LC S2, T-RC S3, E-RC C1), and a student who
holds that rating or a higher one (SUP and ADM included) has nothing to be
examined for: an S1 taking S-GC goes straight to Audit when their training is
marked complete. Held is the rating on their active row of the roster mirror
(`heldRating()` in `$lib/server/enrollments/held-rating.ts`); someone off the
active roster, or whose row can't be read, holds nothing and sits the exam.
`afterTraining()` and `afterTrainingOptions()` in `course-completion.ts` take
that rating beside the course, and every place that ends training asks them:
Mark training complete, the training report's tick, Finish, and a Recommend read
from VATUSA. The rating is read when the step is taken and never stored, so a
student who earns it later is a holder from then on. A rating exam posted for a
holder is refused: "They already hold the rating this course examines for, so
there is no rating exam." Custom Training is unchanged: its teacher still
chooses. A request already at Rating Exam stays there, with its claim, release
and result as before, whatever the student holds. The student's timeline shows
the rating exam step only if they don't hold the rating, or the request is or
was at the exam (at Rating Exam, or with `RE Instructor` or `RE Failed` on it).

**A teacher ends training** with the training report's tick box, or with
**Mark training complete** beside the student on `/teach` (decisions/0038), for
a report filed on VATUSA's own site or a course with nothing to report. The
button asks first, in a dialog that says no training report is filed; for
Custom Training it also asks whether a rating exam is required, and Mark
complete stays disabled until one is chosen. The card comment says no training
report was filed through the app, so the TA checks the CTRS record exists at
audit. Claim this exam asks in the same dialog (`ConfirmDialog.svelte`).

**An examiner can give a claimed exam up** (decisions/0055): **Release this
exam**, in the examiner's menu on `/teach` and on the request's page, where a
training admin has it too, for anyone's claim. Who may is one rule,
`mayReleaseExam()` in `examiners.ts`; the step is `releaseExam()`. It asks for
a reason (500 characters) in Centerline's `ConfirmDialog`, re-reads the card as
the claim does, clears `RE Instructor` and notes "Rating exam claim released by
{name}: {reason}." on the card. Refused, in this order: a request no longer at
Rating Exam as the claim is (403); "This exam has no examiner to release." (409,
the card read back); "This exam is claimed by {initials}, not you." (403); "Give
a reason for releasing this exam." on the dialog's field (400). The student
isn't told, and stays at Rating Exam; anyone allowed may claim it again. The
exam post goes up again as a new "Waiting for an examiner" post.

**A gradesheet student's course ends only once every lesson plan is passed**
(decisions/0049): every plan of their kept edition, as it is now, that is not an
exam. Until then the step itself refuses "Still to pass: <codes>." (400), or the
CMS's line while the edition can't be read (503), whoever takes it
(`courseEndRefusal` in `$lib/server/enrollments/completion.ts`); not being the
student's teacher is refused first. The training report hides its tick and
refuses one sent, before anything goes to VATUSA. A student whose gradesheets
ended (read at Needs CATP) is held to the rules as before, and Edit card and the
board stay free.

**The examiner's training report ends the exam.** Filed as passed or not
passed, it moves the card as the table says, after VATUSA has accepted the
record. The examiner then fills in VATUSA's evaluation form and, for a pass,
submits the promotion there; `/teach` links to the form on a claimed exam and
again after the report. For a result filed on VATUSA's own site, the examiner
on the card has no button on `/teach`: the `ctrs records` job below reads the
result from VATUSA. The `completeExam` and `failExam` actions are still there,
with no page posting to them (decisions/0038): they make the same moves as the
report, and the card comment says no training report was filed through the app.

**A pass or fail filed on VATUSA's own form ends the exam too** (decisions/0038).
The `ctrs records` job reads the CTRS records of every student whose card is at
Rating Exam, each run, and takes ZID's latest pass or fail on the course's
position type (GND / TWR / APP / CTR) dated on or after the day the card reached
Rating Exam (`enrollments.status_since`). A pass moves the card as the
examiner's passed report would, with `RE Completed` set to the record's session
day; a fail as the not-passed one, with `RE Failed` set to the session day before
the move. An empty `RE Instructor` is filled with the
record's instructor (initials, then CID), or `VATUSA`; a different examiner
already on the card is named in the comment, not replaced. The card comment
gives the record's id and date and who filed it. Nothing moves when:

- the record was filed by someone who gave more than 40% of the student's
  training (the 40% rule, by the shares the job has just read and saved), or,
  where that can't be told, by the student's own teacher on the card, or
- the card is Custom Training — which matches a record of any position type —
  and the student has another card In Training or at Rating Exam, so the record
  could be for either. "Another card" is judged from the cards' statuses as they
  stood when the job run started, not after earlier cards in the same run moved.

Either way the training admins are told, once per record:
`enrollments.ctrs_notice` holds the id last told about (set once Larry accepts
the notice, cleared when the card changes status). A Custom Training card never
acts on a record it holds, even if the other card has since left; a newer
record is judged afresh. A record with no instructor is logged and left alone.

**A Recommend filed on VATUSA moves a card In Training** (decisions/0038). After
the Rating Exam half, the same job reads the records of up to 20 cards In Training
on a course that can end in a rating exam, the least recently checked first
(`enrollments.ctrs_checked_at`, set on every card read, a VATUSA error included).
It takes ZID's latest Recommend (`ots_status` 3) on the course's position type
dated on or after the day the card reached In Training. If the record's
instructor is the card's teacher (initials or CID), the card is marked training
complete and moves to Rating Exam (to Audit, for a student who already holds the
rating), with `Training Completed` set to the record's
session day and a comment giving the record's id, date and filer. Anyone else's
Recommend, one that names no instructor, or a card with no teacher, moves
nothing: the training admins are told, once per record (`ctrs_notice`, as above),
to have the teacher mark the training complete on `/teach` or move the card by
hand. Custom Training matches a Recommend of any position type, only while it is
the student's one open card (judged, and held back once told, as above);
otherwise the training admins are told it could be for either course.

**A gradesheet student's Recommend moves nothing** (decisions/0049): their course
ends only from Finish or `/teach`, once every lesson plan is passed. Whoever
filed it, the training admins are told once per record (`ctrs_notice`) that
"<student> still has gradesheets to pass: <codes>", or that they have passed
every lesson plan and their teacher can mark training complete on `/teach`.
While the edition can't be read nobody is told and the next run asks again.
After their gradesheets ended (Needs CATP) a Recommend counts as for anyone.
**Both halves skip a record a gradesheet filed**: its own steps move the card.
One is known by the `vatusa_record_id` kept on the gradesheet, or by the
gradesheet's link in the record's notes before that id is kept.

**Jira is still the authority on where a request is.** Each step writes the date
and then makes the move, and only then reads the card back onto our row. If Jira
refuses, nothing here has changed and the person is told. Each step also leaves a
comment naming who did it, because every write is made by one API account.

**The certification is applied when a request is found at Audit,
however it got there** — a step taken here, or a card somebody dragged across the
board. The cron's last job, the webhook, and each step above all run the same
pass; `enrollments.certification_applied_at` is what makes it happen once.

**But only if the card shows the course was finished.** Before granting anything
the app reads the card: every course needs `Training Completed`, and the four
that end in a rating exam also need `RE Instructor` and `RE Completed`, unless
the student holds the exam's rating now (above): they sat no exam, so the check
asks for no RE field and lets them through, and Edit card warns of no hold for
one. A card
with an `RE Failed` date also needs `Training Completed` **after** it (shown as
`Training Completed (after the failed exam)`); a missing `Training Completed`
is reported alone. A card
without them — dragged past its exam, or across before the training was done —
is **held**: nothing is granted, the training admins are told once, and
`/admin/audit` lists it with what it lacks. It is checked again on every pass,
so filling in the card releases it, and moving the card back clears the hold.
What is missing is kept in `enrollments.certification_hold`. TRK's own
transition rules (DEV-176) are the first defence; this is the one that does not
depend on the workflow staying as it is.

What a course earns is the credential of the same code, and a certification only
ever moves someone **up**: a card for a course below what they already hold
changes nothing. An endorsement (S-LC) is added beside their certification, and
only while it can be held: an S-LC card finished by someone at A-LC or above
changes nothing.

**Needs CATP** (a Corrective Action Training Plan) is reached two ways: a failed
exam, below, or a card staff move there from In Training on the board. The
student's page does not say which. The training admins' notice says an exam was
failed only when the card arrived from Rating Exam.

A **failed exam** goes to Needs CATP, and `Training Completed` stays on the
card. The move stamps `RE Failed`, and the hold wants `Training Completed` after
it, so the card cannot certify on its old date. The TA decides what further
training the student gets and returns the card to training on the board; the
teacher dates it again when it is done. RE Instructor stays on the card while it waits at Needs
CATP, so the TA can see who examined, and is **removed when the card goes back
into training** — by the webhook or the cron, however it was moved — so the
retake is claimed afresh. The student's page explains, and the
teacher still sees them on `/teach`.

**The exam is an independent check**: the student's own teacher can neither claim
nor record their exam, even if staff put them on the card by hand. Nobody acts on
their own request, and the audit cannot be completed until the certification has
been applied.

### Admin

`/admin`, **Health** in the Admin menu, is for training admins
(`training:admin`): what the app couldn't finish on its own and needs one of
them to finish. A summary at the top links to each panel that shows; with
nothing to show it says "Nothing needs you". Each panel shows only while it has
something in it.

- **Held roster change.** When the roster sync is holding removals back (see the
  roster sync), who is held and when it applies by itself, with **Apply now**,
  which asks first, naming them.
- **Requests not on the TRK board.** The cron stops retrying a filing after five
  failures, on purpose. Those requests are listed with Jira's error, and **Retry
  now** resets the count and files again; a retry that fails leaves the request
  back in the cron's queue. Requests still inside their retries are not shown.
- **Gradesheets not on VATUSA** (`id="gradesheets"`). The gradesheets the
  training admins are alerted to (`gradesheetsNotOnVatusa()`): one still
  unfiled an hour after it was saved, with what VATUSA said, and one too long
  to send, with how far it is over. Each names the student, the lesson plan and
  when the lesson was, and opens the gradesheet. A row goes when the gradesheet
  is filed or marked as a test. The summary has one line for the panel,
  whatever it lists.
- **Corrections not on VATUSA** (`id="corrections"`) and **Voided gradesheets
  still on VATUSA** (`id="deletes"`). A correction VATUSA hasn't taken an hour
  after it was saved (`updatesNotOnVatusa()`), and a voided gradesheet whose
  record VATUSA still holds an hour after the void (`deletesNotDone()`), as
  the training admins are alerted: the student, the lesson plan, "Corrected
  (or Voided) {time}; retried every 10 minutes", VATUSA's message, and **Open
  gradesheet**. A row goes when VATUSA takes it. One summary line each.
- **Card moves Jira refused** (`id="card-moves"`). The card moves gradesheets
  owe that Jira has refused for an hour, as the training admins are alerted
  (`cardMovesRefused()`): the student, the card's key, "To {column}, after
  {lesson plan} · refused since {time}; retried every 10 minutes", Jira's
  message, and **Open card** (the request's page, `/students/{cid}/enrollments/{key}`). A row goes when the
  card moves or is read as no longer In Training. The summary has one line for
  the panel, "{n} card move(s) Jira refused."

Failing or late jobs, the Jira webhook and unset settings are not on the page:
the tech team is alerted in Discord instead (see Notifications). Recording a
job's outcome is bookkeeping: if the write fails it is logged, and neither fails
the job nor stops the next one. What larry made of the groups this app serves is
in larry's role-sync logs and its `getGroupStatus('training')`.

`/admin/audit`, **Audit** in the Admin menu, lists every request at Audit for
training admins: a table from 1024px, a list below it. Each row names the
student, the card (linking to the request's page), course, teacher, examiner,
what the student now holds and when the certification was applied; a held or
not-yet-applied row says why under it. **Audit complete** stays disabled until
the certification is applied, asks first, and on success moves the card to
Completed and says so in a toast. A refusal shows above the list and takes focus.

**The course list**, `/stats/courses`, has a row per course (Custom Training has
no page, so none): its switch, its current edition and two counts of requests,
In Training alone, and waiting (the count `/waitlist` gives). A course with no
published edition shows "No published edition" for the switch. With the CMS
unreadable and no copy kept, Edition shows "—" and an alert says so.

**A course's page**, `/stats/courses/{code}`, holds its **gradesheets switch**:
whether teachers grade the course's lessons with gradesheets. Every course is
off until a training admin switches it on; Custom Training has no page (404).
The switch saves as it is flipped and says so in a toast. `course_gradesheets`
holds one row per course ever switched, with who last changed it and when, and
each change is an entry in `activity_log` (`course.gradesheets`, under the
admin's CID, naming the course). `$lib/server/courses/gradesheets.ts` is the
only reader and writer; `isGradesheetsOn()` is the question the rest of the app
asks. Switching on reads the course's current edition from the CMS (see Teacher
resources) and is refused, changing nothing, when:

- the course has no published edition (`This course has no published edition.`,
  409). The page says the same in place of the switch, which then shows only
  while it is on, so that it can go off;
- a point of that edition's scale has no number (`<scale> has points with no
number, so grades can't be averaged.`, 409);
- the CMS can't be read, or its settings are unset, and no copy of the edition
  is kept (`The CMS can't be read right now. Try again.`, 503). The page shows
  the same line above the switch when it loads in that state.

Switching off is never refused and doesn't ask the CMS. Nothing checks what the
switch was when the page was drawn: the last save wins, and a save asking for
what the switch already is changes nothing.

**A request's page**, `/students/{cid}/enrollments/{key}` (`TRK-14`), has a
**Timeline** panel for everyone who may open it: the panel the student's own
`/` draws as "Your training request" (`RequestTimeline.svelte`, one component
for both pages), with the request's steps at every status
(`requestTimeline()` in `$lib/server/enrollment-page.ts`, over
`ownTimelineSteps()` and `ownTimeline()`). A gradesheet is linked when the
viewer may read it. A record no gradesheet filed links to the request's
**records page**, `/students/{cid}/enrollments/{key}/records`, as the link
under the steps does: the request's training records (`readRequestRecords()`:
VATUSA's narrowed to it, every gradesheet of it among them) are that page's,
not the request page's, behind the same gate (`openRequestPage()`).
A timeline is a request's: `/students/{cid}` has none, only the person's Log. At Completed every step is done and
"Course complete" has the day it closed (`status_since`); a Removed or
Withdrawn request keeps what happened (dated steps, lessons, a failed exam),
drops what was still to come and ends with "Removed" or "Withdrawn" on that
day. So "Rating exam not passed" stays visible to staff once a request closes.
The page also shows a
training admin the request's TRK card read live from Jira: its stage, RE
Instructor, `Removal Reason` (set only with a move to Removed) and dates in
Enrollment details, its `RE Attempts` in the Training panel, and what a held
certification lacks above them. If Jira can't be read, Enrollment details shows
Jira's error and no form, and the rest of the page still loads.
`training:students:manage` without admin sees Enrollment details read only
("Only a training admin can change these."), as `?/edit` is an admin's. The
header's menu is `/waitlist`'s row menu (`rowActions()`), Change course and
Change next lesson included, but Edit availability (the Training panel's "Edit
availability and contact" takes it), plus Place, Allow an examiner and Discard. A
training admin also gets **Who taught them**: each teacher's time for the
rating and share, by the 40% rule (`readTrainingShares()` and `teacherShares()`
in `$lib/server/enrollments/training-share.ts`, worded by `shareText()`), from
VATUSA's records at any facility, or as the CTRS read-back last saved them
while VATUSA can't be read (saying when); none when the rule can't tell. It isn't in the
nav: the request's line on `/students/{cid}` links there, and for a training
admin so does the TRK key on each `/admin/audit` row, and the
notices about a held certification or a CTRS record the app didn't act on. The
old card page, `/admin/cards/{key}`, redirects there (308) for a training admin.

**A teacher on a request's page** (an active teacher qualified on the course,
for a student at In Training, Needs CATP or Rating Exam who isn't themselves)
gets no card, Jira link or staff's actions: the header has their `/teach` row's
actions (`StudentControls`, offered by `teacherOffers()` and posted to
`teacherActions`, which ask the same rules as on `/teach`). Everyone who opens it
sees the student's pronouns when identity has them, the Training panel with
the kept edition as Course (`S-GC edition 2`), Passed ("n of N", `passedOf()`,
linking to the request's report page) and Next, and the contact. The report
page's **Lesson plans** panel shows each lesson plan of the kept edition but
the exam: passed (a counting pass), else its latest lesson's result as stored,
else Not started, with how many lessons it took (`planStandings()` in
`$lib/passing`). When the next lesson is a repeat, **Outstanding on {plan}** lists the
required tasks still below the minimum (`outstandingOn()`), each with the
reason from the newest gradesheet of the plan (by start, a voided one aside)
that graded it, none when that line has no reason (`reasonFor()`). While
identity can't be read (`identityDown`) a caution Alert says "Names can't be
read right now, so initials are shown." above the panels. Training records
lists every gradesheet of the request from the moment it is filed, whatever
its day or position (`panelGradesheets()`, `readRecordsPanel()`): its lesson
plan, result, teacher, length and where taught, "Not filed yet" until VATUSA
holds its record and VATUSA's progress after, when it stands for that record,
which isn't listed again. A voided one is marked Voided. While VATUSA can't be
read the gradesheets are listed under the panel's line saying so, without
whether VATUSA holds them. A gradesheet there links
`/gradesheets/{id}` only for someone `gradesheetReader()` lets read it. A student's name on `/teach`, Teach another student, lesson
setup, the lesson's bar and a gradesheet opens the request's page
(`studentLink()` in `$lib/card-page.ts`; `/students/{cid}` for a request with
no card yet, or a gradesheet reader who may open only that).

**A request's report page**, `/students/{cid}/enrollments/{key}/report`, opens
to whoever may open the request's page (`openRequestPage()`, the same gate),
and is a 404 to anyone else. It holds, in order, the **Lesson plans** panel
for a gradesheet student (`readLessonPlans()` in
`$lib/server/enrollment-page.ts`): each lesson plan of the kept edition but the
exam, passed (a counting pass), else its latest lesson's result, else Not
started, with how many lessons it took (`planStandings()` in `$lib/passing`); a
plan's name links its latest gradesheet (a voided one aside) for someone
`gradesheetReader()` lets read it. While the edition can't be read the panel
says the CMS can't be read. Then, for a training admin alone, the request's
report (Averages, Reasons, Times; see "The gradesheet report"). Its breadcrumbs
are the request page's, the request linked, then Report; a gradesheet's still
lead to the request's page.

**Edit card**, as Enrollment details on that page (one form, refused with a 404
for another controller's key), lets a training admin change the card without
opening the board: its stage (the moves Jira offers it now, never Completed,
which stays with the audit, and none at Audit), its dates (`Recommended for RE` and `RE Failed`
among them), and RE Instructor. A save writes the
changed fields in one call, then makes the move, comments on the card with what
landed (`Edited by …`), and reads the card back as after a drag on the board, so
the dates on the move, the certification and its hold follow as usual. It's
refused, writing nothing, for a request the student withdrew here; a hand-posted
move to Completed (`A card is completed from the audit.`); any stage change at
Audit (`This request is at Audit, so it can only be completed.`, 409: its dates
and examiner stay editable, since filling them in releases a held
certification; a move **to** Audit is as before); a move to Removed
without a reason (`Pick a reason for removing <name>.`); an examiner who is the
student's teacher; a date that is malformed or after today; a stage Jira no
longer offers from the card's status (`TRK-14 can't move to … from … now. Reload
and try again.`, 409); an examiner not on Jira's RE Instructor list (`TRK's RE
Instructor list has no option for … . Reload and try again.`); or no change. The
examiner and date refusals check only values the save changes: one the card
already holds and the form posts back is never refused. If Jira refuses the
move, the fields stay saved and the page says so.
Choosing Audit warns what the card would be held for; it doesn't stop the save.
Choosing Removed, on a card not already there, asks for the reason, as
`/waitlist`'s Remove does: it goes in the same write as the other fields,
before the move, and the comment names it (`Removal Reason none → No response`).
A save on a card already in Removed (dragged there on the board, so with no
reason) isn't asked for one.
`Waitlisted`, `Certificate Updated`, `RE Attempts` (a counter), Teacher, course,
CID and name stay on the board (Teacher is changed from `/waitlist`).

### Currency

`/admin/currency`, **Currency** in the Admin menu, is the roster policy's
activity requirement as a report, for training admins: everyone on the roster
now, and whether each met a quarter's requirement. The quarter under way opens
first; `?quarter=` picks an earlier one, back to Q4 2026. Quarters are calendar
quarters cut at 00:00 Zulu.

- **The requirement** (`$lib/currency.ts`): 3 hours for a home controller and
  1 for a visitor, on Indy Center positions, each quarter.
- **An Indy Center position** is any callsign whose first and last parts match a
  position in the CMS catalogue that is not retired; the middle is ignored, so
  `IND_I_TWR` counts as `IND_TWR`. Ramp counts. A callsign the catalogue doesn't
  list (`IND_DEP` today, an observer's, another ARTCC's) counts for nothing. A
  session across a quarter's edge counts for the part inside.
- **Hours** come from VATSIM's member API, which has no date or callsign filter
  and limits how often it may be asked (a burst is answered with 429). The
  `atc sessions` job reads 6 controllers a run and keeps every finished session
  since 1 October 2026 in `atc_sessions`, so a full pass of the roster takes
  about five hours and each controller is then read about once a day. Which
  sessions count is decided when the report is read, so a position added to
  the catalogue counts for sessions already kept. The page says how many of the
  roster have been read, and the oldest read.
- **Standing.** Enough hours is **Current**. Short of them, a controller is
  **Exempt** if staff exempted them, they joined the roster during or after the
  quarter, they are a home controller with no certification and an open
  request at any stage (training policy 5.50), or they earned their first
  certification during or after the quarter; otherwise **Not current**. A home
  controller with no certification and no open request is Not current, marked
  "not enrolled". **Not read yet** is a controller the job hasn't reached.
- **The roster, certifications, requests and exemptions are as they are now**,
  whichever quarter is shown: nothing stores what they were at its end. Someone
  removed since isn't listed.
- **An exemption** (`currency_exemptions`) is set by a training admin on the
  selected controllers with a note, such as a leave of absence and its end, and
  lasts until cleared.
- **With the selected controllers** an admin can copy their emails or CIDs, or
  send each the same private message on Discord through larry; the page then
  names anyone with no Discord account linked. An email is the one a member
  signed in to this app with, so someone who never has shows none.
- **Emailed** and **Discord** are the report's last two columns: when each
  controller was last told about that quarter (`currency_notices`, a row per
  controller and quarter). Discord is stamped as the report's message reaches
  someone. The app sends no email, so **Mark emailed** stamps the selected on
  the admin's word.

Staff send the notices. **Remove from roster** is the one place the app removes
anyone, and only on a training admin's say-so: once a quarter has ended, the
admin selects controllers, gives a reason in a dialog, and confirms again in a
second one. `?/remove` then works the report out afresh and removes only those
it has as Not current, whatever the page sent, each by its own call to VATUSA
(`removeFromRoster`, `src/lib/server/vatusa.ts`):

- a home controller by `DELETE /v2/facility/ZID/roster/{cid}`, in the name of
  the admin, who VATUSA requires to be the ATM or DATM. "Invalid staff CID"
  from VATUSA stops the run, since every home removal would get it;
- a visitor by `DELETE /v2/facility/ZID/roster/manageVisitor/{cid}`. VATUSA
  emails them the reason.

Both are lasting: a home controller has to transfer back and a visitor apply
again. The page says how many were removed and names anyone already off the
roster, left alone or refused; three refusals in a row stop the run. Nothing is
sent in test mode (`CTRS_SUBMIT` anything but `live`) or with no
`VATUSA_API_KEY`. Each removal is logged on the controller as
`roster.removed`, its reason shown to training admins only.

The mirror is not touched: the roster sync sees them gone on its next run and
logs `roster.left`. The sync is told to expect them (`expectRosterDepartures`,
the `roster-expected-departures` row of `sync_state`), so they don't count
towards its removal limit and however many go, nothing is held. Anyone else
missing on the same run is counted as ever; if those alone are over the limit,
the whole removal is held. An expectation is spent when its member leaves the
mirror and lapses after 24 hours, which covers VATUSA's roster lagging behind a
removal. Removals made on VATUSA's own site are not expected, and a large one
is still held on Health.

The two calls were written from VATUSA's source and first used for real
removals on 2027-01-01.

### Site copy

General prose is markdown under `src/lib/content/`, compiled to HTML **at build
time** by a small plugin in `vite.config.ts`. `marked` stays a devDependency and
never ships; HTML comments in `.md` files are stripped, so they are safe for
notes to editors.

- `content/training/` — the prose on `/` with no open request: one `.md` per
  view (visitor, consolidation, become a controller, …). To change wording, edit the file; to change a panel's title or
  buttons, edit its entry in `content/training/index.ts`. Each file's opening
  comment says who sees it. Extra courses has a title and no copy: its panel
  lists the courses. The student's page for an open request
  (`src/routes/OwnRequest.svelte`) holds its own words.
- `content/enrollment/` — the form's own blocks: what happens after you enroll,
  the written exam, the agreement.

The page draws data itself (hours, course); the
markdown is plain prose with no placeholders. `index.ts` holds each view as
`{ title, body, actions }`, which is the shape to keep when this moves to a CMS.

**Course content does not live here.** This repo is public, and lesson plans,
grade sheets and exam material are neither for the public web nor something the
training team should need a public PR to change.

When you change `agreement.md` in a way that alters what a student agrees to,
**bump `TERMS_VERSION`** in `src/lib/content/enrollment/index.ts`.

### Teacher resources

The Training Admin keeps a list of links for teachers in the CMS (payload's
"Teacher resources", in its Training group). Every teacher sees them on
`/teach`, in the left column after Rating exams, two across on a wide screen,
in the CMS's order. A save in payload shows
within about five minutes. Each row is an icon, its title as a link, and an
optional description beneath, drawn as plain text (never HTML).

The icon is one of a closed list of mdi names (`$lib/teacher-resources.ts`),
each mapped to an `@mdi/js` path in `TeacherResourceIcon.svelte`, drawn with
Centerline's `Icon`, so a name cannot be drawn unless it is listed there. A
row with no icon, or one this app does not know, gets the link icon. Adding an
icon means adding it there and to payload's options.

`$lib/server/cms` is the one place this app reads from payload:
`GET {CMS_URL}/api/training/resources` with `TRAINING_API_TOKEN` as a bearer
token. The document is checked before use: one row without a title, without an
`https` link, without its new-tab setting or with a description that is not
text rejects the whole list.

The training report reads the courseware catalogue's positions the same way,
`GET {CMS_URL}/api/courseware/catalogue` (`getCataloguePositions`), keeping
only the fields Centerline's `Position` is drawn from; one position missing
one of them rejects the whole list. Payload has to accept `TRAINING_API_TOKEN`
on that path; until it does, the report offers only typed callsigns.

Gradesheets read payload's courseware there too (`courseware.ts`), with the
same token: the course list (`GET {CMS_URL}/api/courseware/courses`,
`getCourses`), a course's current edition (`/api/courseware/courses/:code/current`,
`getCurrentEdition`), any published edition by its id
(`/api/courseware/versions/:id`, `getEdition`) and the whole catalogue
(`getCatalogue`). The two edition reads are null when payload answers 404 and no
copy is kept. There is no shared package: `courseware-schema.ts` is this app's
own zod schema of those documents, copied by hand from the types in payload's
`src/courseware/document.ts`, and a change there is copied here. It drops the
fields it doesn't name, so an addition in payload breaks nothing; a field that
is missing or of another type rejects the whole document. A new value of one of
payload's enums doesn't: those nothing here branches on (position types,
ratings, a credential's kind, an edition's status) are read as strings, and a
lesson plan location or a scenario event difficulty the app doesn't know is read
as `classroom` or as none (shown at every difficulty), logged once per edition
read. Unlike the teacher
resources, an unset `CMS_URL` or `TRAINING_API_TOKEN` is an error for these
reads (`CmsNotConfiguredError`), even when a copy is kept.

Reads go through a copy in D1 (`cms_copies`, one row per path). A copy under
five minutes old is used without asking payload; an older one is refetched, and
a good document replaces it. When payload is down, slow (5 s) or answers with a
malformed document, the copy is served whatever its age and left as it was, so
teachers keep their links through an outage. There is no scheduled job and no
Cloudflare cache. The panel is streamed, so the rest of `/teach` never waits on
payload; during an outage it appears once the read gives up, from the copy.

**To set the token**, generate one value (`openssl rand -hex 32`) and set it in
both places: as `TRAINING_API_TOKEN` in payload's server environment, and here
with `npx wrangler secret put TRAINING_API_TOKEN`. Either may go first. Until
both match, or whenever payload cannot be read and there is no copy yet, the
panel is simply not shown and nothing else on `/teach` changes. An unset token
hides the panel even when a copy is kept: the copy is for outages, not for a
missing setting. A failed read is logged; an unset token is not, so a local
checkout without one stays quiet.

## Local development

Requires Node 22 and the identity Worker running alongside. Clone it as a
sibling of this repo:

```
indy-center/
├── identity/
└── training-tools/
```

**1. Start identity on port 8787** (it must be 8787 — VATSIM Connect's redirect
URI is hardcoded to it):

```bash
cd ../identity
npm install
cp .dev.vars.example .dev.vars   # CONNECT_CLIENT_ID / CONNECT_CLIENT_SECRET come from a maintainer
npm run db:migrate:local
npm run dev
curl http://localhost:8787/healthz   # => {"ok":true}
```

Identity accepts a `localhost` redirect URI from an unregistered client, so
signing in needs nothing registered.

**2. Start this app:**

```bash
npm install
cp .dev.vars.example .dev.vars   # points PUBLIC_IDENTITY_URL at localhost:8787
npm run dev                      # http://localhost:5173
```

Open it at `localhost`, not `127.0.0.1`: only there are the cookies left without
`Secure`. Reading teachers also needs a `training-api` client registered in your
local identity (`npm run client -- create training-api --scope users:read`
there) and its secret in this app's `.dev.vars`; without one every lookup fails
and the rest works.

Two things to know when it misbehaves:

- **`.dev.vars` is read at startup only.** Create it _before_ `npm run dev`, and
  restart after editing. If sign-in sends you to `id.flyindycenter.com` instead
  of `localhost:8787`, the file wasn't loaded.
- **If identity isn't running**, the request is treated as signed out, with
  `identity could not say who is signed in` in the server console. Auth degrades
  silently by design, so check the console before assuming login is broken.

Also watch the port: if 5173 is taken, Vite silently moves to 5174 and you may
be testing a stale server.

The signed-out landing page (`/`) renders without identity running at all.

**Larry** is a service binding, which `vite dev` resolves through Wrangler's dev registry: run its send Worker alongside (`cd ../indy-larry/worker && npx wrangler dev`, with a test token and test channels in its `.dev.vars`) and the `LARRY` binding resolves. Without it, notices are logged and skipped.

## Database

D1 + drizzle. **drizzle-kit generates the SQL; wrangler applies it** — never
`drizzle-kit migrate` or `push`.

```bash
# after editing src/lib/db/schema/*.ts
npm run db:generate        # writes SQL into drizzle/migrations/
npm run db:migrate:local   # applies to local state
```

CI applies `--remote` before every deploy. To reset local state:
`rm -rf .wrangler/state/v3/d1 && npm run db:migrate:local`.

**Hand-written data migrations collide with drizzle's numbering.** drizzle-kit
numbers new files from its own `meta/_journal.json` and does not see SQL it did
not generate, so after `0003_import_community_website_certifications.sql` it
produced a second `0003`. Two files sharing a prefix apply in alphabetical order,
which is luck rather than design.

**Better: register the data migration with drizzle as you add it**, as
`0010_seed_teacher_roster.sql` does — add a journal entry for it and copy the
previous `meta/NNNN_snapshot.json` to its number with a new `id` and `prevId` set
to the old one. `npm run db:generate` should then report "No schema changes",
and the next schema migration numbers on past yours.

For a data migration that was not registered, then generate the next schema migration:
rename drizzle's file past yours, rename its `meta/NNNN_snapshot.json` to match,
and set that journal entry's `idx` and `tag` to the new number. drizzle then
counts on from there. Only safe for a migration not yet applied anywhere — check
`d1_migrations` first.

To populate a local roster, run the cron by hand:

```bash
npx wrangler dev --test-scheduled --port 8788
curl http://localhost:8788/__scheduled      # logs {fetched, added, restored, removed}
```

The same trigger runs the enrollment reconcile, which is how to exercise the
Jira retry path without a browser session: insert a row with a null
`jira_issue_key`, fire `/__scheduled`, and watch it pick up a key.

**Local dev points at the real `TRK` project**, so a test submission creates a
real issue on the training staff's board. Delete what you create. Leaving
`JIRA_API_TOKEN` unset avoids this entirely — enrollments still save, they just
stay unfiled.

**Never run `wrangler d1 delete` or `wrangler d1 create` to fix local state** —
both operate on production.

### Comparing credentials with community-website

Before the community site stops keeping its own credentials (DEV-116),
`scripts/compare-credentials.ts` lists every CID whose credentials differ between
the site's database (`website-db`) and this app's, so edits made on the site
since the September import can be signed off:

```bash
npx wrangler login                                       # once
node scripts/compare-credentials.ts > comparison.txt
```

It needs a Cloudflare login on this app's account with read access to both
databases (`wrangler login`, or `CLOUDFLARE_API_TOKEN` with D1 read), and Node
22.18 or later. It only runs SELECTs, through `wrangler d1 execute --remote`, and
prints CIDs, site user ids and credential codes, never names or emails.

The site's rows are mapped the way data migration `0003` did: site user to CID,
one certification per CID (the highest), endorsements as they are. This app's
side is what is held now. Each differing CID shows what the site holds, what
this app holds, and the difference; site rows it cannot map (a code this app
does not have, such as `APP-SOLO`, or a user with no CID) are listed at the end.
The comparison itself is `src/lib/credential-comparison.ts`, tested on made-up
rows.

## Tests

```bash
npm test
```

CI runs exactly this sequence; run it before opening a PR:

```bash
npm run format:check && npm run build && npm run check && npm test
```

**`build` comes before `check` on purpose.** `src/worker.ts` imports the
adapter's output at `.svelte-kit/cloudflare/_worker.js`, so on a fresh clone
type-checking before building fails with `Cannot find module`. Keep that order
if you edit the workflow.

## Deployment

Push to `main` deploys automatically: CI applies D1 migrations, then
`wrangler deploy`. Needs repo secret `CLOUDFLARE_WORKERS_API_KEY`.

Manual deploy (requires access to the `IndyCenter` Cloudflare account — check
with `npx wrangler whoami`):

```bash
npm run deploy
```

After changing bindings in `wrangler.jsonc`, regenerate types:

```bash
npm run cf-typegen
```
