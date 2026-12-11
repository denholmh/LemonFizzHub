# 4. Rostering engine and AI-assisted rostering

The meeting notes' highest priority is _"intelligent automatic rostering across locations, with fair
allocation and full admin control"_. This design splits the job in two:

- **An optimisation solver** does the maths: hard rules, coverage, fair proportional allocation. It is
  exact, repeatable and explainable, and it never breaks a hard rule.
- **AI (Claude)** handles language: turning rules written in plain English into structured rules,
  explaining a draft, and taking requests like "give Sam fewer Saturdays", which it turns into solver
  runs and proposals.

Neither publishes anything. An admin reviews every draft and every AI proposal, and the solver checks
every AI proposal against the hard rules before the admin sees it.

```mermaid
flowchart LR
  IN[Opening hours, staffing levels,<br/>availability, rules,<br/>hour commitments, locks] --> S[CP-SAT solver]
  S --> D[Draft roster<br/>+ metrics + issues]
  D --> UI[Admin review<br/>edit, lock, regenerate]
  AI[Claude:<br/>rules, explanations,<br/>conversational changes] -- proposes --> S
  D -- summary --> AI
  UI --> P[Publish → notify vendors]
```

## Built so far

The solver and the review of its drafts are working (`services/roster-engine`, _Generate draft_ in
the web roster builder):

- **Drafts a shop roster for one day, one to four weeks, or the rest of a block.** A block longer than
  four weeks is drafted in even parts of four weeks or less, one after another in the background; each
  part counts what the ones before it drafted, and a stop keeps the part in hand and skips the rest. Shift times are chosen inside opening hours on the
  half hour, between the admin's shortest and longest lengths (3 to 4.5 hours by default; a day shorter
  than the shortest shift is one shift). Staffing levels and date overrides are followed.
- **Hard rules:** availability (weekly and dates), no overlap with shifts on any roster, one shift a
  person a day (counting shifts elsewhere), never more people on than the staffing level, and only
  people who can see the roster (businesses trading at the shop, plus groups and businesses given
  access). Published shifts and locked drafts stay; other drafts in the range are replaced.
- **Fairness:** shares per block as below, less what each business already has, spread over the
  block's unrostered days and scaled to what the chosen dates need. Shortfalls and extra hours are
  priced more steeply the further a business is from its share, so they spread in proportion. People
  with no required hours only cover what nobody else can.
- **Personal rules** (`roster_rules`, the _Rules_ tab), for one person, a business or everyone, at one
  shop or every shop: longest and shortest shift, most shifts and hours a week (counting shifts
  already booked that week anywhere), clear days between shifts across shops, earliest start and
  latest finish. Several rules of a kind combine to the strictest. A personal longest shift below the
  roster's shortest brings that person's shortest down with it. Admins set rules, reasons included;
  a rule for every shop needs roster permission at every shop.
- **Limits people set themselves** (_Your limits_, under availability on the web and the phone):
  the longest shift they can do and the most hours a week, which hold everywhere like any rule, and
  the hours they'd like a week. They're saved as rules for every shop marked _Set by them_; admins see
  them on the Rules tab but can't change or remove them, and add their own rule where they need a
  stricter one (the strictest applies). The person sees what Lemon Fizz has set for them as well.
