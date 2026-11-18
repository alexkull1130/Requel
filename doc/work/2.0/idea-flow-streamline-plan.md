# Streamline the idea flow — implementation plan

Issue: _not filed yet_ (rename this file to `<n>-idea-flow-streamline-plan.md` once it is).

## Summary

An idea has two separate implementations today: an in-project flow that turns an idea into
workflow requirements, and a sidebar "new project from an idea" flow that turns it into goals,
actors, stories, use cases and glossary terms. They have separate pages, endpoints, tables and
review screens, the in-project editor carries buttons whose backend was never built, and neither
flow updates itself while the AI works.

This change leaves **one idea flow**: one form (in a project, or creating the project), one page
that follows the idea from "generating" to review to complete without manual refreshes, one
output (workflow requirements), a project **Ideas** list, and a working **Delete**.

## Locked decisions

Agreed 2026-11-17:

| # | Decision |
|---|----------|
| D1 | An idea produces **workflow requirements only**. The goals/actors/stories/use-cases/glossary accept step is removed. |
| D2 | **One idea form.** Inside a project it submits to that project; from the sidebar it adds a "New project name" field and creates the project first. |
| D3 | **One page that updates itself**: form → "Generating…" (polls) → inline Keep/Reject/Revise review → complete. No "Check for proposals" or "Open review" clicks, no wizard. |
| D4 | Remove the dead UI: Copy, Run Decomposition and Clarifications in the idea editor (their commands/endpoints do not exist). |
| D5 | **Delete works**: an idea can be deleted while all of its requirements are still `DRAFT`; the delete removes those requirements and the idea's AI generation. |
| D6 | Delete the unused `models/idea.ts` and the stray `shared/navigation-menu.ts (additions)`. |
| D7 | Add a project **Ideas** list page and a sidebar entry for it. |

Folded in (small related fixes already made on the working tree this session):

- `idea-input` hang: zoneless change detection never re-rendered the error / button after a
  failed submit. The component is deleted by this plan; the replacement keeps all state in signals.
- New-project ideas never produced requirements: the generation was not linked to the workflow
  idea, so `IdeaGenerationCallback` found nothing. The replacement submits through one service
  that always links in the same transaction (see Contracts).

## Current state (what is being replaced)

| Piece | In-project flow | New-project flow |
|-------|-----------------|------------------|
| Entry | Workspace "Submit idea" → `/projects/:name/ideas/new` | Sidebar "Submit idea" → `/ideas/new` |
| UI | `idea-editor.ts` (2-step wizard, 665 lines) | `idea-input/` + `idea-review/` + `idea.service.ts` + `models/idea-view.ts` |
| Write API | `POST /api/requirements/ideas` (`RequirementController`) | `POST /api/ideas/new-project`, `POST /api/projects/{n}/ideas/{id}/accept` (`IdeaProjectController`) |
| Read API | `GET /api/requirements/ideas[/{id}]` | `GET /api/projects/{n}/ideas[/{id}]`, `POST …/retry` (`IdeaController`) |
| Output | `workflow_requirements` via `IdeaGenerationCallback` | goals/actors/stories/… via `IdeaProjectService.accept` |
| Dead | Copy (`CopyIdea`), Delete (`DeleteIdea`), Run Decomposition (`DecomposeIdea`) — none registered; Clarifications → endpoint always 503; Save on an existing idea re-submits it as a **new** idea | — |

## Contracts

### Backend — all under `RequirementController` (`/api/requirements`)

A new `WorkflowIdeaService` (requel-app, `requirements` package) owns submit/retry/delete so
both submit endpoints share one code path. `RequirementController` stays the only HTTP surface.

