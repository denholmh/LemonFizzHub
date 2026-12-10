# 1. Product scope

Lemon Fizz Hub replaces Connecteam for the Lemon Fizz Collective (LFC): one place for rosters, cover,
messaging, announcements, the Knowledge Hub, forms and vendor records, built around how LFC actually
works (businesses holding spaces in shops, block-based contractual hours) rather than around employees.

Sources: the December 2026 meeting notes (sections 01–08), Claire's clarification email, and the SwiftUI
mockup (planning document revision 3). Where they disagree, the newer source wins; see
[Conflicts with the mockup](#conflicts-with-the-mockup).

## Who uses it

| Role   | Who                              | What they need                                                                                                                                    |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner  | Claire                           | Everything, including adding and removing admins and setting their permissions. Cannot be locked out.                                             |
| Admin  | Jane, future location managers   | Only what the owner grants them, optionally limited to specific shops (see [permissions](05-permissions.md)).                                     |
| Vendor | People who log in for a business | Their business's shifts, hours, availability, cover, chats, announcements, Knowledge Hub, forms and tasks. Several logins can share one business. |
| Staff  | Non-vendor helpers (later)       | A login with no business; access through groups.                                                                                                  |

## Principles

- **One business record, reused everywhere.** A business holds one or more space agreements, each in a
  shop and a block, and its obligations flow from those. Enter once, reuse everywhere.
- **Data, not code, for new things.** New shops, rosters, blocks, agreement types, groups and rules are
  created in the admin console. No developer is needed when LFC opens a shop or runs an event.
- **Draft, review, publish.** Automation (including AI) proposes; an authorised person approves.
- **Vendors stay responsible.** There is no "drop shift". A vendor who cannot work uses
  _Unable to work this shift_, and the shift stays theirs until a replacement is confirmed.
- **Accessible from day one.** WCAG 2.2 AA, VoiceOver and TalkBack, adjustable text, list views
  alongside every calendar, nothing that relies on colour alone.
- **Don't rebuild what LFC already has.** No payroll, award calculation, GPS, clock-in/out, HR, leave,
  video calls, inventory or shopping. Square, Xero and WooCommerce/Dokan stay; we integrate later.

## Release plan

Effort estimates and costs are in the [roadmap](09-roadmap.md).

### Release 1: replace Connecteam (the "from the outset — essential" list)

| Area                | Included                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Records             | Businesses, logins per business, shops, spaces, agreement types, agreements, blocks, groups; required hours per business per shop per block, with manual adjustments and seasonal uplifts.                                                                                         |
| Rosters             | Shop rosters plus custom rosters (workshops, events, bump-ins, training); per-roster access and claim rules; opening hours and date overrides; staffing levels; one availability record shared by every roster; conflict detection across all rosters; a unified "my shifts" view. |
| Automatic rostering | Draft generation from opening hours, availability, rules and fair proportional allocation; draft review with coverage gaps, clashes and allocation percentages updating live; lock, regenerate selected days or weeks, save and publish; notify affected vendors.                  |
| AI assistance       | Natural-language rules, a plain-English explanation of each draft, and conversational adjustments ("give Sam fewer Saturdays"). Always reviewed by an admin. See [rostering](04-rostering-and-ai.md).                                                                              |
| Shift management    | Acknowledge shifts; claim open shifts; _Unable to work this shift_ with the four options (A swap, B own replacement, C advertised paid cover, D Lemon Fizz cover request) as tracked workflows. Automatic charging waits for the agreement and payment decisions.                  |
| Hours               | Required, allocated, unallocated and completed hours per business, per shop, per block; the shop a shift is credited to can differ from where it is worked.                                                                                                                        |
| Communication       | Private, group, location and business/admin chats with read receipts, search and attachments (built); announcements with targeting, scheduling, read receipts and optional acknowledgement (built).                                                                                |
| Knowledge Hub       | Categories, articles with images, video, PDFs and links; audience restrictions; pinning; search.                                                                                                                                                                                   |
| Forms and tasks     | Reusable forms, targeted assignments with deadlines, response tracking and CSV/Excel export; tasks and checklists; basic onboarding checklists by agreement type and shop.                                                                                                         |
| Vendor home         | My business (spaces, agreements, hours), things I need to do, upcoming shifts, quick access.                                                                                                                                                                                       |
| Admin               | Team and access (built), dashboard v1 with filters, data export, audit history.                                                                                                                                                                                                    |
| Platform            | Web app, iPhone and Android apps, push notifications, secure sign-in, backups.                                                                                                                                                                                                     |

### Soon (as budget permits)

Digital signatures; automatic rent and shift-obligation calculation; improved admin dashboard
(unfilled shifts, unequal allocation, pending cover, expiring insurance and so on); website application
integration with automatic creation of profiles, chats and groups; guided onboarding; renewals
(stay, leave or change per space, with roll-over by default); payment status; guided availability
("what dates can't you work?") as an alternative to the calendar.

### Longer term

End-to-end applications, contracts, payments and block roll-overs; Xero and Square integration and sales
reports; marketplace links and shared login with WordPress/Dokan; visual floor plans and vacancy
planning; **Fizz**, the optional voice and text assistant, built on the same tool layer as AI rostering
(see [architecture](02-architecture.md#ai-and-the-future-fizz-assistant)).

## Platform matrix

The web app is the full back office and has the most functionality. The mobile apps focus on what
vendors and admins do day to day, on the go. Anything missing from mobile is still reachable on the
web, including from a phone browser.

| Capability                                                                | Web                                                | iOS / Android                |
| ------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------- |
| Sign in with an emailed link or 6-digit code                              | ✅                                                 | ✅ (link opens the app)      |
| Messages: private, group, location, business chats; read receipts; search | ✅ three-pane, details panel, mute, group creation | ✅ chats, typing, read state |
| Notifications inbox                                                       | ✅                                                 | ✅ plus push                 |
| Directory with contact details (vendors see each other's email and phone) | ✅                                                 | ✅ call, email, message      |
| My shifts, acknowledge, claim open shifts, _Unable to work this shift_    | ✅                                                 | ✅                           |
| Availability: weekly pattern, exceptions, submit                          | ✅ calendar and list                               | ✅ list and guided flow      |
| My business: spaces, agreements, hours per shop per block                 | ✅                                                 | ✅ summary                   |
| Announcements: read and acknowledge                                       | ✅                                                 | ✅                           |
| Knowledge Hub: read and search                                            | ✅                                                 | ✅                           |
| Forms and tasks: complete                                                 | ✅                                                 | ✅                           |
| Approve swaps and cover; today's coverage; quick shift edits              | ✅                                                 | ✅ (admins)                  |
| Roster builder: generate, review, drag and resize, lock, publish          | ✅                                                 | — (read-only roster view)    |
| AI roster assistant                                                       | ✅                                                 | —                            |
| Records: businesses, spaces, agreements, blocks, hours adjustments        | ✅                                                 | —                            |
| Publish announcements, edit the Knowledge Hub, build forms                | ✅                                                 | Announcements only           |
| Team and access: invite admins, roles, shop-scoped permissions            | ✅ (built)                                         | —                            |
| Settings: shops, rosters, agreement types, groups, rules                  | ✅                                                 | —                            |
| Dashboards, reports, CSV/Excel export, audit history                      | ✅                                                 | —                            |

## Conflicts with the mockup

The SwiftUI mockup was built from planning document revision 3, before the meeting. These points have
changed and need confirming. Revision 3 itself is not in the repository; please add it to `docs/` if
it holds anything the meeting notes don't.

| Mockup                                                       | Now                                               | Proposal                                                                                                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vendors can **drop** a shift                                 | Claire: vendors must not remove themselves        | No drop. _Unable to work this shift_ opens options A–D; only an admin with _Override allocations_ can remove someone.                                                                                                         |
| **Check-in** on today's shift, live "who's covering"         | Meeting notes: avoid clock-in/out                 | No check-in in release 1. _Shift acknowledgement_ covers responsibility, and "who's on today" comes from the published roster. A one-tap "I've opened up" could be added later if Claire wants it; it would not record times. |
| Shift-first roster with preset slots and recurring templates | Opening hours in, engine decides shift boundaries | Both: the engine generates shifts from opening hours; admins can still draw, move and resize shifts by hand, and save patterns as templates.                                                                                  |
| Native SwiftUI, iPhone only                                  | iPhone and Android required                       | One React Native (Expo) app for both, with the mockup's layout and tone as the design reference. See [ADR 0002](adr/0002-expo-react-native.md).                                                                               |
| Directory: contact details for the owner only                | Claire: vendors see each other's email and phone  | Contact details are visible to every signed-in user; agreements, notes and documents stay confidential (built this way).                                                                                                      |
| Sales and stock left out                                     | Unchanged                                         | Unchanged: Square stays the source of sales, with a later integration.                                                                                                                                                        |

## Open decisions

1. Hours accounting for swaps and cover: who is credited in each case (proposal in
   [domain model](03-domain-model.md#hours-and-crediting)).
2. Agreement wording, insurance, and legal and payment arrangements before automatic charges or paid
   cover (meeting notes 03 and 06).
3. Whether unsubmitted availability blocks rostering or is treated as flexible after a deadline.
4. Payment provider and the Xero integration approach (stage 2 or later).
5. Who owns the GitHub organisation, the app store accounts and the server (recommendation: LFC owns
   all three, with the developer added as a collaborator; see [security](08-security-privacy.md#ownership)).