- **Hours they'd like a week:** a preference, set by the person or an admin. Within a business, the
  draft shares the business's hours out towards what each person would like, less what they already
  have that week (for part of a week, that part's share of it). It ranks after coverage and each
  business's fair share: it decides who in the business works, never how much the business gets.
  Going over costs twice as much as falling short.
- **Preferences** (also on the _Rules_ tab, marked _Preference_): days someone would rather not work
  or likes working, times they'd rather not start before or finish after, and the hours they'd like a
  week. The engine prices them
  just below fairness and far below coverage, so they mostly decide who works which day (swapping days
  between people costs no fairness). The draft summary lists any shift that goes against a preference
  because nobody else could do it, and a shift placed by hand on such a day shows a gentle note rather
  than a rule warning.
- **Rules by hand:** when choosing who to put on a shift, the builder marks anyone it would break a
  rule for (_Breaks their rule: shifts of 2h at most_), counting their other shifts that week and
  nearby at any shop, and lists them after people who need no override. Putting them on anyway needs
  _Override allocations_ and a confirmation, as for working outside availability, and is logged.
  Vendors can't claim an open shift that would break their rules; their open shifts say why. A shift
  moved or resized by hand afterwards shows _Against a rule_ rather than being refused.
- **Gaps** nobody can cover are left as empty draft shifts, so they show on the roster to fill by
  hand or open for claiming.
- **Review:** a summary of each draft (coverage, gaps, each business's share, hours drafted, block
  figures, and reasons: low demand, limited availability, coverage trade-off, no required hours) is
  kept in `roster_runs` and shown above the week. The admin edits, locks and publishes as usual.
- **Time:** a request waits for the draft, usually 4 to 10 seconds a week. The solver stops at a time
  limit (5 seconds plus one per day, at most 30) or once its best draft hasn't improved for 3 seconds.

The first two AI features are built too, and stay off until a Claude API key is set
(`ANTHROPIC_API_KEY`):

- **Rules in plain English** (_Describe a rule_ on the Rules tab): names in the admin's text are
  replaced with references (P1, B1) before it's sent, the reply is structured output matching the rule
  kinds, and each suggestion is checked against the same validation as the form and against the
  admin's shops. The admin adds each one, or edits it first; questions and parts that aren't a rule
  kind yet are shown alongside.
- **Draft explanations** (_Explain this draft_ on the draft summary): the draft's figures, with
  businesses as references, turned into a few plain sentences; kept with the draft so it's asked for
  once.

- **Changing a draft in plain words** (_Change this draft_ on the draft summary): the admin says what
  to change ("give Sam fewer Saturdays, and Maya can't start before 10"); the assistant suggests rules
  and preferences, the admin ticks the ones to keep, and they're saved and the same dates drafted
  again. Without a key, the same section offers _Draft these dates again_ after adding rules by hand or
  locking shifts.
- **Stability between drafts:** drafting dates again keeps the last draft where nothing needs to
  change: the same people on the same days, ideally at the same times. It ranks after preferences, so
  a new rule or preference still moves what it has to, and costs about half an hour of fairness at
  most; the summary says how many people stayed on the same days.

Not built yet: preferred shops.

## Answers to the meeting-notes questions

- **Is an intelligent scheduling engine feasible within budget? Can existing tools be used?** Yes.
  Google OR-Tools' CP-SAT solver is free, open source (Apache 2.0) and among the best at exactly this
  kind of problem (shift scheduling with hard and soft constraints). We write the model, not a solver.
- **Variable shift lengths across shops, individual restrictions, fair allocation?** Yes. The engine
  chooses shift boundaries within the opening hours, per shop and per day, honours each person's
  restrictions across all rosters, and spreads hours in proportion to each business's obligation.

## Inputs

| Input                                               | Source                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Opening hours and staffing levels per shop, per day | `opening_hours` + date overrides (holidays, events, late nights, double staffing)                       |
| Period and block                                    | The block being rostered (or selected days and weeks within it)                                         |
| People and the businesses they work for             | `business_members`, `roster_access` (who may be rostered here)                                          |
| Availability                                        | Weekly patterns + exceptions: unavailable (hard), preferred (bonus), blank (flexible once submitted)    |
| Rules                                               | `roster_rules`: hard restrictions and soft preferences at everyone, shop, business or person level      |
| Already fixed shifts                                | Locked assignments and published shifts in **other** rosters, so nobody is double-booked across rosters |
| Targets                                             | `hour_commitments` per business, per shop, per block                                                    |

## Model

Time is cut into 15-minute slots. For each shop and day the engine builds **candidate shifts**: every
start and end within opening hours that satisfies the length rules (default 3–4.5 hours; 8–8.5 hour full
days for people who prefer them; short local shifts such as 9–10am only for people with that exception).
Decision variable: `x[p, s] = 1` if person `p` works candidate shift `s`.

**Hard constraints** (never broken; an admin can override afterwards with _Override allocations_, which
is logged):

- Coverage of every slot at the required staffing level (if impossible, the gap is reported, not hidden).
- No overlap for a person across all rosters, including fixed shifts elsewhere.
- Unavailable times; shops a person may not work at; roster access.
- Mandatory personal restrictions, for example "maximum 2-hour shifts" or "a full day between shifts
  across both locations"; maximum shifts or hours per day; minimum rest.
- Locked shifts and assignments.

**Soft goals** (weighted, admin-tunable):

1. **Fair, proportional allocation** (the main objective; below).
2. Preferred times and shops, preferred full days, mornings or late nights.
3. Practical shift lengths (fewer very short shifts), continuity within a day.
4. Stability: when regenerating, stay close to the previous draft except where something changed.

### Fair, proportional allocation

For each shop and block, the engine computes the **demand ratio**:

```
ratio = hours needed to cover the roster / total contractual hours offered
target(business) = ratio × required hours(business)
```

The plan capped the ratio at 1. As built it isn't capped: when a block needs more hours than
businesses are required to do, someone still has to cover them, and sharing the extra in the same
proportion is the fair default. The draft summary says so, and suggests adding required hours or
leaving shifts open to claim if that's too much.

It then minimises each business's deviation from its target, both in total and in the worst case
(so nobody lands far from the rest), separately by shop and block.

Claire's example: if only 70% of hours are needed, businesses with 30, 60 and 90 required hours get
targets of **21, 42 and 63**, rather than some getting 40% and others 95%.

After solving, every business gets an allocation percentage and, where it is below target, a reason:

| Flag                 | Meaning                                                                               |
| -------------------- | ------------------------------------------------------------------------------------- |
| Limited availability | The business's people offered fewer workable hours than the target                    |
| Restrictions         | Its hard rules (for example 2-hour maximum) made the target unreachable               |
| Low demand           | Fewer hours were needed than everyone's obligations; everyone is proportionally lower |
| Coverage trade-off   | Covering a gap required moving hours elsewhere                                        |

This is the meeting notes' "distinguish insufficient staffing demand from limited availability".

### Scale

LFC's size (a few shops, tens of vendors, 6–10 week blocks) gives a model of tens of thousands of
variables after availability filtering, which CP-SAT handles in seconds to a few minutes. Drafts
run in the background with a time limit (5 seconds plus one a day, at most 30), and stop sooner once
the draft stops improving. The admin sees progress live and can stop early and keep the best draft
found. If a long block ever proves slow, the engine solves week by week while carrying fairness
targets forward.

How it works: starting a draft gathers who can work, their rules and the fair shares while the
request waits, so mistakes come straight back; the request then returns and the API asks the engine
for a stream: a line of progress about once a second (how much of the opening hours the best draft
so far leaves unfilled), then the result. Where the draft has got to is kept in Redis, renewed while
it runs, so any API container can answer _how's it going?_ and pass on _stop_ (the engine's
`POST /stop`); the web page checks every second. If the API goes away mid-draft, the engine notices
it can't write and stops; if the API shuts down, its drafts stop and save what they have.

