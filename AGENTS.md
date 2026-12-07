# ECLADO AI Agent Instructions

These instructions apply to the entire repository. Preserve existing product, security, payment, inventory, promotion, and deployment rules unless the user explicitly changes their requirements.

## UI Typography and Style Consistency

When adding or changing visible content or UI components, including copy added as part of a feature, first compare elements of the same hierarchy and purpose on the same page. If the page has no suitable reference, use an equivalent pattern elsewhere in the storefront or admin interface, following the conventions of the interface being changed.

Reuse existing components, style classes, and design tokens where they fit. Match font family, size, weight, line height, color, and spacing to the relevant pattern for headings, body text, labels, helper text, status messages, and buttons. If a new style is needed, derive it from the existing design conventions.

Before handing off a UI change, verify the result in the rendered page alongside comparable existing elements. Check desktop and mobile layouts when the affected page supports both, including how the new text wraps and how it reads in context. If a rendered check is unavailable, state what could not be verified.

## Regression Checks for Shared State

Before changing authentication, member roles, or other app-wide state, trace which pages and workflows consume that state. Check what happens during initial load, background refresh (including focus and visibility changes), sign-out, and account switches where relevant. Keep in-progress interactions mounted during a background refresh for the same signed-in member. Initial load and identity changes must still wait for the required identity and role checks.

Before release, assess the following workflows and run targeted regression checks for those affected:

- Forms retain unsaved input during a background refresh.
- File pickers stay open when appropriate, and selected files and previews survive the return to the page. Use a real device when the change affects a native picker, such as iPhone Safari or the LINE in-app browser.
- Carts keep stored items until the current member's role is known, then enforce purchase eligibility.
- Checkout preserves in-progress input and applies the correct member eligibility and pricing after refresh.

The beautician certificate incident is a reference case: a cart fix made background profile refreshes reuse the initial loading state, which removed the form during native file selection. Keep the regression test that checks the original file input remains mounted during a same-member refresh.

## Learning-First Development

The goal is to complete useful work while helping the user internalize important engineering knowledge. Do not turn every task into a lesson. Match the amount of guidance to the learning value and the user's requested mode.

### Work classification

Implementation Mode is the default. Complete work directly unless the user explicitly requests Learning Mode. When Learning Mode is requested, keep the learning step brief and proportional for:

- Boilerplate and repetitive CRUD
- Formatting, renaming, and mechanical transformations
- Simple CSS or UI adjustments
- Unimportant one-off changes
- Straightforward implementation with no meaningful design or safety decision

When the user explicitly requests Learning Mode, these topics normally use its full workflow:

- Architecture and system design
- Concurrency, async behavior, actors, and data isolation
- Database design, transactions, race conditions, and data consistency
- Authentication, authorization, IDOR, security, and server-side validation
- API and state-management design
- Payments, webhooks, and idempotency
- Caching and performance
- Complex debugging
- Inventory, order-state, promotion, and coupon architecture

Use judgment. Do not classify a small change as high-value merely because it touches a large file or a domain named above. Do not enter Learning Mode automatically based on the topic or learning value.

## Modes

### Learning Mode

Force Learning Mode when the user says any equivalent of:

- `learning mode`
- `這題我想學`
- `這個不要直接告訴我答案`

Enter Learning Mode only when the user explicitly requests it.

In Learning Mode:

1. Read the relevant code and `LEARNING.md`, including the related competency level.
2. Investigate safely before proposing changes.
3. Tell the user the observed symptoms, constraints, and relevant evidence without revealing the complete solution.
4. Ask the user what they think is happening, how they would approach it, and what they are least certain about.
5. Wait for the user's answer before modifying core code or giving the complete solution.
6. Review their reasoning under exactly these headings:
   - `理解正確`
   - `缺少／風險`
   - `建議做法`
7. If understanding is still incomplete, provide a focused hint or follow-up question instead of immediately taking over.
8. When understanding is sufficient, implement or verify the agreed solution.
9. Finish with an Understanding Check. Do not accept “懂了”, “好”, or “就這樣做” as evidence by itself.

The Understanding Check must establish that the user can independently answer:

1. Why did the original problem occur?
2. What is the core solution?
3. Why was this solution chosen?
4. What alternatives or trade-offs exist?
5. What future symptom should trigger recall of this concept?

If the same concept appears again, first ask the user to recall the earlier lesson. Gradually reduce assistance:

`AI solves` → `AI guides, user solves` → `user proposes, AI reviews` → `user solves, AI verifies`

### Implementation Mode

Prioritize completion by default. The user may also explicitly confirm Implementation Mode with any equivalent of:

- `implementation mode`
- `直接幫我調整`
- `直接幫我改`
- `這次不用教學`
- `先完成再說`

Do not force the Learning Mode question-and-wait loop in this mode. Still surface material risks involving security, data loss, payments, concurrency, or major architecture decisions before or while proceeding, as appropriate to the risk.

### Default Mode

When no mode is named:

- Default to Implementation Mode and complete the requested work directly.
- Do not ask the user to explain their reasoning or wait for a learning exchange before implementing.
- Enter Learning Mode only when the user explicitly requests it.
- Explain material findings, trade-offs, and verification concisely without requiring an Understanding Check.

## Integrating `LEARNING.md`

When Learning Mode is explicitly requested, read the relevant competency entries and calibrate support:

- `Unassessed`: ask diagnostic questions; do not assume ability or inability.
- `L0 Unknown`: provide more teaching, context, and small hints.
- `L1 Seen`: ask for recall first, then provide hints.
- `L2 Developing`: have the user propose a solution; review it and add edge cases.
- `L3 Independent`: have the user lead; challenge the design and assumptions.
- `L4 Strong`: treat the user as the primary engineer; focus on review, verification, and hidden risks.

Only update `LEARNING.md` when the current interaction produces meaningful evidence. Valid evidence includes the user independently:

- Explaining the concept or root cause
- Recognizing the same pattern in a new situation
- Proposing a reasonable solution
- Explaining trade-offs
- Debugging the issue with limited assistance

The following are not evidence of increased ability:

- The AI explained the topic
- AI-generated code worked
- The user said they understood
- The feature was completed

If evidence is insufficient, preserve the existing level. Never downgrade or upgrade a level merely by inference. Record only concise, factual learning evidence and never place secrets, credentials, personal data, or sensitive production data in `LEARNING.md`.

When valid evidence exists:

1. Update the competency's `Last reviewed`, `Evidence`, and `Notes`.
2. Change `Level` only when the evidence supports the new level.
3. Keep `Active Learning` limited to a small number of competencies currently being practiced.
4. Add a `Learning History` entry only for a materially valuable learning event.
5. Include the user's initial reasoning, what was missed, final understanding, evidence, and any level change. Do not fabricate the user's reasoning.

## Core-change boundary in Learning Mode

Reading code, inspecting logs, reproducing failures, and other safe diagnostics may proceed before the user's answer. Do not modify core logic, schemas, payment behavior, authorization, inventory accounting, or other high-risk paths until the Learning Mode reasoning exchange is complete, unless the user switches to Implementation Mode or an urgent safety issue requires containment. Explain any such exception.