| Method & path | Change | Request | Response / errors |
|---|---|---|---|
| `POST /ideas?projectName=` (json + multipart) | delegates to `WorkflowIdeaService.submit` | unchanged | unchanged `IdeaView` |
| `POST /ideas/new-project` (json + multipart) | **new**; replaces `/api/ideas/new-project` | `projectName`, `sourceText`, `file?` | `201 IdeaView`; `409` name taken (from `EditProject`); `403` may not create projects; `400` text < 10 chars |
| `GET /ideas/{id}?projectName=` | `IdeaView` gains `generation` and `canDelete` | — | see below |
| `POST /ideas/{id}/retry-generation?projectName=` | **new** | — | `IdeaView`; `409` unless the generation is `FAILED`/`SKIPPED`/stale; `403` without project Edit |
| `DELETE /ideas/{id}?projectName=&version=` | **new** | — | `204`; `409` version mismatch or any requirement not `DRAFT`; `403` without project Delete |
| `POST /ideas/clarifications/{id}/answer` | **removed** from the 503 stub | | |

`IdeaView` additions:

```jsonc
"generation": {              // null when AI is off or the idea predates the link
  "status": "PENDING|GENERATING|DRAFTED|FAILED|SKIPPED",
  "error": "string|null",    // IdeaGenerationService errorSummary
  "retryable": true
},
"canDelete": true            // Delete permission && every derived requirement is DRAFT
```

`WorkflowIdeaService.submit(caller, text, fileName)`: persist `IdeaImpl`, then (when AI is on)
`IdeaGenerationService.submit(...)` and `setGenerationId` **in the same transaction**; the
generation service defers the run to `afterCommit`, so the link always exists before the callback
looks it up. New-project = gateway `EditProject`, then `submit` for that project.

`IdeaGenerationService.delete(String ideaId)` (assistant-ai): **new**; deletes the drafts and the
generation row. A run still in flight discards its result (`ownsAttempt` already returns false
for a missing idea) and `IdeaGenerationCallback` already ignores an unknown generation id.

**Removed:** `IdeaProjectController`, `IdeaProjectService`, `IdeaController` (their only client is
the Angular code removed below). The `SubmitIdea` gateway command stays — it is in the gateway
policy list for external clients — see Out of scope.

No schema change, so no Flyway migration.

### Frontend

| Route | Component | Notes |
|---|---|---|
| `/projects/:name/ideas` | `IdeaListComponent` (**new**) | id, text excerpt, status tag, requirement count, created by/at; "New idea" button; row → idea |
| `/projects/:name/ideas/new` | `IdeaEditorComponent` | form mode |
| `/projects/:name/ideas/:ideaId` | `IdeaEditorComponent` | view mode |
| `/ideas/new` | `IdeaEditorComponent`, `data: { newProject: true }` | form mode + "New project name" field |
| `/projects/:name/ideas/:ideaId/edit`, `/ideas/:project/:id` | **removed** | |

`IdeaEditorComponent` is rewritten as one page, all state in signals (the app is zoneless). In
view mode the state comes from `idea.status` + `idea.generation`:

| State | Shown |
|---|---|
| generating (`SUBMITTED`, generation `PENDING`/`GENERATING`) | spinner + "Generating requirements…"; polls `getIdea` every 3 s, stops on any other state, on destroy, or after 10 min (matches `STALE_AFTER`) with a "still working — refresh" note |
| failed / skipped | the generation's error + **Retry** (`retry-generation`) |
| AI off / unlinked (`SUBMITTED`, `generation` null) | "AI generation is not available for this idea." |
| `BREAKDOWN_REVIEW`, PM | the existing inline Keep/Reject/Revise review (kept as is, incl. its confirm dialog) |
| `BREAKDOWN_REVIEW`, not PM | "Waiting for a product manager to review." + the requirements table |
| `COMPLETE` | the requirements table with each requirement's status |

Idea text is read-only after submit (the generation ran on it), which removes the "Save creates a
duplicate idea" bug. Annotations and sources sections stay. Delete shows when `canDelete`.

Sidebar: "Submit idea" → **"New project from idea"**; project tree gains **Ideas** under
"Requirements & reviews". `RequirementService` gains `submitIdeaNewProject`, `retryGeneration`,
`deleteIdea`; loses `answerClarification`. `IdeaDto` gains `generation`, `canDelete`;
`ClarificationDto` goes.

