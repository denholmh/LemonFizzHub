# 5. Admins and permissions

Claire asked to add admins herself, decide what each can see and do, keep some away from financial,
contract and confidential information, and assign permissions by location. This is built and working in
the web app under **Team & access**.

## How it works

- **Owner.** Claire's account has every permission everywhere and cannot be restricted or removed by
  anyone else. The first owner is created on the first deploy from `OWNER_EMAIL`.
- **Roles.** The owner creates roles (for example _Roster coordinator_, _Communications_, _Location
  manager_), each a set of permissions from the catalogue below.
- **Assignments.** A person is given one or more roles, each for **all shops** or **only specific
  shops**. Someone can be a Location manager at Mount Barker and a Roster coordinator everywhere.
- **Changes apply immediately.** Permissions are checked on every request, so removing access takes
  effect at once; there is no "log out and back in".
- **Safety rails.** Only the owner can create or hand out roles that include _Manage admins_; nobody can
  change their own access; the owner can't be demoted.
- **Location chats follow access.** Admins with _Shop & business chats_ for a shop are added to that
  shop's location chat and its businesses' chats automatically, and removed when that access ends.

## Permission catalogue

Defined once in `packages/shared/src/permissions.ts` and enforced by the API. "Per shop" permissions
honour the shop limits on an assignment; the others apply across the whole organisation.

| Group          | Permission              | What it allows                                                                     | Per shop |
| -------------- | ----------------------- | ---------------------------------------------------------------------------------- | -------- |
| People         | Manage vendors          | Add and edit businesses and vendor logins                                          | ✅       |
| People         | Confidential records 🔒 | See agreements, private admin notes, documents                                     | ✅       |
| People         | Financials 🔒           | See rent, charges, payments                                                        | ✅       |
| People         | Agreements 🔒           | Create and change space agreements                                                 | ✅       |
| Rostering      | View rosters            | See full rosters and vendor availability                                           | ✅       |
| Rostering      | Build rosters           | Build, edit and publish rosters                                                    | ✅       |
| Rostering      | Override allocations    | Override availability and personal rules, and remove vendors from allocated shifts | ✅       |
| Rostering      | Approve swaps & cover   | Approve shift swaps and cover arrangements                                         | ✅       |
| Rostering      | Adjust hours            | Adjust required hours and which shop a shift counts towards                        | ✅       |
| Communication  | Announcements           | Publish announcements                                                              | ✅       |
| Communication  | Shop & business chats   | Be included in location chats and business/admin chats                             | ✅       |
| Communication  | Manage group chats      | Create group chats and manage chat members                                         | ✅       |
| Communication  | Knowledge Hub           | Edit the Knowledge Hub                                                             | —        |
| Communication  | Forms & tasks           | Create forms, tasks and checklists                                                 | —        |
| Administration | Shops & settings        | Manage shops, rosters, blocks, agreement types and groups                          | —        |
| Administration | Manage admins 🔒        | Add and remove admins and set their permissions (owner-granted only)               | —        |
| Administration | Export data             | Export data                                                                        | —        |

🔒 marks permissions the admin console flags as sensitive.

## Claire's examples

| Need                                                                                                                       | Set-up                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone who manages rosters, approves swaps and handles communications, without financial, contract or confidential access | A role with _View rosters_, _Build rosters_, _Approve swaps & cover_, _Announcements_, _Shop & business chats_. Leave the 🔒 permissions out.      |
| A manager for one location as the business grows                                                                           | A _Location manager_ role assigned for **only** that shop. They see and act on that shop's rosters, vendors and chats, and nothing at other shops. |
| Change someone's responsibilities                                                                                          | Edit their access in Team & access; it applies on their next action.                                                                               |
| Remove an admin                                                                                                            | _Remove admin access_ in the same dialog. Their vendor or staff login (if any) is unaffected.                                                      |

## What vendors can see

- Every signed-in person sees the **directory**: businesses, the people who log in for them, and their
  email and phone, so vendors can contact each other directly.
- Agreements, private admin notes, documents and financial details are returned by the API only to
  people with the matching permission (the owner, or an admin with it for that shop). They are left out
  of responses, not merely hidden in the interface.
- Vendors see their own business's records, hours and agreements.

## Enforcement

- Each API route declares the permission it needs; scoped permissions are checked against the shop of
  the record being read or changed.
- Lists are filtered to the shops an admin can act on.
- Confidential fields are only added to responses after a permission check.
- Sensitive actions (access changes, exports, overrides, confidential record views) are written to
  the audit log, which people with _Add and remove admins_ read under Team & access → Activity.
- Tests cover the rules above (`apps/api/test/permissions.test.ts`).