## Admin review and publishing

The web roster builder shows a timeline per shop (and a list view for screen readers):

- Coverage gaps, clashes, rule warnings and allocation totals and percentages per business, updating as
  shifts are added, removed, moved, resized or reassigned.
- Lock any shift or assignment; regenerate selected days or weeks without losing locked changes.
- Save drafts; publish only on approval; vendors affected by a published change get a push and an
  in-app notification, and must acknowledge new shifts.
- Overrides of hard rules need _Override allocations_ and a reason, and are logged.

## The AI layer

Built on the Claude API from the TypeScript back end (`@anthropic-ai/sdk`). Four features, in order of
value:

### 1. Rules in plain English

An admin types _"Maya can only do 9 to 10am openings at Blackwood on school days, and never more than
two hours"_. Claude returns structured rules matching the `roster_rules` schema, plus questions about
anything ambiguous ("Which days count as school days?"). The admin sees them as editable cards and saves
them; nothing is saved automatically.

Implementation: structured outputs, so the response is guaranteed to match the schema. A sketch:

```ts
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const client = new Anthropic(); // ANTHROPIC_API_KEY from the environment

const response = await client.messages.parse({
  model: 'claude-opus-5-5',
  max_tokens: 16000,
  system: [
    {
      type: 'text',
      text: RULES_SYSTEM_PROMPT,
      cache_control: { type: 'ephemeral' },
    },
  ],
  messages: [
    {
      role: 'user',
      content: `People: ${pseudonymousRefs}\n\nRule: ${adminText}`,
    },
  ],
  output_config: { effort: 'medium', format: zodOutputFormat(RuleDraftSchema) },
});
if (response.stop_reason === 'refusal' || !response.parsed_output) {
  // show "couldn't interpret that rule; please use the form" instead
}
```

### 2. Draft explanations

After each run, Claude turns the solver's metrics and flags into a short, plain-English summary for the
admin: what was covered, where the gaps are and why, which businesses are below target and the reason,
and the trade-offs it noticed. The numbers come from the solver; Claude only explains them, and the
summary links to the underlying figures.

### 3. Conversational adjustments

In the roster builder, an assistant panel takes requests such as _"Sam can't do Saturdays in December;
fill from whoever is furthest under target"_ or _"rebalance Blackwood week 3 so no one is above 80%"_.
Claude works through tools that run with the admin's permissions and shop scope:

| Tool                 | Does                                                                              |
| -------------------- | --------------------------------------------------------------------------------- |
| `get_draft_summary`  | Coverage, gaps and allocation for a shop and date range                           |
| `get_person_summary` | One person's hours against target, availability summary, rules                    |
| `find_candidates`    | Eligible people for a shift, ranked by the solver's own scoring                   |
| `rerun_solver`       | Re-solve selected days with extra constraints or locks; returns a proposal        |
| `propose_changes`    | Validate a set of moves against every hard rule; returns violations or a proposal |