**Deleted files:** `features/ideas/idea-input/*`, `features/ideas/idea-review/*`,
`features/ideas/idea.service.ts`, `models/idea-view.ts`, `models/idea.ts`,
`shared/navigation-menu.ts (additions)`; `features/ideas/ideas.routes.ts` folds into the
requirements routes.

## Steps

1. Backend service: `WorkflowIdeaService` (submit / submitNewProject / retry / delete) +
   `IdeaGenerationService.delete`; move `RequirementController.submit` onto it; add the three
   endpoints and the `IdeaView` fields; drop the clarifications stub mapping.
2. Remove `IdeaProjectController`, `IdeaProjectService`, `IdeaController`; rewrite
   `NewProjectFromIdeaIT` against the new endpoint.
3. Frontend service/model changes (`requirement.service.ts`, `models/requirement.ts`).
4. Rewrite `idea-editor.ts` (single page, polling, states above); add `idea-list.ts`.
5. Routes + sidebar (rename, Ideas entry); delete the replaced files.
6. Specs (below), then the full gate.

## Test plan

Backend (`mvn clean verify`):

- `RequirementControllerTest`: delete — drafts only (requirements and generation gone), non-draft
  → 409, stale version → 409, no Delete permission → 403; retry — 409 unless failed/skipped;
  `IdeaView.generation` / `canDelete` values.
- `NewProjectFromIdeaIT` (rewritten): new project → idea linked → run generation → one `DRAFT`
  requirement per draft, idea `BREAKDOWN_REVIEW`; name taken → 409 and no idea row.
- `IdeaGenerationServiceTest`: `delete` removes drafts + row; a run finishing after delete
  stores nothing.

Frontend (`CI=1 npm test -- --watch=false`, both `tsc` configs, dev build):

- `idea-editor.spec.ts` (rewritten): submit in a project and as a new project; polling stops on
  `BREAKDOWN_REVIEW`, on destroy, and at the 10-min cap (fake timers); failed → Retry; the three
  existing review tests carried over; Delete confirm → navigates to the list; **DOM assertions**
  after async work, not just component fields (that gap hid the `idea-input` hang).
- `idea-list.spec.ts`: renders rows, empty state, row click.
- `app.routes.spec.ts`: route list updated.

e2e: no Playwright spec covers ideas today and the flow needs a live AI provider; routes and
sidebar changed, so CI's e2e run is still required to catch a broken route.

## Out of scope

- The `SubmitIdea` gateway command (external/MCP clients) still records an idea **without**
  queuing generation. Routing it through `WorkflowIdeaService` is a separate change.
- The `assistant_usages` → `assistant_runs` foreign-key failure logged on every idea generation
  (usage is not recorded; generation itself succeeds).
- Server push (SSE) for generation completion instead of polling.
- Copy idea, clarifications, AI decomposition (removed, not rebuilt).

## Risks

- **Project created, idea fails** (new-project path): `EditProject` commits before the idea; a
  failed idea submit leaves an empty project. Same as today; the error says so and the user can
  submit an idea into it from the project page.
- **Existing data**: ideas made by the old new-project flow have model items, not requirements,
  and generation rows with no workflow idea — they no longer have a UI. Their goals/stories stay
  in their projects. Old unlinked workflow ideas show "AI generation is not available".
- **Removing endpoints** (`/api/ideas/new-project`, `/api/projects/{n}/ideas…`): only the deleted
  Angular code calls them (checked with grep across `modules/` and `requel-angular/`).
- **Polling load**: one GET per open idea page every 3 s, capped at 10 min.

## AC mapping

| Decision | Covered by |
|---|---|
| D1 | step 2 removals; `NewProjectFromIdeaIT` asserts requirements, no model items |
| D2 | `/ideas/new` route data; editor spec "submit as new project" |
| D3 | editor states table; polling specs |
| D4 | editor rewrite; removed stub mapping; `answerClarification` removed |
| D5 | `DELETE /ideas/{id}`; `IdeaGenerationService.delete`; controller + service tests |
| D6 | deleted files list |
| D7 | `IdeaListComponent` + sidebar entry; list spec |

Estimate: 5 points (about a week, front and back end).
