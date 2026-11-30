import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { ConfirmationService, MessageService } from 'primeng/api';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { of } from 'rxjs';
import { AnnouncerService } from '../../core/announcer.service';
import { ProjectService } from '../../core/project.service';
import { RequirementService } from '../../core/requirement.service';
import { GenerationStatus, IdeaDto } from '../../models/requirement';
import { SourcesSectionComponent } from '../../shared/sources-section';
import { IdeaEditorComponent, POLL_INTERVAL_MS, POLL_LIMIT_MS } from './idea-editor';

function ideaDto(overrides: Partial<IdeaDto> = {}): IdeaDto {
  return {
    id: 5, version: 1, externalId: null, sourceText: 'Export reports', status: 'SUBMITTED',
    createdBy: 'pm', createdAt: '2026-11-17T00:00:00Z', generationId: 'g1',
    generation: { status: 'GENERATING', error: null, retryable: false },
    canReviewBreakdown: false, canDelete: true, derivedRequirements: [], ...overrides,
  };
}

function generating(status: GenerationStatus = 'GENERATING', error: string | null = null): Partial<IdeaDto> {
  return { generation: { status, error, retryable: status === 'FAILED' } };
}

const drafted: Partial<IdeaDto> = {
  status: 'BREAKDOWN_REVIEW', canReviewBreakdown: true,
  generation: { status: 'DRAFTED', error: null, retryable: false },
  derivedRequirements: [10, 11].map(id => ({ id, version: 0, requirementId: 'REQ-' + id,
    shallText: 'Export a report', status: 'DRAFT' as const, breakdownAction: null, feedback: null })),
};

