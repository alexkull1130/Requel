/*
 * This file is part of Requel - the Collaborative Requirements
 * Elicitation System.
 *
 * Copyright 2026 Ron Regan Jr. All Rights Reserved.
 *
 * Requel is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * Requel is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with Requel. If not, see <http://www.gnu.org/licenses/>.
 *
 */
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { TextareaModule } from 'primeng/textarea';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService, MessageService } from 'primeng/api';
import { PageHeaderComponent } from '../../shared/page-header';
import { AppCardComponent } from '../../shared/app-card';
import { SubmitErrorComponent } from '../../shared/app-submit-error';
import { AppFieldComponent, AppFieldControlDirective } from '../../shared/app-field';
import { LoadingStateComponent } from '../../shared/loading-state';
import { ErrorStateComponent } from '../../shared/error-state';
import { SourcesSectionComponent } from '../../shared/sources-section';
import { DirtyCheckable } from '../../core/dirty-check.guard';
import { AnnouncerService } from '../../core/announcer.service';
import { ProjectService } from '../../core/project.service';
import { RequirementService } from '../../core/requirement.service';
import { BreakdownAction, BreakdownProposal, IdeaDto, IdeaStatus, getStatusLabel, getStatusSeverity } from '../../models/requirement';

/** One proposal's AI revision request, tied to the inputs and versions it was asked for. */
type AiPreviewRowState = {
  pending: boolean; error: string | null; suggestion: string | null; projectName: string; requestId: number;
  ideaId: number; ideaVersion: number; requirementId: number; requirementVersion: number; feedback: string;
  action: BreakdownAction | undefined; manualText: string;
};

/** How often a generating idea is re-read, and for how long before the page stops asking. */
export const POLL_INTERVAL_MS = 3000;
export const POLL_LIMIT_MS = 10 * 60 * 1000;

/** Where an idea is in its life, as this page shows it. */
export type IdeaPhase = 'generating' | 'failed' | 'unavailable' | 'review' | 'awaiting' | 'complete';

const IDEA_STATUS_LABELS: Record<IdeaStatus, string> = {
  SUBMITTED: 'Submitted', CLARIFYING: 'Submitted', BREAKDOWN_REVIEW: 'In review', COMPLETE: 'Complete',
};

