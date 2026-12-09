# ADR 0006: Rostering with a CP-SAT solver, assisted by Claude

**Status:** proposed · December 2026

## Context

Automatic, fair, rule-respecting rostering across shops is the top priority. LFC also wants AI
assistance.

## Options

1. Hand-written heuristics: quick to start, hard to make fair and correct as rules grow.
2. LLM-only rostering: flexible language, but no guarantee that hard rules hold or that allocation is
   fair; results vary run to run.
3. **Constraint solver + LLM assistant:** OR-Tools CP-SAT guarantees hard rules and optimises fairness;
   Claude turns plain-English rules into structured ones, explains drafts and drives the solver through
   tools for conversational changes.

## Decision

Option 3. The solver runs as a separate Python container with no database access; the API's AI tool
layer runs with the requesting user's permissions and only ever produces proposals.

## Consequences

- Every draft and AI proposal is verifiable against the rules; admins stay in control.
- The same tool layer later powers the Fizz assistant.
- Adds a Python service to maintain and a small Claude API usage cost; AI can be switched off without
  losing any function.