describe('IdeaEditorComponent page', () => {
  const service = {
    getIdea: vi.fn(), submitIdea: vi.fn(), submitIdeaNewProject: vi.fn(),
    retryIdeaGeneration: vi.fn(), deleteIdea: vi.fn(), reviewBreakdown: vi.fn(),
  };
  const confirm = vi.fn();
  let navigate: ReturnType<typeof vi.fn>;

  function render(params: Record<string, string>, data: Record<string, unknown> = {}): ComponentFixture<IdeaEditorComponent> {
    TestBed.configureTestingModule({
      imports: [IdeaEditorComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap(params)), snapshot: { data } } },
        { provide: RequirementService, useValue: service },
        { provide: ProjectService, useValue: { notifyTreeChanged: vi.fn() } },
        { provide: AnnouncerService, useValue: { announce: vi.fn() } },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    // The sources panel and the confirm dialog have their own services; not under test here.
    TestBed.overrideComponent(IdeaEditorComponent, {
      remove: { imports: [SourcesSectionComponent, ConfirmDialogModule], providers: [ConfirmationService] },
      add: { schemas: [CUSTOM_ELEMENTS_SCHEMA], providers: [{ provide: ConfirmationService, useValue: { confirm } }] },
    });
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) as unknown as ReturnType<typeof vi.fn>;
    const fixture = TestBed.createComponent(IdeaEditorComponent);
    fixture.detectChanges();
    return fixture;
  }

  const el = (f: ComponentFixture<IdeaEditorComponent>) => f.nativeElement as HTMLElement;
  const phaseOf = (f: ComponentFixture<IdeaEditorComponent>) =>
    el(f).querySelector('[data-testid="idea-phase"]')?.getAttribute('data-phase');
  const settle = async (f: ComponentFixture<IdeaEditorComponent>) => {
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    Object.values(service).forEach(fn => fn.mockReset());
    confirm.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  describe('submitting', () => {
    function fill(f: ComponentFixture<IdeaEditorComponent>, text: string, projectName?: string): void {
      const form = f.componentInstance.form;
      if (projectName !== undefined) form.controls.projectName.setValue(projectName);
      form.controls.sourceText.setValue(text);
      f.detectChanges();
    }
    const submit = (f: ComponentFixture<IdeaEditorComponent>) =>
      (el(f).querySelector('[data-testid="idea-submit"] button') as HTMLButtonElement).click();

    it('submits the idea to the project and opens it', async () => {
      service.submitIdea.mockResolvedValue(ideaDto({ id: 9 }));
      const f = render({ name: 'alpha' });
      expect(el(f).querySelector('[data-testid="idea-project-name"]')).toBeNull();
      fill(f, 'Let members book classes');

      submit(f);
      await settle(f);

      expect(service.submitIdea).toHaveBeenCalledWith('alpha', 'Let members book classes', null);
      expect(navigate).toHaveBeenCalledWith(['/projects', 'alpha', 'ideas', 9]);
    });

    it('creates a project from the idea, requiring its name', async () => {
      service.submitIdeaNewProject.mockResolvedValue(ideaDto({ id: 3 }));
      const f = render({}, { newProject: true });
      expect(el(f).querySelector('[data-testid="idea-project-name"]')).not.toBeNull();
      fill(f, 'Let members book classes', '');
      submit(f);
      await settle(f);
      expect(service.submitIdeaNewProject).not.toHaveBeenCalled();

      fill(f, 'Let members book classes', '  Gym  ');
      submit(f);
      await settle(f);

      expect(service.submitIdeaNewProject).toHaveBeenCalledWith('Gym', 'Let members book classes', null);
      expect(navigate).toHaveBeenCalledWith(['/projects', 'Gym', 'ideas', 3]);
    });

    it('points at the existing project when the name is taken, until the name is changed', async () => {
      service.submitIdeaNewProject.mockRejectedValue(new HttpErrorResponse({
        status: 409, error: { message: 'The name conflicts with an existing Project' } }));
      const f = render({}, { newProject: true });
      fill(f, 'Let members book classes', 'Gym');

      submit(f);
      await settle(f);

      const taken = el(f).querySelector('[data-testid="idea-name-taken"]');
      expect(taken?.textContent).toContain('A project named “Gym” already exists.');
      expect(taken?.querySelector('a')?.getAttribute('href')).toBe('/projects/Gym');
      expect(el(f).querySelector('[data-testid="idea-error"]')?.textContent ?? '').not.toContain('conflicts');
      expect((el(f).querySelector('[data-testid="idea-submit"] button') as HTMLButtonElement).disabled).toBe(false);
      expect(navigate).not.toHaveBeenCalled();

      fill(f, 'Let members book classes', 'Gym 2');
      expect(el(f).querySelector('[data-testid="idea-name-taken"]')).toBeNull();
    });

    it('shows any other server error and stays usable', async () => {
      service.submitIdea.mockRejectedValue(new HttpErrorResponse({ status: 500, error: { message: 'Database down' } }));
      const f = render({ name: 'alpha' });
      fill(f, 'Let members book classes');

      submit(f);
      await settle(f);

      expect(el(f).querySelector('[data-testid="idea-error"]')?.textContent).toContain('Database down');
      expect((el(f).querySelector('[data-testid="idea-submit"] button') as HTMLButtonElement).disabled).toBe(false);
    });
  });

  describe('following the generation', () => {
    it('polls while generating and shows the review once the requirements are drafted', async () => {
      service.getIdea.mockResolvedValueOnce(ideaDto()).mockResolvedValueOnce(ideaDto(generating('PENDING')))
        .mockResolvedValue(ideaDto(drafted));
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);
      expect(phaseOf(f)).toBe('generating');

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      f.detectChanges();
      expect(phaseOf(f)).toBe('generating');
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      f.detectChanges();

      expect(phaseOf(f)).toBe('review');
      expect(el(f).querySelectorAll('[data-testid="idea-breakdown-item"]').length).toBe(2);
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
      expect(service.getIdea).toHaveBeenCalledTimes(3);
    });

    it('stops polling when the page is left', async () => {
      service.getIdea.mockResolvedValue(ideaDto());
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);

      f.destroy();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);

      expect(service.getIdea).toHaveBeenCalledTimes(1);
    });

    it('gives up after the poll limit and offers a refresh', async () => {
      service.getIdea.mockResolvedValue(ideaDto());
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);

      await vi.advanceTimersByTimeAsync(POLL_LIMIT_MS + POLL_INTERVAL_MS);
      f.detectChanges();
      const calls = service.getIdea.mock.calls.length;
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);

      expect(service.getIdea).toHaveBeenCalledTimes(calls);
      expect(el(f).querySelector('[data-testid="idea-phase"]')?.textContent).toContain('Still generating');
    });

    it('shows a failed generation and retries it', async () => {
      service.getIdea.mockResolvedValue(ideaDto(generating('FAILED', 'provider down')));
      service.retryIdeaGeneration.mockResolvedValue(ideaDto());
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);
      expect(phaseOf(f)).toBe('failed');
      expect(el(f).querySelector('[data-testid="idea-generation-error"]')?.textContent).toContain('provider down');

      (el(f).querySelector('[data-testid="idea-retry"] button') as HTMLButtonElement).click();
      await settle(f);

      expect(service.retryIdeaGeneration).toHaveBeenCalledWith('alpha', 5);
      expect(phaseOf(f)).toBe('generating');
    });

    it('says when AI generation is not available', async () => {
      service.getIdea.mockResolvedValue(ideaDto({ generation: null, generationId: null }));
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);
      expect(phaseOf(f)).toBe('unavailable');
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
      expect(service.getIdea).toHaveBeenCalledTimes(1);
    });
  });

  describe('deleting', () => {
    it('deletes after confirmation and returns to the ideas list', async () => {
      service.getIdea.mockResolvedValue(ideaDto({ ...drafted, canReviewBreakdown: false }));
      service.deleteIdea.mockResolvedValue(undefined);
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);

      (el(f).querySelector('[data-testid="idea-delete"] button') as HTMLButtonElement).click();
      expect(confirm.mock.lastCall?.[0].message).toContain('2 draft requirements');
      expect(service.deleteIdea).not.toHaveBeenCalled();
      confirm.mock.lastCall?.[0].accept();
      await settle(f);

      expect(service.deleteIdea).toHaveBeenCalledWith('alpha', 5, 1);
      expect(navigate).toHaveBeenCalledWith(['/projects', 'alpha', 'ideas']);
    });

    it('hides Delete once the idea cannot be deleted', async () => {
      service.getIdea.mockResolvedValue(ideaDto({ canDelete: false }));
      const f = render({ name: 'alpha', ideaId: '5' });
      await settle(f);
      expect(el(f).querySelector('[data-testid="idea-delete"]')).toBeNull();
    });
  });
});

