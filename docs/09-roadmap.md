# 9. Roadmap, effort and running costs

Estimates are in **developer-weeks** for one experienced full-stack developer, as low–high ranges.
Multiply by the agreed weekly rate for cost. They assume prompt feedback from Claire at each milestone,
and include testing and documentation, but not time spent waiting on app store reviews or third
parties.

## Already built (foundation)

Working and tested in this repository:

- Monorepo, shared types and API client, CI, Docker images, FlyWP production stack, backups.
- Passwordless sign-in (email link or code) on web and mobile; sessions and push registration.
- Realtime messaging: private, group, location and business chats; read receipts; typing; mute;
  search; push notifications with focus-aware suppression; notifications inbox.
- Directory with contact details for everyone and confidential records for authorised admins.
- Admins and permissions: owner-defined roles, per-shop assignments, invites, enforced by the API.
- A modern web console (the most capable client) and the iPhone/Android app shell with chat and
  directory.

## Release 1: replace Connecteam

| Milestone                      | Scope                                                                                                                                                                                                                                                                                                                                                                                                                     | Weeks     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **M1 Records and rosters**     | Businesses, spaces, agreement types, agreements, blocks, hour commitments, groups (admin screens). Shop and custom rosters with access rules; opening hours and overrides; shared availability (web and mobile, including a guided list flow); manual roster builder; cross-roster conflict protection; publish, notify, acknowledge; unified "my shifts"; hours per business, shop and block with credited-shop override | 7–10      |
| **M2 Automatic rostering**     | Solver service with fair proportional allocation and diagnostics; draft review with live metrics, locking and partial regeneration; AI rule capture, draft explanations and conversational adjustments                                                                                                                                                                                                                    | 7–10      |
| **M3 Cover and communication** | _Unable to work this shift_ options A–D with deadlines, reminders, escalation, history and admin oversight (no automatic charging); announcements with targeting, scheduling, read receipts and acknowledgement; chat attachments; Knowledge Hub; forms, tasks, checklists and basic onboarding                                                                                                                           | 8–11      |
| **M4 Launch**                  | Vendor home ("things I need to do"), admin dashboard v1, exports, audit log; accessibility review and task testing with vendors; Connecteam import; store submission; a shadow block run alongside Connecteam; go-live support                                                                                                                                                                                            | 4–6       |
| **Total**                      |                                                                                                                                                                                                                                                                                                                                                                                                                           | **26–37** |

M1 can go live on its own for rosters while Connecteam is still used for the rest; Connecteam can be
switched off after M3, or M4 at the latest.

### M1 progress

Built and tested (API tests, web and phone-size browser checks):

- **Records:** blocks per shop (no overlaps), required hours per business per block, groups, and
  locations (add, rename, close with history kept, reopen, or delete if never used).
- **Rosters:** shop and custom rosters with access by group or business; weekly opening hours and
  date overrides; a week builder on the web with fill-from-opening-hours, assign with candidate fit
  and hours, open shifts, notes and locking; publish with notifications and acknowledgement.
- **Protection:** no double-booking across any roster, enforced by the database; availability
  conflicts need _Override allocations_; vendors can't remove themselves.
- **Vendors:** unified "My shifts" on web and phone (acknowledge, claim open shifts, hours per shop
  and block); shared availability as a list on the web and a guided flow on the phone.
- **Hours:** required, worked, rostered and draft hours per business, shop and block, with a
  credited-shop override and note.
- **Admins on the phone:** every roster (or one) a day at a time, with a day strip showing how full
  each day is and where drafts are. Quick edits: add a shift, move or resize it, notes, open for
  claiming, put someone on from people ranked by availability and hours (with _Assign anyway_ for
  Override allocations), take them off, delete or cancel; fill a day or the next four weeks from
  opening hours; publish a day's drafts or every upcoming draft. Today's coverage on Home.
- **Business records:** create, edit and remove businesses on the web, set the shops they trade at,
  add and remove their people, resend sign-in links, edit vendor logins and turn sign-in off, all
  limited to the admin's shops; the directory links to each business's record.
