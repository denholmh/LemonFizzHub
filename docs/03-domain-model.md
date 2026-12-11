# 3. Domain model

This answers the meeting-notes question _"How should business, user, space and agreement records be
structured to avoid rebuilding later?"_. The core idea: **the business is the unit of obligation, a
person is the unit of attendance.** A business holds space agreements; agreements create hour
commitments per shop per block; shifts are worked by a person on behalf of a business, and credited to a
shop's commitment.

Tables marked ✅ exist in `apps/api/src/db/schema.ts` today (the foundation plus milestone 1 rosters).
The rest are the planned release 1 schema.

## Entity map

```mermaid
erDiagram
  USERS ||--o{ BUSINESS_MEMBERS : "logs in for"
  BUSINESSES ||--o{ BUSINESS_MEMBERS : has
  BUSINESSES ||--o{ AGREEMENTS : holds
  SHOPS ||--o{ SPACES : contains
  SPACES ||--o{ AGREEMENTS : "let under"
  AGREEMENT_TYPES ||--o{ AGREEMENTS : defines
  SHOPS ||--o{ BLOCKS : runs
  BLOCKS ||--o{ HOUR_COMMITMENTS : "per block"
  BUSINESSES ||--o{ HOUR_COMMITMENTS : owes
  SHOPS ||--o{ HOUR_COMMITMENTS : "at shop"
  ROSTERS ||--o{ SHIFTS : contains
  SHOPS ||--o{ ROSTERS : "shop roster"
  ROSTERS ||--o{ ROSTER_ACCESS : "who can see / claim"
  SHIFTS ||--o{ SHIFT_ASSIGNMENTS : "filled by"
  USERS ||--o{ SHIFT_ASSIGNMENTS : works
  BUSINESSES ||--o{ SHIFT_ASSIGNMENTS : "responsible"
  SHOPS ||--o{ SHIFT_ASSIGNMENTS : "credited to"
  SHIFT_ASSIGNMENTS ||--o{ COVER_REQUESTS : "unable to work"
  USERS ||--o{ AVAILABILITY : "enters once"
  GROUPS ||--o{ GROUP_MEMBERS : has
  ADMIN_ROLES ||--o{ ADMIN_ASSIGNMENTS : grants
  USERS ||--o{ ADMIN_ASSIGNMENTS : "is admin via"
  SHOPS ||--o{ ADMIN_ASSIGNMENTS : "limited to"
```

## Records

| Table                        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ `users`                   | A person who can sign in: name, email, phone, status (invited, active, disabled), `is_owner`.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ✅ `businesses`              | The central business record: trading name, contact details, product categories, status (active, upcoming, inactive, former), private admin notes (confidential).                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `business_members`        | Logins linked to a business, with a role (primary, member). Several people can share one business's obligations.                                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `shops`                   | A location: name, address, timezone (default Australia/Adelaide), active flag. Added, renamed, closed and reopened on the Locations screen (see below).                                                                                                                                                                                                                                                                                                                                                                    |
| ✅ `business_shops`          | Which shops a business trades in (drives location chats and the directory). An active agreement at a shop adds the link; links can still be set by hand.                                                                                                                                                                                                                                                                                                                                                                   |
| ✅ `spaces`                  | A rentable space in a shop: label (unique in the shop), kind, size, notes, out of use. Who holds it comes from active agreements. A business can hold two spaces in one shop.                                                                                                                                                                                                                                                                                                                                              |
| ✅ `agreement_types`         | Admin-defined kinds of agreement (shelf, shift vendor, Young Entrepreneurs, marketplace) with a default price, how often it's charged (week, month, block, once) and roster hours owed a week. Turned off rather than deleted once used.                                                                                                                                                                                                                                                                                   |
| ✅ `agreements`              | Business × shop × optional space × type × dates, with its own price, frequency, hours or discount where they differ from the type's; draft, active or ended; signed date and notes; documents (attachments); signing in the app: when the business was asked, and who signed, the name they typed, when and from which address (cleared when the terms or documents change). A space can't be held by two active agreements at once. Confidential (prices are financial). Ended ones are kept; only drafts can be deleted. |
| ✅ `business_documents`      | A business's insurance, licence, certificate or other document: kind, optional name, when it runs out, the file(s) (attachments), who added it, and when the month-before reminder and the run-out notice went. Renewing replaces the file and date and starts the reminders again. Confidential: the business and admins who see confidential records.                                                                                                                                                                    |
| ✅ `applications`            | Someone applying to join from the public form: business name, what they make, contact name, email and phone, shops, the kind of agreement and start date they'd like, links and a message; new, accepted (with the business it became) or declined, with who decided and when.                                                                                                                                                                                                                                             |
| ✅ `blocks`                  | A shop's trading block: dates (6, 8, 10 weeks or any length), renewal deadline and rent uplift (such as 20% for Christmas, on all but one-off charges). Different shops have different block dates; one shop's blocks can't overlap.                                                                                                                                                                                                                                                                                       |
| ✅ `hour_commitments`        | Required hours per business per block (a block belongs to one shop), with a note and who changed it. Worked out from agreements on request (hours a week over the days each is in force, to the half hour), and adjustable by hand afterwards.                                                                                                                                                                                                                                                                             |
| ✅ `block_rent`              | A business's rent for a block beyond what its agreements work out: a change made by hand with why, and what's been paid (amount, date, note), with who last changed it. Kept only once something is recorded; due, still to pay and not paid / part paid / paid are worked out from it.                                                                                                                                                                                                                                    |
| ✅ `renewal_decisions`       | Stay, leave or a change (with a note) per agreement per block, with who answered and when. No row means staying.                                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `groups`, `group_members` | Custom groups (shift vendors, Young Entrepreneurs, marketplace…); people can be in several. Used for roster access now, targeting later.                                                                                                                                                                                                                                                                                                                                                                                   |

