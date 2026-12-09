# Lemon Fizz vendor app — Xcode mockup

A clickable SwiftUI mockup of the app described in the planning document (revision 3).
Everything runs on in-memory sample data; nothing talks to a backend.
Sales and stock are deliberately left out: the app covers rostering, check-in, messaging,
the directory and the knowledge base only.

## Run it

1. Open `LemonFizz.xcodeproj` in Xcode 16 or newer.
2. Pick an iPhone simulator and press Run (⌘R).
3. On the sign-in screen tap "Email me a magic link", then open it as Maya (vendor) or Claire (owner).
   You can swap roles any time under More → Mockup controls.

If Xcode will not open the project file, create a new iOS App project called `LemonFizz`
(SwiftUI, iOS 17), delete its generated Swift files, and drag the contents of the inner
`LemonFizz` folder in.

## What is in it

| Area | Vendor (Maya) | Owner (Claire) |
|---|---|---|
| Sign in | Simulated magic link | Same |
| Scheduling | My shifts, claim, offer for swap, drop | Shift-first roster: shop → day → slots → assign → publish, recurring templates |
| Check-in | Tap to check in on today's shift | Live "who's covering today" with gaps |
| Messaging | 1:1 with Claire, shop crew chats, announcements | All threads, plus Broadcast |
| Directory | Who's who and what they make | Plus contact details and plan tier |
| Knowledge base | Read | Edit in-app |

## Things to know

- **Brand colours are placeholders.** They live in six lines at the top of `LemonFizz/Shared/Theme.swift`.
- **All data is invented**: vendor names, plan tiers and procedures.
  It is in `LemonFizz/Models/MockData.swift`.
- Changes reset when the app restarts.