- **Calendars:** _Add shifts to my calendar_ on the phone keeps a "Lemon Fizz shifts" calendar on
  the device in step with the person's published shifts (added, moved and cancelled shifts follow
  as soon as the app hears about them; signing out removes it). On the web, _Add to my calendar_
  on My shifts gives a private subscription link for Apple Calendar, Google Calendar or Outlook,
  with one-click subscribe buttons, copy, a new link (the old one stops working) and turn off.

Changed from the plan: **spaces, agreement types and agreements are deferred** to the "Soon" stage
with automatic rent and shift-obligation calculation. Until then admins enter each business's
required hours per block directly; when agreements arrive they calculate the figure and the manual
entry becomes an adjustment.

M1 is complete apart from changes from Claire's testing, including calendar sync, which was
requested after the plan.

### M2 progress

Built and tested (engine unit tests including the 30/60/90 example, API tests against the real
engine, and a browser check):

- **Roster engine:** OR-Tools CP-SAT in its own container. Chooses shift times and people for one to
  four weeks of a shop roster, within availability, other shifts, one shift a day, staffing levels and
  the admin's shift lengths; fair shares per block with shortfalls and extra hours spread in
  proportion; gaps reported and left as empty shifts.
- **Generate draft** in the web roster builder: dates and shift lengths, what will be replaced and what
  stays, then a summary above the week with coverage, gaps, and each business's share against what it
  got, with the reason when it's off.

- **Personal rules** on a _Rules_ tab: longest and shortest shift, most shifts or hours a week, clear
  days between shifts across shops, earliest start and latest finish, for a person, a business or
  everyone, at one shop or all. The engine never breaks them.

- **Rules by hand:** the people list marks anyone a shift would break a rule for; putting them on
  needs _Override allocations_, like availability, and vendors can't claim a shift that breaks theirs.
  Shifts changed by hand later show a rule warning. **One-day drafts** leave the rest of
  the week alone.

- **AI assistant** (off until a Claude API key is set): rules described in plain English become rule
  suggestions to check and add, and each automatic draft can be explained in a few sentences. Names
  are replaced with codes before anything is sent.

- **Preferences:** days someone would rather not work or likes working, and times they'd rather not
  start before or finish after. The draft keeps them when it can, after coverage and fair shares, and
  lists any it couldn't; the AI assistant turns "fewer Saturdays for Sam" into one.

- **Limits people set themselves:** under availability, on the web and the phone, a vendor sets the
  longest shift they can do and the most hours a week (rules everyone follows, which only they change)
  and the hours they'd like a week, which drafts aim for when sharing out their business's hours.

- **Changing a draft:** the draft summary has _Change this draft_. With the assistant, the admin says
  what to change in plain words, ticks the suggested rules and preferences, and the same dates are
  drafted again with them; without it, _Draft these dates again_ after adding rules or locking shifts.
  Drafting again keeps the last draft where nothing needs to change, so only what has to move does.

- **Drafts in the background:** the dialog closes as soon as the engine starts, and the week shows how
  the draft is going: how much of the opening hours the best draft so far covers, against the time
  allowed. The admin can carry on, leave the page and come back, or _Stop and keep this draft_; stopped
  before a draft is found, nothing changes. One draft per roster at a time; a draft that fails says
  why. When the API restarts mid-draft, the draft stops and saves what it has.

That completes the M2 features; testing with the team is still to come.

### M3 progress

- **Unable to work this shift** on the web and the phone: from any upcoming shift, a vendor asks someone they've
  arranged to take it, offers a swap for one of a colleague's shifts (only people who can work on both
  rosters and are free then are offered), or asks Lemon Fizz to cover. The shift stays theirs until
  someone accepts. The person asked answers from a _Cover_ tab on My shifts; admins see Lemon Fizz
  requests and unanswered ones on a _Cover_ page, put someone on, or close the request. Requests
  unanswered by a day before the shift go to the admins automatically. Hours follow the proposed
  crediting rules (swap: each business the shift it works; replacement and Lemon Fizz cover: the
  original business, marked). Every step notifies the people involved.