## Rosters and shifts

| Table                        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ✅ `rosters`                 | `kind` = shop or custom (workshop, event, bump-in, training…). A shop roster belongs to a shop; a custom roster may name a shop or a venue. Created by an admin with _Shops & settings_.                                                                                                                                                                                                                                                                                                                                                   |
| ✅ `roster_access`           | Who can see a roster and who can claim its open shifts, by group or business. Answers Claire's "control which rosters each vendor can access".                                                                                                                                                                                                                                                                                                                                                                                             |
| ✅ `opening_hours`           | Per shop, per weekday: open and close times, staffing level. `opening_hour_overrides` change single dates (holidays, events, late nights, double staffing).                                                                                                                                                                                                                                                                                                                                                                                |
| ✅ `shifts`                  | Roster, shop worked at, start and end (`timestamptz`), status (draft, published, cancelled), `open` (claimable), `locked` (survives regeneration), notes.                                                                                                                                                                                                                                                                                                                                                                                  |
| ✅ `shift_assignments`       | Who works a shift: `user_id` (the person), `business_id` (whose obligation), `credited_shop_id` and `credit_note` (whose hours it counts towards, default = where it's worked; the block follows from that shop and the date), `source` (allocated, claimed, swap, own replacement, paid cover, LFC cover), `acknowledged_at`, `during`, and `ended_at`/`ended_by`/`end_reason` when someone is taken off.                                                                                                                                 |
| ✅ `availability_weekly`     | A person's usual week: one row per weekday with `mode` = any, between (with a start and end time) or none. A weekday with no row means any time.                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `availability_exceptions` | Particular dates (holidays, appointments, a day they can do extra): date, the same modes, an optional reason. They override the usual week.                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅ `availability_profiles`   | When the person last saved their availability, and a note for admins, so "never entered" is distinguishable from "entered and flexible".                                                                                                                                                                                                                                                                                                                                                                                                   |
| ✅ `roster_rules`            | Personal restrictions the automatic draft never breaks: for a person, a business or everyone (`user_id`/`business_id`, both null for everyone), at one shop or every shop (`shop_id`); `kind` (longest or shortest shift, most shifts or hours a week, clear days between shifts, earliest start, latest finish; and the soft preferences: days, start and finish times, hours they'd like a week) and `value`; a reason; `self` when the person set it on their own availability (one of each kind, at every shop, changed only by them). |
| ✅ `roster_runs`             | Each automatic draft: dates, shift lengths, solver status, coverage, gaps, and each business's share, hours drafted and reasons; who ran it and when. Later: the AI explanation.                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `roster_changes`          | Append-only history of roster changes (who, what, when; later also why and whether AI suggested it). Outlives deleted draft shifts.                                                                                                                                                                                                                                                                                                                                                                                                        |
| ✅ `cover_requests`          | _Unable to work this shift_: the shift and the assignment it's about, who asked, option (swap, own replacement, paid cover, Lemon Fizz cover), the person asked and, for a swap, their shift offered in exchange, a note, a deadline (a day before the shift, or within the hour for a sooner one), status (pending, escalated, accepted, declined, withdrawn, resolved), who settled it, when and how. One open request per assignment. Accepting moves the assignment in one transaction; Postgres still refuses a double booking.       |
| ✅ `cover_offers`            | Offers to take an advertised paid-cover shift (one per person per request): note, status (offered, chosen, not chosen, withdrawn). Offering is agreeing: when the vendor chooses an offer, the shift moves to that person straight away. The amount sits on the request (`offer_cents`); payment is between the vendors.                                                                                                                                                                                                                   |

### Shared availability

Availability belongs to the **person**, not to a roster. Every roster and the rostering engine read the
same rows, so a vendor enters it once (Claire's point 3). Vendors enter it on the web as a list, or on
the phone through a guided flow that asks one question per weekday, then particular dates and a note.

The builder shows how each candidate fits. Putting someone on outside their availability, or against
their personal rules, is refused unless an admin with _Override allocations_ confirms it; open shifts
show vendors whether they fit before they claim, and they can't claim one that breaks their rules. Shop-specific preferences are not built yet; they can be added as an optional `shop_id`.

### Double-booking protection across all rosters

A person cannot hold two overlapping active assignments in any rosters. This is enforced by the
database itself, not only by the app:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE shift_assignments
  ADD CONSTRAINT shift_assignments_no_overlap
  EXCLUDE USING gist (user_id WITH =, during WITH &&)
  WHERE (status = 'active');
```

`during` is the shift's `[start, end)` range copied onto the assignment, so back-to-back shifts are
fine. The app checks first and names the clashing shift and roster; the constraint catches anything
that slips past (`apps/api/src/db/migrations/0002_rostering_constraints.sql`). Travel time or minimum rest between shops
are rules (`roster_rules`) checked by the app and the engine, with an authorised override that is logged.

### Unified "my shifts"

One query over `shift_assignments` for the person (and, optionally, everyone in their business), across
every roster, sorted by time. This view is the vendor's home for shifts on web and mobile.

### Calendars

✅ `calendar_feeds` holds one private calendar link per person (`/calendar/<token>.ics`): their
published shifts from a month back to three months ahead, as iCalendar, for Apple, Google or Outlook
to subscribe to. Each shift keeps the same event ID, so a moved shift updates in place and a
cancelled one disappears. Making a new link replaces the old token; the link stops working if the
person's sign-in is turned off. The phone app doesn't use the link: it writes shifts straight into a
calendar of its own on the device.

### No self-removal

There is no endpoint that lets a vendor delete their own assignment. Ending an assignment requires
either an accepted cover request (which transfers it atomically) or an admin with
_Override allocations_ (`roster.assign_override`) for that shop. Every change writes `roster_changes`.

## Hours and crediting

For each business, shop and block:

| Figure      | Definition                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Required    | `hour_commitments.required_minutes` for the business and block                                                                                 |
| Allocated   | Hours of published, future, active assignments **credited** to that shop and block                                                             |
| Completed   | Hours of past, active assignments credited to that shop and block (no clock-in; a past published shift counts unless an admin marks it missed) |
| Unallocated | Required − allocated − completed                                                                                                               |
| Drafts      | Hours in unpublished drafts, shown separately so admins can see what a publish would cover                                                     |

"Credited shop" is a field on the assignment, defaulting to where the shift is worked. An admin with
_Adjust hours_ can change it, which covers Claire's example of Mount Barker hours worked at Blackwood.

**Proposed crediting rules for swaps and cover** (to confirm with Claire; meeting notes ask to avoid
double-counting):

| Situation           | Hours credited to                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| Own allocated shift | The business that worked it                                                                                    |
| A. Swap             | Each business gets the shift it ends up working                                                                |
| B. Own replacement  | The original business (its obligation was met by its arrangement); the replacement earns nothing contractually |
| C. Paid cover       | The original business, as for B; payment is between vendors                                                    |
| D. Lemon Fizz cover | The original business, flagged _LFC covered_ with the charge recorded                                          |
| Admin override      | Whatever the admin sets, with a reason                                                                         |

### Locations

Shops can be added, renamed and given a timezone without a developer. Removing one deletes it only if
nothing has happened there yet (no shifts, location chat messages or credited hours). Otherwise it is
**closed**: it disappears from vendors' shops, the directory, their hours and the location chat (admins
keep the history), its roster is archived and future drafts are removed. Closing is refused while
published shifts are still to come. Business links are kept, so reopening a location restores
everything.

### Business records

Admins with _Add and edit businesses and vendor logins_ manage businesses on the web without a
developer: name, what they make, status, which shops they trade at, their people (main contacts and
team members) and, with confidential access, plan and private notes. Business names are unique.

- **Scope:** an admin limited to some shops sees and edits only businesses trading at those shops,
  can only tick or untick their own shops (other admins' shop links are left alone), and can't
  remove a business's last link to one of their shops.
- **Status drives everything else:** _Active_ and _Starting soon_ businesses are in the directory and
  their people are in the shop and business chats; _Paused_ stays in the directory but leaves the
  chats; _Former_ leaves both and keeps history. Chat membership is re-synced on every change.
- **Removing:** a business with no shifts, hours or business-chat messages is deleted with its chat;
  otherwise it is marked _Former_.
- **People:** adding an email links an existing login or creates an invited one (optionally emailing
  a sign-in link). Vendor logins' name, email and phone can be edited here, and sign-in can be turned
  off: that signs them out everywhere, disables push and takes them out of chats, keeping their
  shifts and history. Admins' own details stay on _Team & access_.

## Communication, knowledge, forms

| Table                                                                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ `conversations`, `conversation_members`, `messages`                      | Direct, group, location and business chats; read state and mutes per member; full-text search index on messages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ✅ `notifications`, `devices`                                               | In-app inbox and push tokens per device.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ✅ `attachments`                                                            | A shared file: who uploaded it, what it belongs to (a message, an announcement, a Knowledge Hub article, an agreement or a business document; nothing until saved), position, name, type worked out from the content, size, and picture size for layout. The file itself is on the files volume under a key the API makes; unsaved uploads are removed after a day, and files go when what they belong to is deleted. Form responses could use the same table later.                                                                                                                                       |
| ✅ `announcements`, `announcement_targets`, `announcement_receipts`         | Title and message, author, publish time (none for a draft), expiry, pinned, whether acknowledgement is asked for, when it was sent; targets (everyone, shops, groups, businesses, people); one receipt per person it was sent to, made when it's sent, with read and acknowledgement times.                                                                                                                                                                                                                                                                                                                |
| ✅ `knowledge_categories`, `knowledge_articles`, `knowledge_audiences`      | Categories (one level); articles with a title, a lightly formatted body (headings, lists, bold, links), pinning, draft or published, author and last editor, and a weighted full-text search column (title over body); audience rows (shops, groups, businesses, people), none meaning everyone. Images, video and PDFs come with attachments.                                                                                                                                                                                                                                                             |
| ✅ `forms`, `form_assignments`, `form_assignment_targets`, `form_responses` | A form is a title, description and a list of questions (short or long text, number, date, yes/no, one or several choices; required or not) kept as JSON with stable ids, so there is no separate questions table. Sending makes an assignment that copies the questions, with its audience, when it opens and closes, and whether each person answers or one answer per business. A response row is made for each person or business when it goes out; answers can be changed until it closes.                                                                                                             |
| ✅ `tasks`, `task_targets`, `task_assignments`                              | A task: title, details, an optional checklist of steps (JSON with stable ids), a due date, and whether each person does it or once per business. An assignment per person or business records the ticked steps and when it was finished (all steps ticked, or the task itself when it has none). Targets (shared with forms) can be businesses holding an agreement of a type, at one shop or any: active, or a draft they've been asked to sign. With "also give it to people who join later", a business gets the checklist as soon as it gets such an agreement: onboarding by agreement type and shop. |

## Access control

| Table                  | Purpose                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ `admin_roles`       | Owner-defined roles, each a set of permissions from the catalogue in `packages/shared/src/permissions.ts`.                                                                                                                                                                                                                            |
| ✅ `admin_assignments` | User × role × shop (or all shops). A person can hold different roles in different shops.                                                                                                                                                                                                                                              |
| ✅ `audit_events`      | Sensitive actions: admin roles and access changes, people added, confidential business details seen or changed, businesses deleted, logins added, removed or changed, required hours and credited-shop overrides, and exports. Who (with their name copied in), when, what it was about, and one line in plain words. Kept two years. |

Details in [permissions](05-permissions.md).

## Migration from Connecteam

A one-off import script maps Connecteam exports (CSV/Excel) into `users`, `businesses`,
`business_members`, `groups` and future `shifts`. What Connecteam can export (for example, chat history)
needs checking against LFC's account before the cut-over. The plan is a dry run on a copy, a review
with Claire, then a final import the weekend before go-live.