describe('IdeaEditorComponent breakdown review', () => {
  const reviewBreakdown = vi.fn();
  const confirm = vi.fn();
  let editor: IdeaEditorComponent;
  let idea: IdeaDto;
  beforeEach(() => {
    reviewBreakdown.mockReset();
    confirm.mockReset();
    TestBed.configureTestingModule({ providers: [
      ...[ActivatedRoute, Router, AnnouncerService, ProjectService].map(provide => ({ provide, useValue: {} })),
      { provide: MessageService, useValue: { add: vi.fn() } },
      { provide: ConfirmationService, useValue: { confirm } },
      { provide: RequirementService, useValue: { reviewBreakdown } }
    ] });
    editor = TestBed.runInInjectionContext(() => new IdeaEditorComponent());
    editor.projectName = 'alpha';
    editor.ideaId = 5;
    idea = ideaDto(drafted);
    editor.idea.set(idea);
  });

  it('requires permission and one complete decision per proposal', () => {
    expect(editor.canSubmitBreakdown()).toBe(false);
    editor.rejectAll();
    expect(editor.canSubmitBreakdown()).toBe(true);
    editor.breakdownDecisions[11] = 'REVISE';
    expect(editor.canSubmitBreakdown()).toBe(false);
    editor.revisedTexts[11] = 'Export CSV';
    editor.idea.set({ ...idea, canReviewBreakdown: false });
    editor.confirmBreakdownReview();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('recounts the decisions when the PM returns to the review before submitting', () => {
    editor.rejectAll();
    editor.confirmBreakdownReview();
    expect(confirm.mock.lastCall?.[0].message).toContain('Keep 0, reject 2, revise 0.');
    // Dismissing the confirmation leaves its accept callback uncalled.
    editor.breakdownDecisions[10] = 'KEEP';
    editor.breakdownDecisions[11] = 'REVISE';
    editor.revisedTexts[11] = 'Export signed CSV';
    editor.confirmBreakdownReview();
    expect(confirm.mock.lastCall?.[0].message).toContain('Keep 1, reject 0, revise 1.');
    expect(reviewBreakdown).not.toHaveBeenCalled();
  });

  it('posts only on confirmation and preserves every input for retry', async () => {
    editor.rejectAll();
    editor.breakdownDecisions[10] = 'REVISE';
    editor.revisedTexts[10] = 'Export CSV';
    editor.feedback[11] = 'Out of scope';
    editor.confirmBreakdownReview();
    expect(reviewBreakdown).not.toHaveBeenCalled();
    reviewBreakdown.mockRejectedValueOnce(new Error('offline'));
    confirm.mock.calls[0][0].accept();
    await vi.waitFor(() => expect(editor.errorMessage()).toContain('offline'));
    expect(editor.canSubmitBreakdown()).toBe(true);
    reviewBreakdown.mockResolvedValueOnce({ ...idea, status: 'COMPLETE', canReviewBreakdown: false });
    editor.confirmBreakdownReview();
    confirm.mock.calls[1][0].accept();
    await vi.waitFor(() => expect(editor.idea()?.status).toBe('COMPLETE'));
    expect(reviewBreakdown.mock.calls[1]).toEqual(reviewBreakdown.mock.calls[0]);
    expect(reviewBreakdown).toHaveBeenCalledWith('alpha', 5, [
      { requirementId: 10, version: 0, action: 'REVISE', revisedText: 'Export CSV', feedback: undefined },
      { requirementId: 11, version: 0, action: 'REJECT', revisedText: undefined, feedback: 'Out of scope' }
    ]);
  });
});

describe('IdeaEditorComponent AI revision preview', () => {
  const previewBreakdownRevision = vi.fn();
  let editor: IdeaEditorComponent;
  let idea: IdeaDto;
  type Preview = { revisedShall: string; ideaVersion: number; requirementVersion: number };
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  beforeEach(() => {
    previewBreakdownRevision.mockReset();
    TestBed.configureTestingModule({ providers: [
      ...[ActivatedRoute, Router, AnnouncerService, ProjectService].map(provide => ({ provide, useValue: {} })),
      { provide: MessageService, useValue: { add: vi.fn() } },
      { provide: ConfirmationService, useValue: { confirm: vi.fn() } },
      { provide: RequirementService, useValue: { previewBreakdownRevision } }
    ] });
    editor = TestBed.runInInjectionContext(() => new IdeaEditorComponent());
    editor.projectName = 'alpha';
    editor.ideaId = 5;
    idea = ideaDto({ ...drafted, version: 3,
      derivedRequirements: drafted.derivedRequirements!.map(r => ({ ...r, version: r.id === 10 ? 7 : 8 })) });
    editor.idea.set(idea);
  });

  function revise(reqIndex = 0, manual = 'Manual draft', feedback = 'Make it measurable') {
    const req = idea.derivedRequirements![reqIndex];
    editor.onBreakdownActionChange(req, 'REVISE');
    editor.onManualTextChange(req, manual);
    editor.onFeedbackChange(req, feedback);
    return req;
  }

  it('requests the API with the exact preview contract', async () => {
    const req = revise();
    previewBreakdownRevision.mockResolvedValueOnce({ revisedShall: 'AI draft', ideaVersion: 3, requirementVersion: 7 });
    await editor.requestAiRevision(req);
    expect(previewBreakdownRevision).toHaveBeenCalledWith('alpha', 5, 10, 'Make it measurable', 3, 7);
  });

  it('shows a suggestion separately and changes manual text only on explicit accept or discard', async () => {
    const req = revise();
    previewBreakdownRevision.mockResolvedValueOnce({ revisedShall: 'AI draft', ideaVersion: 3, requirementVersion: 7 });
    await editor.requestAiRevision(req);
    expect(editor.revisedTexts[10]).toBe('Manual draft');
    expect(editor.aiPreviewState(req)?.suggestion).toBe('AI draft');
    editor.discardAiSuggestion(req);
    expect(editor.revisedTexts[10]).toBe('Manual draft');
    previewBreakdownRevision.mockResolvedValueOnce({ revisedShall: 'Accepted AI draft', ideaVersion: 3, requirementVersion: 7 });
    await editor.requestAiRevision(req);
    editor.acceptAiSuggestion(req);
    expect(editor.revisedTexts[10]).toBe('Accepted AI draft');
    expect(editor.aiPreviewState(req)).toBeNull();
  });

  it('preserves manual input after an error and allows retry', async () => {
    const req = revise();
    previewBreakdownRevision.mockRejectedValueOnce(new Error('offline'));
    await editor.requestAiRevision(req);
    expect(editor.revisedTexts[10]).toBe('Manual draft');
    expect(editor.aiPreviewState(req)?.error).toContain('offline');
    previewBreakdownRevision.mockResolvedValueOnce({ revisedShall: 'AI draft', ideaVersion: 3, requirementVersion: 7 });
    await editor.requestAiRevision(req);
    expect(editor.aiPreviewState(req)?.suggestion).toBe('AI draft');
  });

  it('prevents duplicate requests and blocks final submission while a preview is pending', async () => {
    const req = revise();
    editor.onBreakdownActionChange(idea.derivedRequirements![1], 'REJECT');
    const wait = deferred<Preview>();
    previewBreakdownRevision.mockReturnValueOnce(wait.promise);
    const first = editor.requestAiRevision(req);
    await editor.requestAiRevision(req);
    expect(previewBreakdownRevision).toHaveBeenCalledTimes(1);
    expect(editor.canSubmitBreakdown()).toBe(false);
    wait.resolve({ revisedShall: 'AI draft', ideaVersion: 3, requirementVersion: 7 });
    await first;
  });

  it('prevents another request after edits until the original settles and invalidates mismatched response versions', async () => {
    const req = revise();
    const oldRequest = deferred<Preview>();
    previewBreakdownRevision.mockReturnValueOnce(oldRequest.promise);
    const first = editor.requestAiRevision(req);
    editor.onFeedbackChange(req, 'Temporary feedback');
    editor.onFeedbackChange(req, 'Make it measurable');
    await editor.requestAiRevision(req);
    expect(previewBreakdownRevision).toHaveBeenCalledTimes(1);
    expect(editor.hasPendingAiPreview()).toBe(true);
    oldRequest.resolve({ revisedShall: 'Old response', ideaVersion: 3, requirementVersion: 7 });
    await first;
    expect(editor.aiPreviewState(req)).toBeNull();

    previewBreakdownRevision.mockResolvedValueOnce({ revisedShall: 'Wrong version', ideaVersion: 4, requirementVersion: 7 });
    await editor.requestAiRevision(req);
    expect(editor.aiPreviewState(req)).toBeNull();
  });

  it('ignores stale results after manual, version, and idea changes without affecting unrelated proposals', async () => {
    const req10 = revise(0);
    const req11 = revise(1, 'Other manual', 'Other feedback');
    const wait = deferred<Preview>();
    previewBreakdownRevision.mockReturnValueOnce(wait.promise);
    const pending = editor.requestAiRevision(req10);
    editor.onManualTextChange(req10, 'Edited while waiting');
    wait.resolve({ revisedShall: 'Stale AI draft', ideaVersion: 3, requirementVersion: 7 });
    await pending;
    expect(editor.aiPreviewState(req10)).toBeNull();
    expect(editor.revisedTexts[10]).toBe('Edited while waiting');
    expect(editor.revisedTexts[11]).toBe('Other manual');

    const next = deferred<Preview>();
    previewBreakdownRevision.mockReturnValueOnce(next.promise);
    const pendingVersion = editor.requestAiRevision(req11);
    editor.idea.set({ ...idea, version: 4 });
    next.resolve({ revisedShall: 'Stale version draft', ideaVersion: 3, requirementVersion: 8 });
    await pendingVersion;
    expect(editor.aiPreviewState(req11)).toBeNull();
    editor.idea.set({ ...idea, id: 6 });
    expect(editor.aiPreviewState(req10)).toBeNull();
  });
});

describe('RequirementService AI revision preview', () => {
  it('posts the API path, project query, and versioned body', async () => {
    const post = vi.fn((_url?: unknown, _body?: unknown, _options?: unknown) =>
      of({ revisedShall: 'Revised', ideaVersion: 3, requirementVersion: 7 }));
    const service = new RequirementService({ post } as any);
    await service.previewBreakdownRevision('alpha', 5, 10, 'Clarify scope', 3, 7);
    expect(post).toHaveBeenCalledWith('/api/requirements/ideas/5/requirements/10/ai-preview',
      { feedback: 'Clarify scope', expectedIdeaVersion: 3, expectedRequirementVersion: 7 },
      expect.objectContaining({ params: expect.anything() }));
    expect((post.mock.calls[0]![2] as any).params.get('projectName')).toBe('alpha');
  });
});

// Exercise the real template as well as the component methods, so missing buttons/bindings
// cannot pass the behavioral tests above.
describe('Rendered AI revision controls', () => {
  it('lets the PM request, inspect, and accept wording through the actual template', async () => {
    const preview = vi.fn().mockResolvedValue({ revisedShall: 'AI-generated wording', ideaVersion: 3, requirementVersion: 7 });
    const proposal = { id: 10, version: 7, requirementId: 'REQ-10', shallText: 'Original wording',
      status: 'DRAFT' as const, breakdownAction: null, feedback: null };
    TestBed.configureTestingModule({
      imports: [IdeaEditorComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ name: 'alpha', ideaId: '5' })), snapshot: { data: {} } } },
        { provide: RequirementService, useValue: {
          previewBreakdownRevision: preview,
          getIdea: vi.fn().mockResolvedValue(ideaDto({ ...drafted, version: 3, derivedRequirements: [proposal] })),
        } },
        { provide: ProjectService, useValue: { notifyTreeChanged: vi.fn() } },
        { provide: AnnouncerService, useValue: { announce: vi.fn() } },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(IdeaEditorComponent, {
      remove: { imports: [SourcesSectionComponent, ConfirmDialogModule], providers: [ConfirmationService] },
      add: { schemas: [CUSTOM_ELEMENTS_SCHEMA], providers: [{ provide: ConfirmationService, useValue: { confirm: vi.fn() } }] },
    });
    const fixture = TestBed.createComponent(IdeaEditorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    component.onBreakdownActionChange(proposal, 'REVISE');
    component.onManualTextChange(proposal, 'My manual wording');
    component.onFeedbackChange(proposal, 'Make it measurable');
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const request = root.querySelector<HTMLButtonElement>('[data-testid="ai-revision-request-10"] button')!;
    expect(request).not.toBeNull();
    expect(request.disabled).toBe(false);
    request.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(preview).toHaveBeenCalledWith('alpha', 5, 10, 'Make it measurable', 3, 7);
    expect(root.querySelector('[data-testid="ai-revision-suggestion-10"]')?.textContent).toContain('AI-generated wording');
    const textarea = root.querySelector<HTMLTextAreaElement>('[aria-label="Revised statement for REQ-10"]')!;
    expect(textarea.value).toBe('My manual wording');
    const accept = [...root.querySelectorAll('button')].find(button => button.textContent?.includes('Accept wording'))!;
    accept.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.revisedTexts[10]).toBe('AI-generated wording');
    expect(root.querySelector('[data-testid="ai-revision-suggestion-10"]')).toBeNull();
  });
});