- **Paid cover:** a vendor advertises a shift with what they'll pay; people who can work on the roster
  and are free then are told and can offer; the vendor chooses an offer and the shift moves at once,
  credited to their business and marked paid cover. Payment is between the vendors.

- **Announcements:** publishers write one, choose who it goes to (everyone, shops, groups, businesses,
  people; shop publishers only their shops and their businesses), whether to ask for acknowledgement,
  pin it, and send now, at a set time or save a draft, with an optional expiry. People get a
  notification and see it on the web (with an unread count) and the phone (a Home card and a list);
  they confirm with _I've read this_. Publishers see read and acknowledged counts and who hasn't.
  Publishing is on the web; admins can also send one from the phone to everyone or particular shops,
  with or without asking for acknowledgement.

- **Knowledge Hub:** guides and procedures in categories, on the web and the phone. Anyone can search
  (titles count for more than the body) and read; editors write articles with simple formatting
  (headings, lists, bold and links; never raw HTML, and only web links), pin them, keep drafts, and
  limit who can read one to shops, groups, businesses or people. Editing is on the web, for admins with
  _Edit the Knowledge Hub_.

- **Chat attachments:** photos, videos, PDFs and documents in any chat, from the web (pick, paste or
  drop) and the phone (photo library, camera or files). Pictures show in the conversation and open full
  screen; documents download. Up to ten in a message, 25 MB each by default. Chat lists and push
  notifications say _📎 Photo_ when there are no words.

- **Forms:** admins with _Create forms, tasks and checklists_ build a form once (text, number, date,
  yes/no and choice questions, some required) and send it to everyone, shops, groups, businesses or
  people, now or at a set time, with an optional closing time. Each person answers, or one answer per
  business from any of its logins. People see forms to fill in on the web (with a count in the menu)
  and on the phone (a Home card), can change answers until it closes, and get a reminder the day
  before. Senders see who has answered, the answers in a table, and export them as CSV for Excel.
  Editing a form later never changes one already sent.

- **Tasks and checklists:** the same admins send a task, optionally with a checklist of steps and a
  due date, to anyone, each person or once per business. People tick steps off on the web (with a count
  in the menu) or the phone (a Home card); a task is done when every step is. Reminders go out the day
  before it's due. Senders see who has finished, and can change the words, steps or due date
  afterwards.

- **Pictures and documents in announcements and articles:** publishers and editors add photos,
  videos, PDFs and Office documents (up to 10 on an announcement, 20 on an article); people see the
  pictures and open the documents on the web and the phone.

- **Onboarding checklists by shop:** any task can also go to people who join later. A shop's
  onboarding checklist is a task to everyone at that shop with _Also give it to people who join
  later_, sent now to everyone there or only to newcomers. Within a few minutes of someone joining a
  business that trades there (or their business starting at the shop) they get it and are told. It
  can be turned off later.

M3 is complete. Onboarding by agreement type waits for agreements (the "Soon" stage).

### M4 progress

- **Audit log:** admin roles and access changes, people added, confidential business details seen or
  changed, businesses deleted, logins added, removed or changed, required hours and credited-shop
  overrides, and exports are recorded with who, when and what. The owner and access managers read it,
  filtered by kind, under Team & access → _Activity_. Events are kept for two years.
- **Exports:** spreadsheets (CSV, opens in Excel) of hours for a shop's block (required, worked,
  still to come, in drafts, short by), form answers, a roster's shifts for any range up to three
  months (when, where, who, which business, draft or published, confirmed, where the hours count,
  notes), and the businesses an admin manages (one row per login, with shops and contact details;
  plan and private notes stay out). Every export is recorded in the audit log. The roster week also
  prints on one landscape page for the shop wall.

- **Who's on with me:** each shift on My shifts (web and phone) says who else is on that roster that
  day and when ("With Priya Nair (10am–1pm) and Bec Carmody (1pm–4pm)"), for handovers.

