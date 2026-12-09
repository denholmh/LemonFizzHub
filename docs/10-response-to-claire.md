# 10. Response to Claire (draft)

A draft reply to Claire's clarification email, followed by answers to the "Questions for Denholm" in
the meeting notes. Effort is in developer-weeks; add the dollar figures from the agreed rate before
sending. Placeholders are in [square brackets].

---

**Subject:** Lemon Fizz Hub: your questions on rosters, hours and admin access

Hi Claire,

Thanks for reading through it all so carefully. Short answer: **yes, everything you've described fits
the system**, and a few parts are already built. Point by point:

**1. Vendor contact details visible to other vendors**
Yes. Every vendor will see each other's email and phone in the directory, with buttons to call,
email or message. Agreements, private notes and documents stay visible only to you and the admins you
choose. _Cost: none; it already works this way._

**2. Vendors can't drop themselves from a shift**
Agreed, and it's simpler than a "drop" button. Vendors can view their shifts, acknowledge them, claim
open shifts and ask for swaps or cover. If they can't work, they tap _Unable to work this shift_, which
offers the four options from our meeting (arrange a swap, arrange their own replacement, advertise a
paid cover opportunity, or request Lemon Fizz cover). The shift stays theirs until a replacement is
confirmed. Only an admin you've authorised can remove someone. _Cost: none._

**3. Multiple rosters with shared availability**
Yes:

- a roster for each shop, plus rosters you create yourself for workshops, events, bump-ins or training;
- availability entered once by each vendor and used by every roster;
- you choose which vendors or groups can see each roster and claim its shifts;
- the system blocks double bookings across all rosters (it's enforced by the database itself, so it
  can't slip through);
- every vendor sees all their shifts in one place, whichever roster they come from;
- opening a new shop or adding a new kind of roster is a form in Settings, not a development job.

_Cost: about 1.5–2.5 extra weeks ([$X–$Y])._

**4. Contractual hours per shop, with an override**
Yes. Required, allocated and completed hours are tracked per business, per shop and per block. Every
shift records where it's worked and which shop's hours it counts towards; normally they're the same,
and you (or an admin you allow) can change the second one, so Mount Barker hours can be worked at
Blackwood. One thing to settle together: which business gets the hours when shifts are swapped or
covered. I've suggested rules in the attached plan. _Cost: about half a week to a week ([$X–$Y])._

**5. Admins and permissions**
Yes, and this part is already built so you can try it. You can add admins yourself, create roles such as
"Roster coordinator" or "Communications", tick exactly what each role can see and do, and give a role
for all shops or only particular shops. Financial information, agreements and confidential vendor
records are separate permissions, so someone can manage rosters, approve swaps and run communications
without seeing any of them. Only you can create admins who can manage other admins, and changes apply
straight away. _Cost: about 1.5–2 weeks in total, most of which is done._

**Also new: AI-assisted rostering**
I'd like to add an AI assistant to the roster builder. The rostering engine still does the maths
(availability, rules and fair allocation), and the assistant makes it easier to use: you can type rules
in plain English ("Maya can only do 9–10am openings at Blackwood"), get a plain-English summary of each
draft, and ask for changes ("give Sam fewer Saturdays and fill from whoever is furthest under their
hours"). It only ever suggests; nothing changes until you approve it, and it never sees contact details,
agreements or financial information. _Cost: about 2–3 weeks ([$X–$Y]), plus roughly US$5–30 a month in
usage._

**In total**, your clarifications add about 3.5–5.5 weeks to the plan, and the AI assistant another
2–3 weeks. I've put the full plan, timeline and running costs in the attached document, along with
answers to the questions from our meeting notes.

Happy to walk you through the admin and permissions screens whenever suits.

Thanks,
Denholm

---

## Answers to "Questions for Denholm"

**Is an intelligent scheduling engine feasible within budget? Can existing optimisation tools be used?**
Yes. We use Google's free, open-source OR-Tools solver, which is built for exactly this kind of
scheduling. We write the Lemon Fizz rules for it; we don't build a solver. See
[rostering](04-rostering-and-ai.md).

**Can it generate variable shift lengths across multiple shops, respect individual restrictions and
allocate fairly?**
Yes. It works from opening hours, chooses shift start and end times within your length rules, applies
each person's restrictions across all shops and rosters, and spreads hours in proportion to each
business's obligation (your 30/60/90 → 21/42/63 example). It also explains when someone falls short and
why: low demand, limited availability or their own restrictions.

**What is realistic for the first release? What's inexpensive now vs complex or costly?**
Release 1 covers the full "essential" list. Inexpensive: directory, chats, announcements, Knowledge Hub,
forms, permissions (largely done or straightforward). Complex: the rostering engine and the cover
workflows. Costly or dependent on decisions: payments, contracts and integrations, which are staged
later. See [roadmap](09-roadmap.md).

**How should business, user, space and agreement records be structured to avoid rebuilding later?**
One business record; people log in for a business; each space agreement links a business to a space in
a shop for a period; agreements create hour commitments per shop per block; shifts record who worked,
for which business, and which shop's hours they count towards. Applications, contracts, renewals and
payments all hang off agreements later without restructuring. See [domain model](03-domain-model.md).

**How can website applications, contracts, payments and renewals be integrated in stages?**
In this order: (1) agreements and renewals inside the Hub; (2) website applications create a pending
business and agreement for you to approve, which then sets up chats, groups and onboarding;
(3) digital signatures on generated agreements; (4) payments and Xero invoices once the payment method
and authorisation questions are settled.

**Can cover requests, eligibility checks, deadlines and charges be automated? How should contractual
hours be credited?**
Requests, eligibility checks (shop authorisation, training, availability, clashes), deadlines,
reminders and escalation: yes, in release 1. Charges: the system can calculate and display them in
release 1, but raising invoices automatically waits for the agreement wording and payment decisions you
flagged. Crediting: proposed rules are in the [domain model](03-domain-model.md#hours-and-crediting) for
us to confirm.

**What accessibility features are achievable initially? Which voice technologies? Can Fizz be added
later?**
From the start: screen reader support (VoiceOver, TalkBack), text that follows the phone's text-size
setting, high contrast, large labelled buttons, list views instead of calendars, and a guided
availability flow, aiming for WCAG 2.2 AA, with your blind vendor testing real tasks. Voice: phones'
built-in dictation and voice control work from day one; Fizz is designed to be added later on the same
building blocks as the AI roster assistant, using existing speech technology.

**Native app, web app or a combination? How will push notifications work? Can Connecteam data be
migrated?**
A combination: a web app with the full admin back office, and iPhone and Android apps built from one
shared codebase for day-to-day use. Push notifications go through Apple's and Google's services via
Expo, with separate channels for messages and roster updates. Connecteam data that can be exported
(people, groups, upcoming shifts) is imported by a one-off script; we'll check what your account can
export, as chat history may not be.

**Estimated development costs by stage, recurring costs, timeline and support?**
Release 1 is about 26–37 developer-weeks in four milestones, with rosters usable after the first.
Running costs are roughly A$60–150 a month (server, FlyWP, email, backups and AI usage) plus app store fees, with no per-user licences. Support is
best as a small monthly retainer. Details in the [roadmap](09-roadmap.md).

**Who owns the code and data? What happens if we change developer?**
Lemon Fizz should own the code repository, the server, the app store accounts and all data, with me
added as a collaborator. It uses mainstream tools and is documented, so another developer could take
over. See [ownership](08-security-privacy.md#ownership).