The result is always a **proposal**: a diff the admin accepts, edits or discards. Tools are defined with
`strict: true` so their inputs always match the schema, and the tool loop is our own code so each step is
logged and nothing is applied without the admin's click.

### 4. Cover suggestions

When a vendor taps _Unable to work this shift_, the system lists eligible replacements (authorised for
that shop, available, no clashes, within their rules), ranked so that people under target come first.
The ranking is deterministic; Claude can draft the message to send them.

### Fizz (built, text)

_Ask Fizz_ (web and phone, for people in a business, when a Claude API key is set) answers questions
such as "When is my next shift?", "How are my hours this block?", "What do I need to do?", "Any open
shifts I could take?", "Block out the 24th and 26th", or "Who might cover my Saturday?".

- **Tools run as the person.** Each tool calls the app's own endpoints internally with the person's own
  sign-in (`my_shifts`, `open_shifts`, `my_hours`, `things_to_do`, `my_availability`, `cover_options`),
  so every permission check applies and Fizz can never see more than they could in the app. Rent,
  agreements and documents aren't offered to it.
- **Nothing changes without a tap.** `propose_block_out`, `propose_claim` and `propose_cant_work` only
  check the request and return a button; tapping it calls the normal endpoint (block out days,
  claim the shift, or open My shifts to choose how a shift is covered).
- **Other people stay in the app.** `cover_options` gives the model a count only; the names appear on
  the person's screen as a card.
- **Not stored.** The app sends the last few turns with each message; the server keeps nothing but the
  usual request log, and the loop stops after six steps. Tools are strict and the loop is our own code.
- Voice comes later, on the same tools.

## Guardrails

- The app works fully without AI; every AI feature is an optional shortcut, switchable off in Settings.
- AI never publishes, never edits a published roster directly, and never bypasses permissions.
- Every AI proposal is checked by the solver against hard rules before it is shown.
- AI-originated changes are marked in `roster_changes`.
- Refusals and errors fall back to the manual path with a clear message. Server-side model fallbacks
  are enabled so a refused request can be retried on another model automatically.

## Privacy and data handling

- **Data minimisation.** Claude receives pseudonymous references (`V12`, `Shop B`), hours, times and
  rule text, mapped back to names inside our API. It never receives contact details, agreements,
  financial information, private notes or documents.
- **Location.** The Claude API processes requests in the US or globally (the `inference_geo` setting
  accepts `us` or `global`; there is no Australia-only option). Under the Australian Privacy Principles
  (APP 8, cross-border disclosure), LFC's privacy policy should say that limited roster data is
  processed by an overseas AI provider. Minimisation keeps that data low-risk.
- **Retention and training.** Use an organisation API account under Anthropic's commercial terms;
  confirm the retention settings and current terms when the account is set up.

## Model and cost

- **Model:** Claude Opus 5.5 (`claude-opus-5-5`) for all four features, with effort tuned per feature
  (`medium` for rule capture and explanations, `high` for conversational adjustments). Thinking is
  always on for this model; effort is the control.
- **Prompt caching** on the stable system prompt, rule catalogue and tool definitions, so repeat calls
  pay a fraction of the input price for the shared part.
- **Price (list, November 2026):** US$4 per million input tokens and US$20 per million output tokens.

| Feature                                      | Typical call                     | Approximate cost   |
| -------------------------------------------- | -------------------------------- | ------------------ |
| Rule capture                                 | 3k tokens in, 0.5k out           | about US$0.02      |
| Draft explanation                            | 20k in, 2k out                   | about US$0.12      |
| Conversational session (10 turns with tools) | 150k in (mostly cached), 15k out | about US$0.50–1.00 |

At LFC's scale that is roughly **US$5–30 a month**, depending on how often rosters are regenerated and
discussed. Prices should be checked against the current price list when the account is set up.

## Testing

- Golden scenarios, including the 30/60/90 example, mandatory 2-hour maximums, cross-shop rest rules and
  locked-shift regeneration, run in CI against the engine.
- Property checks on every draft: no hard rule broken, no overlaps across rosters, locked items kept.
- A shadow period: generate drafts for a real upcoming block alongside the Connecteam roster and compare
  with Claire before switching.

## Effort

| Piece                                                                                         | Weeks |
| --------------------------------------------------------------------------------------------- | ----- |
| Rostering data model, rosters, availability, rules, manual roster builder, publish and notify | 4–6   |
| Solver service, fairness model, diagnostics, background runs                                  | 3–4   |
| Draft review UI: live metrics, lock, regenerate selected days                                 | 2–3   |
| AI layer: rule capture, explanations, conversational adjustments                              | 2–3   |

These are part of the [roadmap](09-roadmap.md) totals.