- **My business** (web menu and the phone's _More_ tab, for vendors): the business's people with their
  contact details, the shops it trades at, its hours this block at each shop, and who is on which
  shift in the next two weeks, including anyone covering for it, with whether each is confirmed, and
  a link to the business's chat with Lemon Fizz. Plan and private notes stay with the admins. Spaces
  and agreements join it when they're built.

- **Availability requests:** before planning a block, an admin asks a shop's vendors (everyone in a
  business that trades there) to check their availability by a date, with an optional note. They get
  a notification and an item in _Things to do_ on the web and phone; saving their availability, even
  unchanged, counts as checking it. Whoever hasn't by the day before gets a reminder. The admin sees
  who has and hasn't, with when each last updated, from _Ask for availability_ on the roster. People
  who never answer are still treated as available, as now (open decision 3), but _Generate draft_
  now says who has never entered availability and how many haven't checked since the last request,
  with a shortcut to ask.

- **Notification emails:** people without the phone app get their notifications by email too (new
  shifts, reminders, cover, availability requests, forms, tasks and announcements), with a button to
  the right page, so nobody who hasn't installed the app misses a shift. Anyone can choose _only
  without the app_ (the default), _always_ or _never_ on their profile, or _Email me as well_ on the
  phone. Paid-cover offers to many people aren't emailed. Chat messages aren't emailed one by one:
  people without the app get one email a day at most, in the daytime, listing chats with messages
  waiting for them, unless they've been on the website since.

- **Shift reminders:** from 5pm the day before each published shift (shop time), the person on it gets
  a notification with the time and place, and a nudge to confirm it if they haven't. People told about
  the shift in the last six hours aren't reminded again; moving a shift brings a new reminder. Anyone
  can turn reminders off on their web profile or the phone's _More_ tab.

- **Things to do:** the web and phone homes list everything waiting on the person, most pressing
  first: new shifts to confirm, cover they've been asked to give, forms to fill in, tasks to finish and
  announcements to confirm. Each opens the right screen. Built from what the apps already load, by one
  shared function, so both show the same list.

- **Admin dashboard:** the Today page shows admins what needs attention at the shops they look after:
  cover requests open (and those past their deadline), published shifts in the next week not yet
  confirmed, shifts in the next fortnight with nobody on them, businesses short on hours this block,
  forms waiting for answers and tasks not finished. Each panel appears only when there is something in
  it and only to admins who can act on it, and links to where it's dealt with. Admins with more than
  one shop can narrow it to one (remembered on that device); forms and tasks aren't per shop, so they
  stay.