/**
 * One page for an idea: the form that submits it (to a project, or creating the project), then
 * the idea itself, which follows its AI generation without a refresh and, once the requirements
 * are drafted, is where a product manager keeps, rejects or revises them.
 *
 * All state is in signals: the app is zoneless, so a plain field set after an await would not
 * re-render.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-idea-editor',
  standalone: true,
  imports: [DatePipe, RouterLink, ReactiveFormsModule, FormsModule, ButtonModule, TextareaModule, InputTextModule,
            SelectModule, TagModule, ConfirmDialogModule, PageHeaderComponent, AppCardComponent,
            SubmitErrorComponent, AppFieldComponent, AppFieldControlDirective, LoadingStateComponent,
            ErrorStateComponent, SourcesSectionComponent],
  providers: [ConfirmationService],
  template: `
    <div class="idea-page" data-testid="idea-editor">
      <div class="page-header">
        <app-page-header [title]="title()" [eyebrow]="newProject() ? '' : projectName" />
        <div class="page-actions">
          <p-button label="Back" icon="pi pi-arrow-left" severity="secondary" [outlined]="true"
                    data-testid="idea-back" (onClick)="onBack()" />
          @if (idea()?.canDelete) {
            <p-button label="Delete" icon="pi pi-trash" severity="danger" [outlined]="true"
                      data-testid="idea-delete" [loading]="deleting()" (onClick)="onDelete()" />
          }
        </div>
      </div>

      <app-submit-error [message]="takenName() ? null : errorMessage()" testid="idea-error" />

      @if (isNew()) {
        <app-card>
          <form [formGroup]="form" (ngSubmit)="onSubmit()" class="idea-form" data-testid="idea-form">
            @if (newProject()) {
              <app-field label="New project name" [control]="form.controls.projectName" [divider]="false"
                         [errorMessages]="{ required: 'A project name is required.' }" [submitted]="submitted()">
                <input appFieldControl pInputText [formControl]="form.controls.projectName"
                       placeholder="Name for the new project" data-testid="idea-project-name" />
              </app-field>
              @if (takenName(); as taken) {
                <p class="name-taken" role="alert" data-testid="idea-name-taken">
                  A project named “{{ taken }}” already exists.
                  <a [routerLink]="['/projects', taken]">Open it</a> or choose another name.
                </p>
              }
            }
            <app-field label="Idea" [control]="form.controls.sourceText" [divider]="false"
                       helper="Describe what you want built. Requel's AI drafts requirements from it for you to review."
                       [errorMessages]="sourceTextErrors" [submitted]="submitted()">
              <textarea appFieldControl pTextarea [formControl]="form.controls.sourceText" rows="8"
                        [autoResize]="true" placeholder="Describe the idea…" data-testid="idea-source-text"></textarea>
            </app-field>
            <app-field label="Attach a file (optional)" helper=".txt or .md, up to 10 MB; its text is added to the idea."
                       [divider]="false">
              <input type="file" accept=".txt,.md" data-testid="idea-file" (change)="onFileSelected($event)" />
            </app-field>
            <div class="form-actions">
              <p-button type="button" label="Cancel" severity="secondary" [outlined]="true"
                        [disabled]="submitting()" (onClick)="onBack()" />
              <p-button type="submit" [label]="newProject() ? 'Create project' : 'Submit idea'"
                        icon="pi pi-send" [loading]="submitting()" data-testid="idea-submit" />
            </div>
          </form>
        </app-card>
      } @else if (loading()) {
        <app-card><app-loading-state label="Loading idea…" [lines]="4" testid="idea-loading" /></app-card>
      } @else if (loadError()) {
        <app-error-state [message]="loadError()!" testid="idea-load-error" (retry)="load()" />
      } @else if (idea(); as i) {
        <app-card>
          <div class="idea-meta">
            <p-tag [value]="statusLabel(i.status)" [severity]="i.status === 'COMPLETE' ? 'success' : 'info'" />
            <span>{{ i.createdBy ?? 'Unknown' }} · {{ i.createdAt | date:'medium' }}</span>
          </div>
          <p class="idea-text" data-testid="idea-text">{{ i.sourceText }}</p>
        </app-card>

        <app-card data-testid="idea-phase" [attr.data-phase]="phase()">
          @switch (phase()) {
            @case ('generating') {
              <div class="phase-row">
                @if (!pollTimedOut()) {
                  <i class="pi pi-spin pi-spinner phase-spinner" aria-hidden="true"></i>
                  <p>Generating requirements from this idea. This page updates when they are ready.</p>
                } @else {
                  <p>Still generating. Check back in a moment.</p>
                  <p-button label="Refresh" icon="pi pi-refresh" [outlined]="true" (onClick)="load()" />
                }
              </div>
            }
            @case ('failed') {
              <p class="phase-error" data-testid="idea-generation-error">
                Requirements could not be generated: {{ i.generation?.error || 'unknown error' }}
              </p>
              @if (i.generation?.retryable) {
                <p-button label="Try again" icon="pi pi-refresh" data-testid="idea-retry"
                          [loading]="retrying()" (onClick)="onRetry()" />
              }
            }
            @case ('unavailable') {
              <p>AI generation is not available for this idea, so no requirements were drafted.</p>
            }
            @case ('awaiting') {
              <p>{{ requirementCount() }} draft requirements are waiting for a product manager's review.</p>
            }
            @case ('complete') {
              <p>Review complete.</p>
            }
            @case ('review') {
              <h2 class="rq-section-title">Review the drafted requirements</h2>
              <p class="text-muted">Keep, reject or revise each one. Feedback is optional.</p>
              <p-button label="Reject all" severity="secondary" [outlined]="true" size="small"
                        [disabled]="submittingBreakdown()" (onClick)="rejectAll()" />
              @for (req of derivedRequirements(); track req.id) {
                <div class="breakdown-item" data-testid="idea-breakdown-item">
                  <div class="breakdown-header">
                    <span class="req-id">{{ req.requirementId }}</span>
                    <p-select [(ngModel)]="breakdownDecisions[req.id]" [options]="breakdownActions" optionValue="value"
                              [ariaLabel]="'Decision for ' + req.requirementId" placeholder="Choose"
                              [disabled]="submittingBreakdown()" (ngModelChange)="onBreakdownActionChange(req, $event)"
                              [style]="{ width: '9rem' }" />
                  </div>
                  <div class="breakdown-text">{{ req.shallText }}</div>
                  @if (breakdownDecisions[req.id] === 'REVISE') {
                    <textarea pTextarea [(ngModel)]="revisedTexts[req.id]" [disabled]="submittingBreakdown()"
                              (ngModelChange)="onManualTextChange(req, $event)"
                              [attr.aria-label]="'Revised statement for ' + req.requirementId" rows="2"
                              placeholder="Revised shall statement…"></textarea>
                  }
                  <label [for]="'feedback-' + req.id">Feedback (optional)</label>
                  <textarea pTextarea [id]="'feedback-' + req.id" [(ngModel)]="feedback[req.id]"
                            (ngModelChange)="onFeedbackChange(req, $event)"
                            [disabled]="submittingBreakdown()" rows="2"></textarea>
                  @if (breakdownDecisions[req.id] === 'REVISE') {
                    <p class="text-muted">To ask AI for a revision, enter feedback above. Nothing is saved until you submit the review.</p>
                    <p-button label="Request AI revision" icon="pi pi-refresh" size="small"
                              [attr.data-testid]="'ai-revision-request-' + req.id"
                              [disabled]="!canRequestAiRevision(req)" [loading]="isAiPreviewPending(req)"
                              (onClick)="requestAiRevision(req)" />
                    @if (isAiPreviewPending(req)) {
                      <p role="status" aria-live="polite">Generating a suggestion. Your edits are preserved.</p>
                    }
                    @if (aiPreviewState(req); as preview) {
                      @if (preview.error) {
                        <p class="ai-preview-error" role="alert">{{ preview.error }}</p>
                      }
                      @if (preview.suggestion) {
                        <section class="ai-preview-suggestion" [attr.aria-label]="'AI suggestion for ' + req.requirementId"
                                 [attr.data-testid]="'ai-revision-suggestion-' + req.id" aria-live="polite">
                          <strong>AI suggestion (not saved)</strong>
                          <p>{{ preview.suggestion }}</p>
                          <p-button label="Accept wording" size="small" [disabled]="submittingBreakdown()"
                                    (onClick)="acceptAiSuggestion(req)" />
                          <p-button label="Discard suggestion" size="small" severity="secondary" [outlined]="true"
                                    [disabled]="submittingBreakdown()" (onClick)="discardAiSuggestion(req)" />
                        </section>
                      }
                    }
                  }
                </div>
              }
              <div class="form-actions">
                <p-button label="Submit review" icon="pi pi-check" severity="success" data-testid="idea-submit-review"
                          [disabled]="!canSubmitBreakdown()" [loading]="submittingBreakdown()"
                          (onClick)="confirmBreakdownReview()" />
              </div>
            }
          }
        </app-card>

        @if (phase() !== 'review' && derivedRequirements().length) {
          <app-card>
            <div class="requirements-header">
              <h2 class="rq-section-title">Requirements from this idea</h2>
              <a [routerLink]="['/projects', projectName, 'requirements']">All project requirements</a>
            </div>
            <ul class="requirement-rows" data-testid="idea-requirements">
              @for (req of derivedRequirements(); track req.id) {
                <li>
                  <a class="req-id" [routerLink]="['/projects', projectName, 'requirements', req.id]">{{ req.requirementId }}</a>
                  <span class="req-text">{{ req.shallText }}</span>
                  <p-tag [value]="requirementStatusLabel(req.status)" [severity]="requirementStatusSeverity(req.status)" />
                </li>
              }
            </ul>
          </app-card>
        }

        <!-- Notes/issues are not shown: Idea and Requirement are not registered annotatable types
             (ProjectAnnotatableRegistryConfiguration), so the API refuses them. -->
        <app-sources-section [projectName]="projectName" entityType="Idea" [entityId]="i.id" />
      }

      <p-confirmDialog />
    </div>
  `,
  styles: [`
    .page-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; }
    .page-actions { display: flex; gap: 0.5rem; }
    .idea-form { display: flex; flex-direction: column; gap: 1rem; }
    .form-actions { display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 1rem; }
    app-card + app-card { display: block; margin-top: 1rem; }
    .idea-meta { display: flex; gap: 0.75rem; align-items: center; color: var(--p-text-muted-color); font-size: 0.875rem; }
    .idea-text { white-space: pre-wrap; margin: 0.75rem 0 0; }
    .phase-row { display: flex; gap: 1rem; align-items: center; }
    .phase-spinner { font-size: 1.5rem; color: var(--p-primary-color); }
    .phase-error, .name-taken { color: var(--p-red-600); }
    .name-taken { margin: -0.5rem 0 0; font-size: 0.875rem; }
    .text-muted { color: var(--p-text-muted-color); }
    .breakdown-item { border: 1px solid var(--p-content-border-color); border-radius: var(--rq-radius-md); padding: 1rem; margin-top: 0.75rem; }
    .breakdown-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem; }
    .breakdown-text { font-style: italic; color: var(--p-text-secondary-color); }
    .breakdown-item label { display: block; margin-top: 0.75rem; }
    .breakdown-item textarea { width: 100%; margin-top: 0.5rem; }
    .ai-preview-suggestion { margin-top: 0.75rem; padding: 0.75rem; border-left: 3px solid var(--p-primary-color); background: var(--p-content-hover-background); }
    .ai-preview-suggestion p { white-space: pre-wrap; }
    .ai-preview-error { color: var(--p-red-500); margin: 0.5rem 0; }
    .req-id { font-family: monospace; font-weight: 600; color: var(--p-primary-color); }
    .requirements-header { display: flex; justify-content: space-between; align-items: baseline; }
    .requirement-rows { list-style: none; padding: 0; margin: 0.5rem 0 0; }
    .requirement-rows li { display: flex; gap: 0.75rem; align-items: center; padding: 0.5rem 0;
      border-top: 1px solid var(--p-content-border-color); }
    .req-text { flex: 1; font-size: 0.875rem; }
  `]
})
export class IdeaEditorComponent implements OnInit, DirtyCheckable {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly requirementService = inject(RequirementService);
  private readonly projectService = inject(ProjectService);
  private readonly announcer = inject(AnnouncerService);
  private readonly messageService = inject(MessageService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isNew = signal(true);
  readonly newProject = signal(false);
  readonly idea = signal<IdeaDto | null>(null);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly submitted = signal(false);
  readonly submitting = signal(false);
  readonly selectedFile = signal<File | null>(null);
  readonly pollTimedOut = signal(false);
  readonly retrying = signal(false);
  readonly deleting = signal(false);
  readonly submittingBreakdown = signal(false);
  /** The project name the server said is taken; cleared as soon as the name is edited. */
  readonly takenName = signal<string | null>(null);

  readonly derivedRequirements = computed(() => this.idea()?.derivedRequirements ?? []);
  readonly requirementCount = computed(() => this.derivedRequirements().length);
  readonly title = computed(() => {
    if (this.isNew()) return this.newProject() ? 'New project from an idea' : 'New idea';
    const idea = this.idea();
    return idea ? idea.externalId ?? 'Idea #' + idea.id : 'Idea';
  });
  readonly phase = computed<IdeaPhase | null>(() => {
    const idea = this.idea();
    if (!idea) return null;
    if (idea.status === 'BREAKDOWN_REVIEW') return idea.canReviewBreakdown ? 'review' : 'awaiting';
    if (idea.status === 'COMPLETE') return 'complete';
    const generation = idea.generation;
    if (idea.status !== 'SUBMITTED' || !generation) return 'unavailable';
    if (generation.status === 'FAILED' || generation.status === 'SKIPPED') return 'failed';
    return 'generating';
  });

  // Review inputs, bound with ngModel; DOM events re-render them.
  breakdownDecisions: Record<number, BreakdownAction> = {};
  feedback: Record<number, string> = {};
  revisedTexts: Record<number, string> = {};
  private readonly aiPreviewRows = signal<Record<number, AiPreviewRowState>>({});
  private aiPreviewRequestId = 0;
  private readonly aiPreviewRequests = signal<Record<number, number>>({});
  readonly hasPendingAiPreview = computed(() => Object.keys(this.aiPreviewRequests()).length > 0);
  readonly breakdownActions = [
    { label: 'Keep', value: 'KEEP' },
    { label: 'Reject', value: 'REJECT' },
    { label: 'Revise', value: 'REVISE' },
  ];

  readonly form = new FormGroup({
    projectName: new FormControl('', { nonNullable: true }),
    sourceText: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.minLength(10)] }),
  });
  readonly sourceTextErrors = {
    required: 'Describe the idea.',
    minlength: 'The idea needs at least 10 characters.',
  };

  projectName = '';
  ideaId: number | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollStartedAt = 0;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.stopPolling();
      this.aiPreviewRows.set({});
      this.aiPreviewRequests.set({});
    });
    this.form.controls.projectName.valueChanges.pipe(takeUntilDestroyed())
      .subscribe(() => this.takenName.set(null));
  }

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      this.stopPolling();
      this.clearReviewInputs();
      this.errorMessage.set(null);
      this.projectName = params.get('name') ?? '';
      const idParam = params.get('ideaId');
      this.newProject.set(this.route.snapshot.data?.['newProject'] === true);
      this.form.controls.projectName.setValidators(this.newProject() ? [Validators.required] : []);
      this.form.controls.projectName.updateValueAndValidity();
      if (idParam == null || idParam === 'new') {
        this.isNew.set(true);
        this.idea.set(null);
        this.ideaId = null;
        this.submitted.set(false);
        this.form.reset();
        return;
      }
      this.isNew.set(false);
      this.ideaId = +idParam;
      void this.load();
    });
  }

  hasUnsavedChanges(): boolean {
    return (this.isNew() && this.form.dirty && !this.submitting())
      || Object.keys(this.breakdownDecisions).length > 0
      || Object.values(this.feedback).some(text => !!text);
  }

  // ---- loading and polling ----------------------------------------------

  /** Read the idea; while it is generating, read it again every few seconds. */
  async load(showSkeleton = true): Promise<void> {
    if (this.ideaId == null) return;
    this.stopPolling();
    if (showSkeleton) {
      this.loading.set(true);
      this.loadError.set(null);
      this.pollTimedOut.set(false);
      this.pollStartedAt = Date.now();
    }
    try {
      this.applyIdea(await this.requirementService.getIdea(this.projectName, this.ideaId));
    } catch {
      if (showSkeleton) this.loadError.set('Failed to load the idea.');
      else this.schedulePoll(); // a missed poll is retried, not shown
    } finally {
      this.loading.set(false);
    }
  }

  private applyIdea(idea: IdeaDto): void {
    const wasGenerating = this.phase() === 'generating';
    this.idea.set(idea);
    if (this.phase() === 'generating') {
      this.schedulePoll();
    } else if (wasGenerating) {
      this.announcer.announce(this.phase() === 'failed'
        ? 'Requirement generation failed.' : 'The requirements are ready.');
    }
  }

  private schedulePoll(): void {
    if (Date.now() - this.pollStartedAt >= POLL_LIMIT_MS) {
      this.pollTimedOut.set(true);
      return;
    }
    this.pollTimer = setTimeout(() => void this.load(false), POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer != null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  // ---- submitting ---------------------------------------------------------

  onFileSelected(event: Event): void {
    this.selectedFile.set((event.target as HTMLInputElement).files?.[0] ?? null);
  }

  async onSubmit(): Promise<void> {
    this.submitted.set(true);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (this.submitting()) return;
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const { projectName, sourceText } = this.form.getRawValue();
      const file = this.selectedFile();
      let project = this.projectName;
      let idea: IdeaDto;
      if (this.newProject()) {
        project = projectName.trim();
        idea = await this.requirementService.submitIdeaNewProject(project, sourceText, file);
      } else {
        idea = await this.requirementService.submitIdea(project, sourceText, file);
      }
      this.projectService.notifyTreeChanged();
      this.form.markAsPristine();
      await this.router.navigate(['/projects', project, 'ideas', idea.id]);
    } catch (e) {
      if (this.newProject() && e instanceof HttpErrorResponse && e.status === 409) {
        this.takenName.set(this.form.controls.projectName.value.trim());
      }
      this.errorMessage.set(messageFor(e, 'The idea could not be submitted.'));
    } finally {
      this.submitting.set(false);
    }
  }

  // ---- retry and delete ---------------------------------------------------

  async onRetry(): Promise<void> {
    if (this.ideaId == null) return;
    this.retrying.set(true);
    this.errorMessage.set(null);
    try {
      const idea = await this.requirementService.retryIdeaGeneration(this.projectName, this.ideaId);
      this.pollTimedOut.set(false);
      this.pollStartedAt = Date.now();
      this.applyIdea(idea);
    } catch (e) {
      this.errorMessage.set(messageFor(e, 'The generation could not be restarted.'));
    } finally {
      this.retrying.set(false);
    }
  }

  onDelete(): void {
    const idea = this.idea();
    if (!idea) return;
    const count = this.requirementCount();
    this.confirmationService.confirm({
      header: 'Delete idea?',
      message: count
        ? `This also deletes its ${count} draft requirement${count === 1 ? '' : 's'}.`
        : 'This idea will be deleted.',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      accept: () => void this.deleteIdea(idea),
    });
  }

  private async deleteIdea(idea: IdeaDto): Promise<void> {
    this.deleting.set(true);
    this.errorMessage.set(null);
    try {
      await this.requirementService.deleteIdea(this.projectName, idea.id, idea.version);
      this.stopPolling();
      this.clearReviewInputs();
      this.projectService.notifyTreeChanged();
      this.messageService.add({ severity: 'success', summary: 'Idea deleted' });
      await this.router.navigate(['/projects', this.projectName, 'ideas']);
    } catch (e) {
      this.errorMessage.set(messageFor(e, 'The idea could not be deleted.'));
    } finally {
      this.deleting.set(false);
    }
  }

  // ---- breakdown review ---------------------------------------------------

  private clearReviewInputs(): void {
    this.breakdownDecisions = {};
    this.revisedTexts = {};
    this.feedback = {};
    this.aiPreviewRows.set({});
    this.aiPreviewRequests.set({});
  }

  // ---- AI revision previews (nothing is saved until the review is submitted) ----

  /** A preview only applies while the idea, the proposal and the inputs it was asked for are unchanged. */
  private isCurrentAiPreviewRow(row: AiPreviewRowState): boolean {
    const currentIdea = this.idea();
    const proposal = currentIdea?.derivedRequirements?.find(req => req.id === row.requirementId);
    return !!currentIdea && this.projectName === row.projectName && !!currentIdea.canReviewBreakdown
      && currentIdea.id === row.ideaId && currentIdea.version === row.ideaVersion
      && proposal?.version === row.requirementVersion
      && this.breakdownDecisions[row.requirementId] === row.action
      && (this.feedback[row.requirementId] ?? '').trim() === row.feedback
      && (this.revisedTexts[row.requirementId] ?? '') === row.manualText;
  }

  aiPreviewState(req: BreakdownProposal): AiPreviewRowState | null {
    const row = this.aiPreviewRows()[req.id];
    return row && this.isCurrentAiPreviewRow(row) ? row : null;
  }

  private isActiveAiPreviewRequest(row: AiPreviewRowState): boolean {
    return this.aiPreviewRows()[row.requirementId] === row
      && this.aiPreviewRequests()[row.requirementId] === row.requestId && this.isCurrentAiPreviewRow(row);
  }

  isAiPreviewPending(req: BreakdownProposal): boolean { return this.aiPreviewRequests()[req.id] != null; }

  private invalidateAiPreview(requirementId: number): void {
    const rows = this.aiPreviewRows();
    if (!(requirementId in rows)) return;
    const { [requirementId]: _discarded, ...remaining } = rows;
    this.aiPreviewRows.set(remaining);
  }

  onBreakdownActionChange(req: BreakdownProposal, action: BreakdownAction): void {
    this.breakdownDecisions[req.id] = action;
    this.invalidateAiPreview(req.id);
  }
  onFeedbackChange(req: BreakdownProposal, value: string): void {
    this.feedback[req.id] = value;
    this.invalidateAiPreview(req.id);
  }
  onManualTextChange(req: BreakdownProposal, value: string): void {
    this.revisedTexts[req.id] = value;
    this.invalidateAiPreview(req.id);
  }

  canRequestAiRevision(req: BreakdownProposal): boolean {
    return !!this.idea()?.canReviewBreakdown && this.breakdownDecisions[req.id] === 'REVISE'
      && !!this.feedback[req.id]?.trim() && !this.submittingBreakdown() && !this.isAiPreviewPending(req);
  }

  async requestAiRevision(req: BreakdownProposal): Promise<void> {
    if (!this.canRequestAiRevision(req)) return;
    const currentIdea = this.idea();
    if (!currentIdea) return;
    const row: AiPreviewRowState = {
      pending: true, error: null, suggestion: null, projectName: this.projectName,
      requestId: ++this.aiPreviewRequestId, ideaId: currentIdea.id, ideaVersion: currentIdea.version,
      requirementId: req.id, requirementVersion: req.version, feedback: this.feedback[req.id].trim(),
      action: this.breakdownDecisions[req.id], manualText: this.revisedTexts[req.id] ?? '',
    };
    this.aiPreviewRequests.update(requests => ({ ...requests, [req.id]: row.requestId }));
    this.aiPreviewRows.update(rows => ({ ...rows, [req.id]: row }));
    try {
      const preview = await this.requirementService.previewBreakdownRevision(this.projectName, row.ideaId,
        row.requirementId, row.feedback, row.ideaVersion, row.requirementVersion);
      if (!this.isActiveAiPreviewRequest(row)) return;
      if (preview.ideaVersion !== row.ideaVersion || preview.requirementVersion !== row.requirementVersion) {
        this.invalidateAiPreview(req.id);
        return;
      }
      this.aiPreviewRows.update(rows => ({ ...rows, [req.id]: { ...row, pending: false, suggestion: preview.revisedShall } }));
    } catch (e) {
      if (!this.isActiveAiPreviewRequest(row)) return;
      this.aiPreviewRows.update(rows => ({ ...rows, [req.id]: {
        ...row, pending: false, error: 'AI revision could not be generated: ' + messageFor(e, 'Please try again.'),
      } }));
    } finally {
      if (this.aiPreviewRequests()[req.id] === row.requestId) {
        const { [req.id]: _finished, ...remaining } = this.aiPreviewRequests();
        this.aiPreviewRequests.set(remaining);
      }
    }
  }

  acceptAiSuggestion(req: BreakdownProposal): void {
    const row = this.aiPreviewState(req);
    if (!row?.suggestion || row.pending || !this.idea()?.canReviewBreakdown || this.submittingBreakdown()) return;
    this.revisedTexts[req.id] = row.suggestion;
    this.invalidateAiPreview(req.id);
  }

  discardAiSuggestion(req: BreakdownProposal): void { this.invalidateAiPreview(req.id); }

  rejectAll(): void {
    for (const draft of this.derivedRequirements()) this.breakdownDecisions[draft.id] = 'REJECT';
    this.aiPreviewRows.set({});
  }

  canSubmitBreakdown(): boolean {
    const drafts = this.derivedRequirements();
    return !!this.idea()?.canReviewBreakdown && !this.submittingBreakdown() && !this.hasPendingAiPreview() && drafts.length > 0
      && drafts.every(({ id }) => this.breakdownDecisions[id]
        && (this.breakdownDecisions[id] !== 'REVISE' || !!this.revisedTexts[id]?.trim()));
  }

  confirmBreakdownReview(): void {
    if (!this.canSubmitBreakdown()) return;
    const counts: Record<BreakdownAction, number> = { KEEP: 0, REJECT: 0, REVISE: 0 };
    for (const { id } of this.derivedRequirements()) counts[this.breakdownDecisions[id]]++;
    this.confirmationService.confirm({
      header: 'Submit review?',
      message: `Keep ${counts.KEEP}, reject ${counts.REJECT}, revise ${counts.REVISE}. Submitting completes the idea.`,
      acceptLabel: 'Submit review',
      rejectLabel: 'Back to review',
      accept: () => void this.submitBreakdownReview()
    });
  }

  private async submitBreakdownReview(): Promise<void> {
    if (!this.ideaId || !this.canSubmitBreakdown()) return;
    this.submittingBreakdown.set(true);
    try {
      this.errorMessage.set(null);
      const decisions = this.derivedRequirements().map(({ id, version }) => ({
        requirementId: id, version,
        action: this.breakdownDecisions[id],
        feedback: this.feedback[id]?.trim() || undefined,
        revisedText: this.breakdownDecisions[id] === 'REVISE' ? this.revisedTexts[id].trim() : undefined
      }));
      const result = await this.requirementService.reviewBreakdown(this.projectName, this.ideaId, decisions);
      this.clearReviewInputs();
      this.idea.set(result);
      this.messageService.add({ severity: 'success', summary: 'Review saved' });
    } catch (e) {
      this.errorMessage.set('Breakdown review failed: ' + messageFor(e, 'unexpected error'));
    } finally {
      this.submittingBreakdown.set(false);
    }
  }

  // ---- navigation and labels ----------------------------------------------

  onBack(): void {
    if (this.newProject()) void this.router.navigate(['/projects']);
    else if (this.isNew()) void this.router.navigate(['/projects', this.projectName]);
    else void this.router.navigate(['/projects', this.projectName, 'ideas']);
  }

  statusLabel(status: IdeaStatus): string {
    return IDEA_STATUS_LABELS[status] ?? status;
  }

  requirementStatusLabel = getStatusLabel;
  requirementStatusSeverity = getStatusSeverity;
}

/** A message fit to show for a failed request. */
export function messageFor(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Network error. Check your connection and try again.';
    const message = (error.error as { message?: string } | null)?.message;
    if (message) return message;
    if (error.status === 403) return 'You do not have permission to do that.';
    return `${fallback} (${error.status})`;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}