- **Import from a spreadsheet:** on Businesses, an admin who manages vendors at every shop picks a CSV
  (Connecteam's user export saved as CSV, or any sheet with names and emails). The columns are guessed
  (first and last name, email, mobile, department as business, branch as shops) and can be corrected;
  a check shows, row by row, the logins and businesses it would make, the shop links, and anything it
  would skip and why (no email, a repeated email, a shop that doesn't exist). Importing then makes them,
  keeps chats in step, can email sign-in links, and is recorded in the audit log. Running the same
  sheet again changes nothing.

- **Accessibility checks:** automated WCAG 2.2 A and AA checks (axe) over every main web page as an
  admin and a vendor, in light and dark themes (60 page views), now pass; contrast was raised on
  danger labels, chat bubbles, file cards, finished tasks and the phone's segmented tabs. On the phone,
  list rows and cards keep descriptive names that start with their visible title ("Blackwood. Shop
  chat. 2 unread…"): voice control can still say the title, and screen readers hear more than the raw
  text. This doesn't replace testing with vendors who use screen readers.

Code for release 1 is complete. What's left in M4 is with people: an accessibility review and task
testing with vendors, store submission, a shadow block alongside Connecteam, and go-live support.

### Effect of Claire's clarifications

Compared with the scope before her email:

| Request                                                                                                                            | Effect                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Vendor contact details visible to all vendors                                                                                      | None; already built this way                                                            |
| No self-removal from shifts                                                                                                        | None; slightly simpler than a drop feature                                              |
| Multiple rosters, shared availability, per-roster access, cross-roster conflicts, unified view, no developer for new shops/rosters | +1.5–2.5 weeks (inside M1)                                                              |
| Hours tracked per shop with credited-shop override                                                                                 | +0.5–1 week (inside M1)                                                                 |
| Custom admin permissions, by location, managed by Claire                                                                           | +1.5–2 weeks, mostly already done; about half a week remains, spread across the modules |
| AI-assisted rostering (added after the meeting)                                                                                    | +2–3 weeks (inside M2), plus usage costs below                                          |

## Soon stage progress

- **Spaces, agreement types and agreements:** spaces per shop on the Locations screen; agreement types
  (default price, how often, roster hours a week) from Businesses → _Agreement types_; each business's
  agreements on its page (shop, space, type, dates, its own terms, status, signed date, notes). They're
  confidential: admins with _Create and change space agreements_ or _See confidential vendor records_
  see them, and prices need _See financial information_ too. A space can't be held twice at once; an
  active agreement links the business to the shop. Every change is in the audit log.
- **Required hours and rent from agreements:** on a shop's Hours tab, _Work out from agreements_
  previews each business's required hours for the block beside what's set now, and sets them (hours
  set by hand stay for businesses without agreements, and every figure stays adjustable). _Rent this
  block_ totals what the agreements charge, pro rata, with a CSV export.
- **Vendors see their own agreements** on My business, on the web and the phone.

- **Renewals:** from four weeks before a block's renewal deadline, businesses with agreements that would
  run past the block are asked, on My business (web and phone) and in _Things to do_, whether they're
  staying, leaving or want a change (with a note), for each agreement. No answer means staying. A
  reminder goes a week before the deadline to those who haven't answered; leaving or wanting a change
  tells the admins who manage agreements at once. On the shop's Hours tab, admins see the answers and
  can end the leavers' agreements on the block's last day in one step. After the deadline only admins
  can record an answer.

- **Documents and signing in the app:** an agreement can carry up to ten documents (the agreement
  itself, a floor plan), which the business can open on My business. _Ask to sign_ sends it to the
  business's people (a notification, an email if they don't use the app, and an item in _Things to do_);
  a draft is shown to them once they're asked. One of them signs by ticking that they've read it and
  agree, and typing their name; who signed, the name typed, when and from where are kept, the signed
  date is filled in, the admins are told, and it's in the audit log. Changing a signed agreement's
  terms or documents clears the signature, so it's signed again; notes and status don't. This is a
  click-to-sign record, not a certified e-signature service.

- **Rent uplift, changes and payments:** each block can carry a rent uplift (such as 20% for
  Christmas) on weekly, monthly and block rent, not one-off charges. On the shop's Hours tab, admins who
  manage agreements can change a business's rent for the block by hand (with why), record what's been
  paid (amount, date, note) or mark it paid in one step; each business shows as not paid, part paid
  or paid, with what's still to pay. The CSV has all of it. Vendors see their rent this block and
  what's left to pay on My business (web and phone), and admins who see money get _Rent still to pay_
  on the dashboard. Every change is in the audit log. Payments are recorded by hand until Xero or
  another payment method is connected.

- **Onboarding by agreement type and shop:** forms and tasks can go to _Businesses with an agreement_
  of a type, at one shop or any (active, or a draft they've been asked to sign). A task set to also
  go to people who join later reaches a business as soon as it gets such an agreement (when it's
  added, changed or sent for signing), so each kind of agreement can have its own checklist: sign the
  agreement, set up payment, submit availability, join Square, read the welcome and labelling
  guides, finish training. Vendors tick it off on the web or phone; admins see who's done it.

- **Insurance and documents:** each business keeps its public liability insurance, licences and
  certificates on My business (web and phone), with when each runs out; admins who see confidential
  records see them on the business page, and admins who manage the business can add or remove them
  (audited). A month before one runs out the business is reminded and gets an item in _Things to do_;
  once it has run out, the business and those admins are told. Renewing one (a new file and date)
  starts the reminders again, and admins are told when a business adds or renews a document.

- **Dashboard, part two:** for admins who can act on them, the Today page also shows businesses booked
  well past their hours where others at the shop are short (uneven shares), agreements waiting to be
  signed, renewals coming up with the answers so far, empty spaces, insurance and documents running
  out, and announcements not everyone has confirmed, alongside rent still to pay. Each follows the
  shop filter.

- **Fizz, text first (from Later):** _Ask Fizz_ on the web and phone answers questions about the
  person's own shifts, hours, availability and things to do, finds open shifts, shows who could cover
  a shift, and proposes blocking out days, taking a shift or saying they can't work one, each
  confirmed with a button. It works through the app's own endpoints as the person, so it sees only
  what they could; other people's names never go to the AI. Needs the Claude API key. Voice is next.

- **Applications (first part of Integrations):** a public form at `/apply` (the website can link to it,
  or post the same fields to `POST /applications`) takes a business name, what they make, contact
  details, shops, the kind of agreement and a start date. It's rate-limited and has a hidden field for
  bots. The applicant gets a thank-you email, and admins who manage people are told and see it on the
  dashboard and under Businesses → Applications. _Accept and set up_ creates the business and its
  shops (so its chats), its login, and a draft agreement sent for signing (which brings that type's
  onboarding), step by step through the app's own checks, and shows what went through. _Decline_ can
  email a note. Both are audited.

- **Spaces (first part of the Spaces stage):** a Spaces page for admins who see agreements shows each
  shop's spaces as free, held (by whom, until when), leaving (ending in the block, or said they're
  leaving), booked (someone starts later) or out of use; bump-in and bump-out for a chosen block (who
  starts and finishes, and whether they've signed), who asked for a change, and the waiting list.
  Applications can go on the waiting list, oldest first, and be offered a space later. Bump-in and
  out prints and exports as CSV.
- **Floor plans:** admins who manage settings add a picture of each shop's floor (a photo of a sketch
  is fine) and place each space on it by dragging, or by typing its position and size. The Spaces
  page shows the plan with every space coloured free, booked, leaving or held; the list stays as the
  full, accessible view.

- **System status:** an owner-only page showing whether each part of the Hub is working, the last
  day's traffic and response times, and recent server errors.

That completes the Soon stage, apart from what needs outside services: payments and invoices
through Xero, and website applications that set up a vendor automatically, are in Integrations.

## Later stages

| Stage          | Scope                                                                                                                                                                      | Weeks                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Soon           | Digital signatures; automatic rent and shift-obligation calculation; improved admin dashboard; renewals (stay, leave, change per space); guided onboarding; payment status | 8–12                                           |
| Integrations   | Website applications into the Hub (profiles, agreements, chats, groups created automatically); Xero invoices; Square sales reports; marketplace links                      | 6–10, depending on provider APIs and decisions |
| Fizz assistant | Text first, then voice, on the AI tool layer                                                                                                                               | 4–6 for a first version                        |
| Spaces         | Visual floor plans, vacancies, waiting lists, bump-in/out reports                                                                                                          | 4–6                                            |

## Running costs

Estimates in Australian dollars unless noted; check current prices when the accounts are opened.

| Item                                 | Cost                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Server (2 vCPU, 4 GB) through FlyWP  | About A$35–60 a month for the server, plus the FlyWP plan                                                                                |
| Off-site encrypted backups           | Under A$5 a month                                                                                                                        |
| Transactional email                  | A$0–25 a month at LFC's volume                                                                                                           |
| Apple Developer Program              | A$149 a year                                                                                                                             |
| Google Play                          | US$25 once                                                                                                                               |
| Expo (builds and push)               | Free plan to start; a paid plan only if build volume grows                                                                               |
| Claude API for AI rostering          | About US$5–30 a month (see [rostering](04-rostering-and-ai.md#model-and-cost))                                                           |
| Error tracking and uptime monitoring | Free tiers to start                                                                                                                      |
| Maintenance and support              | A monthly retainer for security updates, dependency and Expo SDK upgrades (twice a year), backups checks and small changes; to be agreed |

Not needed: per-user licences. Unlike Connecteam, costs do not grow with the number of vendors.
