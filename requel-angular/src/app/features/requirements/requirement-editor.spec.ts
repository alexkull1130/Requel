import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { EMPTY } from 'rxjs';
import { MessageService } from 'primeng/api';
import { RequirementEditorComponent } from './requirement-editor';
import { RequirementService } from '../../core/requirement.service';
import { CommandService } from '../../core/command.service';
import { ProjectService } from '../../core/project.service';
import { PermissionService } from '../../core/permission.service';
import { EventStreamService } from '../../core/event-stream.service';
import { AnnouncerService } from '../../core/announcer.service';
import { getStatusLabel, RequirementDto, RequirementReviewDto, RequirementRevisionDto, RequirementStatus, ReviewDepartment } from '../../models/requirement';

describe('Requirement review entry points', () => {
  const lockedStatuses: RequirementStatus[] = ['APPROVED', 'PUBLISHED', 'UPLOADED_TO_JAMA'];

  function render(status: RequirementStatus, departments: ReviewDepartment[] = ['QUALITY'],
                  canApproveOrReopen = false, allReviewsPassed = false, canEdit = true,
                  reviews: RequirementReviewDto[] = []) {
    const requirementService = {
      createRequirement: vi.fn(),
      updateRequirement: vi.fn(),
      getRequirement: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [RequirementEditorComponent],
      providers: [
        provideRouter([]), provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        { provide: RequirementService, useValue: requirementService },
        { provide: CommandService, useValue: {} },
        { provide: ProjectService, useValue: { notifyTreeChanged: vi.fn() } },
        { provide: PermissionService, useValue: {
          canEdit: () => canEdit, canDelete: () => true, getRoles: () => [],
        } },
        { provide: EventStreamService, useValue: {
          events$: EMPTY, addSubscription: vi.fn(), removeSubscription: vi.fn(),
        } },
        { provide: AnnouncerService, useValue: {} },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(RequirementEditorComponent);
    const component = fixture.componentInstance;
    // Exercise the actual detail template without fetching a record or ancillary panels.
    component.isNew.set(false);
    component.loading.set(false);
    component.requirement.set({
      id: 1, version: 0, requirementId: 'REQ-1', shallText: 'The system shall export reports.',
      status, ideaId: null, ideaName: null, jamaItemId: null, createdBy: 'author',
      createdAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-16T12:00:00Z',
      reviews, allReviewsPassed, isApproved: lockedStatuses.includes(status),
      allowedReviewDepartments: departments, canApproveOrReopen,
      isPublished: status === 'PUBLISHED',
      isUploadedToJama: status === 'UPLOADED_TO_JAMA',
    } satisfies RequirementDto);
    fixture.detectChanges();
    return { fixture, requirementService };
  }

  it.each<RequirementStatus>(['DRAFT', 'IN_REVIEW', 'REJECTED'])('allows department review from %s', status => {
    const { fixture } = render(status);
    expect(fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]').length).toBe(1);
    const button = fixture.nativeElement.querySelector('[data-testid="req-review-quality"] button') as HTMLButtonElement;
    button.click();
    expect(fixture.componentInstance.reviewDialogVisible()).toBe(true);
    expect(fixture.componentInstance.reviewDialogDept()).toBe('QUALITY');
  });

  it.each(lockedStatuses)('does not offer new reviews while %s', status => {
    const { fixture } = render(status);
    expect(fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]').length).toBe(0);
  });

  it('does not expose review controls without a reviewer role', () => {
    const { fixture } = render('DRAFT', []);
    expect(fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]').length).toBe(0);
  });

  it.each<ReviewDepartment>(['FEASIBILITY', 'TESTABILITY'])('offers only the %s review', department => {
    const { fixture } = render('DRAFT', [department]);
    const buttons = fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]');
    expect(buttons.length).toBe(1);
    expect(buttons[0].getAttribute('data-testid')).toBe(`req-review-${department.toLowerCase()}`);
  });

  it('offers final approval and zero department reviews to a Product Manager', () => {
    const { fixture } = render('IN_REVIEW', [], true, true);
    expect(fixture.nativeElement.querySelector('[data-testid="req-approve"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]').length).toBe(0);
  });

  it('offers all three department reviews to a system administrator', () => {
    const { fixture } = render('DRAFT', ['QUALITY', 'FEASIBILITY', 'TESTABILITY']);
    expect(fixture.nativeElement.querySelectorAll('p-button[data-testid^="req-review-"]').length).toBe(3);
  });

  it('lets a Product Manager reopen a rejected requirement', () => {
    const { fixture } = render('REJECTED', [], true);
    expect(fixture.nativeElement.querySelector('[data-testid="req-reopen"]')).not.toBeNull();
  });

  it.each<RequirementStatus>(['DRAFT', 'IN_REVIEW', 'REJECTED'])('offers Save while %s', status => {
    const { fixture } = render(status);
    expect(fixture.nativeElement.querySelector('[data-testid="req-save"]')).not.toBeNull();
  });

  it.each<RequirementStatus>(['APPROVED', 'PUBLISHED'])('hides Save while %s', status => {
    const { fixture } = render(status);
    expect(fixture.nativeElement.querySelector('[data-testid="req-save"]')).toBeNull();
  });

  it.each(lockedStatuses)('locks both detail controls and explains why when %s', async status => {
    const { fixture } = render(status);
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement.querySelector('[data-testid="req-id"]') as HTMLInputElement).disabled).toBe(true);
    expect((fixture.nativeElement.querySelector('[data-testid="req-shall-text"]') as HTMLTextAreaElement).disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="req-save"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="req-details-locked"]')?.textContent)
      .toContain(getStatusLabel(status));
  });

  it.each(lockedStatuses)('does not submit locked details through public save or wizard handlers when %s', async status => {
    const { fixture, requirementService } = render(status);
    const component = fixture.componentInstance;
    component.detailsForm.setValue({ requirementId: 'REQ-locked', shallText: 'Changed while stale.', rationale: '' });
    component.detailsForm.markAsDirty();
    await fixture.whenStable();

    await component.onSave();
    const request = { step: { key: 'details' }, complete: vi.fn(), fail: vi.fn() } as any;
    await component.onStepCommit(request);

    expect(requirementService.createRequirement).not.toHaveBeenCalled();
    expect(requirementService.updateRequirement).not.toHaveBeenCalled();
    expect(request.fail).toHaveBeenCalled();
  });

  it('locks immediately on read-only transitions without clearing dirty input', async () => {
    const { fixture } = render('DRAFT');
    const component = fixture.componentInstance;
    component.detailsForm.setValue({ requirementId: 'REQ-dirty', shallText: 'Unsaved draft text.', rationale: '' });
    component.detailsForm.markAsDirty();
    const draft = component.requirement()!;

    for (const status of lockedStatuses) {
      component.requirement.set({ ...draft, status });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(component.detailsForm.getRawValue()).toEqual({ requirementId: 'REQ-dirty', shallText: 'Unsaved draft text.', rationale: '' });
      expect(component.detailsForm.dirty).toBe(true);
      expect(component.detailsForm.disabled).toBe(true);
    }
  });

  it('re-enables an approved requirement reopened as a draft and permits saving', async () => {
    const { fixture, requirementService } = render('APPROVED');
    const component = fixture.componentInstance;
    const approved = component.requirement()!;
    component.requirement.set({ ...approved, status: 'DRAFT' });
    await fixture.whenStable();
    fixture.detectChanges();
    component.requirementId = 1;
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall save again.', rationale: '' });
    component.detailsForm.markAsDirty();
    requirementService.updateRequirement.mockResolvedValue({ ...approved, status: 'DRAFT', version: 1, shallText: 'The system shall save again.' });

    expect(component.detailsForm.enabled).toBe(true);
    expect(component.canSave()).toBe(true);
    await component.onSave();
    expect(requirementService.updateRequirement).toHaveBeenCalledOnce();
  });

  it('does not submit when edit permission is denied', async () => {
    const { fixture, requirementService } = render('DRAFT', ['QUALITY'], false, false, false);
    const component = fixture.componentInstance;
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall not submit.', rationale: '' });
    component.detailsForm.markAsDirty();

    expect(component.canSave()).toBe(false);
    await component.onSave();
    expect(requirementService.updateRequirement).not.toHaveBeenCalled();
    expect(requirementService.createRequirement).not.toHaveBeenCalled();
  });

  it('shows how to correct a whitespace-only statement before sending it', async () => {
    const { fixture, requirementService } = render('DRAFT');
    const component = fixture.componentInstance;
    component.detailsForm.controls.shallText.setValue('   ');
    await component.onSave();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Enter a shall statement before saving.');
    expect(requirementService.updateRequirement).not.toHaveBeenCalled();
    expect(requirementService.createRequirement).not.toHaveBeenCalled();
  });

  it('preserves the draft and shows the server’s read-only reason after a save conflict', async () => {
    const { fixture, requirementService } = render('DRAFT');
    const component = fixture.componentInstance;
    component.requirementId = 1;
    component.detailsForm.controls.shallText.setValue('My revised wording');
    component.detailsForm.markAsDirty();
    const message = 'Approved requirements are read-only. Reopen for review before editing.';
    requirementService.updateRequirement.mockRejectedValue({ status: 409, error: { message } });
    requirementService.getRequirement.mockResolvedValue({ ...component.requirement(), status: 'APPROVED', version: 2 });
    await component.onSave();
    expect(component.errorMessage()).toBe(message);
    expect(component.detailsLocked()).toBe(true);
    expect(component.detailsForm.controls.shallText.value).toBe('My revised wording');
    expect(component.detailsForm.dirty).toBe(true);
  });

  it('offers a retry after a lost connection and clears the message on success', async () => {
    const { fixture, requirementService } = render('DRAFT');
    const component = fixture.componentInstance;
    component.requirementId = 1;
    component.detailsForm.controls.shallText.setValue('My revised wording');
    component.detailsForm.markAsDirty();
    requirementService.updateRequirement.mockRejectedValueOnce({ status: 0 }).mockResolvedValueOnce({
      ...component.requirement(), version: 1, shallText: 'My revised wording',
    });
    await component.onSave();
    expect(component.errorMessage()).toContain('Check your connection');
    expect(component.retryable()).toBe(true);
    await component.onSave();
    expect(requirementService.updateRequirement.mock.calls[1]).toEqual(requirementService.updateRequirement.mock.calls[0]);
    expect(component.errorMessage()).toBeNull();
    expect(component.retryable()).toBe(false);
  });

  it('keeps regular draft create and save behavior', async () => {
    const { fixture, requirementService } = render('DRAFT');
    const component = fixture.componentInstance;
    component.requirementId = 1;
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall save.', rationale: '' });
    component.detailsForm.markAsDirty();
    requirementService.updateRequirement.mockResolvedValue({ ...component.requirement()!, version: 1 });

    expect(component.canSave()).toBe(true);
    await component.onSave();
    expect(requirementService.updateRequirement).toHaveBeenCalledOnce();

    component.isNew.set(true);
    component.requirement.set(null);
    component.requirementId = null;
    component.detailsForm.setValue({ requirementId: 'REQ-new', shallText: 'The system shall create.', rationale: '' });
    component.detailsForm.markAsDirty();
    requirementService.createRequirement.mockResolvedValue({ id: 2, version: 0, requirementId: 'REQ-new', shallText: 'The system shall create.' });
    const request = { step: { key: 'details' }, complete: vi.fn(), fail: vi.fn() } as any;

    await component.onStepCommit(request);
    expect(requirementService.createRequirement).toHaveBeenCalledOnce();
    expect(request.complete).toHaveBeenCalledOnce();
  });
});

describe('Shall statement history', () => {
  const original: RequirementRevisionDto = {
    revisionNumber: 1, shallText: 'The system shall export reports.', revisedBy: 'author',
    revisedByRole: null, rationale: null, revisedAt: '2026-11-16T12:00:00Z',
  };
  const workflowEdit: RequirementRevisionDto = {
    revisionNumber: 2, shallText: 'The system shall export reports as CSV.', revisedBy: null,
    revisedByRole: null, rationale: null, revisedAt: '2026-11-17T12:00:00Z',
  };
  const reviewerEdit: RequirementRevisionDto = {
    revisionNumber: 3, shallText: 'The system shall export reports as PDF.', revisedBy: 'quinn',
    revisedByRole: 'Analyst', rationale: 'PDF is the agreed format.', revisedAt: '2026-11-18T12:00:00Z',
  };

  function render(revisions?: RequirementRevisionDto[]) {
    TestBed.configureTestingModule({
      imports: [RequirementEditorComponent],
      providers: [
        provideRouter([]), provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        { provide: RequirementService, useValue: {} },
        { provide: CommandService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: PermissionService, useValue: { canEdit: () => true, canDelete: () => true, getRoles: () => [] } },
        { provide: EventStreamService, useValue: {} },
        { provide: AnnouncerService, useValue: {} },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(RequirementEditorComponent);
    const component = fixture.componentInstance;
    component.isNew.set(false);
    component.loading.set(false);
    component.requirement.set({
      id: 1, version: 2, requirementId: 'REQ-1', shallText: reviewerEdit.shallText,
      status: 'DRAFT', ideaId: null, ideaName: null, jamaItemId: null, createdBy: 'author',
      createdAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-18T12:00:00Z',
      reviews: [], allReviewsPassed: false, isApproved: false, isUploadedToJama: false,
      allowedReviewDepartments: [], canApproveOrReopen: false, isPublished: false,
      revisions,
    } satisfies RequirementDto);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const items = (el: HTMLElement) => Array.from(el.querySelectorAll('li[data-testid^="req-revision-"]'));

  it('lists revisions newest first whatever order the response used', () => {
    const el = render([original, reviewerEdit, workflowEdit]);
    expect(items(el).map(li => li.getAttribute('data-testid')))
      .toEqual(['req-revision-3', 'req-revision-2', 'req-revision-1']);
  });

  it('marks only the newest revision as current', () => {
    const el = render([original, workflowEdit, reviewerEdit]);
    const tags = el.querySelectorAll('[data-testid="req-revision-current"]');
    expect(tags.length).toBe(1);
    expect(items(el)[0].contains(tags[0])).toBe(true);
  });

  it('shows the reviewer, role, rationale and wording of a reviewer edit', () => {
    const el = render([original, reviewerEdit]);
    const newest = items(el)[0];
    expect(newest.querySelector('[data-testid="req-revision-meta"]')?.textContent).toContain('quinn (Analyst)');
    expect(newest.querySelector('[data-testid="req-revision-rationale"]')?.textContent).toContain('PDF is the agreed format.');
    expect(newest.querySelector('[data-testid="req-revision-text"]')?.textContent).toContain(reviewerEdit.shallText);
  });

  it('shows Workflow when no named reviewer made the change', () => {
    const el = render([original, workflowEdit]);
    const newest = items(el)[0];
    expect(newest.querySelector('[data-testid="req-revision-meta"]')?.textContent).toContain('Workflow');
    expect(newest.querySelector('[data-testid="req-revision-rationale"]')).toBeNull();
  });

  it('shows an empty state when the response carries no history', () => {
    const el = render(undefined);
    expect(items(el).length).toBe(0);
    expect(el.querySelector('[data-testid="req-history-empty"]')).not.toBeNull();
  });
});

describe('Saving a reviewed requirement', () => {
  const review: RequirementReviewDto = {
    id: 10, version: 0, department: 'QUALITY', result: 'PASSED', reviewer: 'quinn', reviewerRole: 'Quality',
    comments: null, reviewedAt: '2026-11-16T12:00:00Z', createdAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-16T12:00:00Z',
  };
  const saved: RequirementDto = {
    id: 1, version: 1, requirementId: 'REQ-1', shallText: 'The system shall export reports as PDF.',
    status: 'DRAFT', ideaId: null, ideaName: null, jamaItemId: null, createdBy: 'author',
    createdAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-17T12:00:00Z',
    reviews: [], allReviewsPassed: false, isApproved: false, isUploadedToJama: false,
    allowedReviewDepartments: ['QUALITY'], canApproveOrReopen: false, isPublished: false,
  };

  function setUp() {
    TestBed.configureTestingModule({
      imports: [RequirementEditorComponent],
      providers: [
        provideRouter([]), provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        { provide: RequirementService, useValue: { updateRequirement: vi.fn().mockResolvedValue(saved) } },
        { provide: CommandService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: PermissionService, useValue: { canEdit: () => true, canDelete: () => true, getRoles: () => [] } },
        { provide: EventStreamService, useValue: { removeSubscription: vi.fn().mockResolvedValue(undefined) } },
        { provide: AnnouncerService, useValue: {} },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    const component = TestBed.createComponent(RequirementEditorComponent).componentInstance;
    component.isNew.set(false);
    component.loading.set(false);
    component.requirementId = 1;
    component.requirement.set({ ...saved, version: 0, shallText: 'The system shall export reports.',
      status: 'IN_REVIEW', reviews: [review] });
    component.detailsForm.reset({ requirementId: 'REQ-1', shallText: 'The system shall export reports.' });
    return { component, service: TestBed.inject(RequirementService) as unknown as { updateRequirement: ReturnType<typeof vi.fn> } };
  }

  afterEach(() => vi.restoreAllMocks());

  it('does not save a changed shall statement when the user declines to clear reviews', async () => {
    const { component, service } = setUp();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    component.detailsForm.controls.shallText.setValue('The system shall export reports as PDF.');
    await component.onSave();
    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(service.updateRequirement).not.toHaveBeenCalled();
  });

  it('shows the cleared reviews and Draft status after the save is confirmed', async () => {
    const { component, service } = setUp();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    component.detailsForm.controls.shallText.setValue('The system shall export reports as PDF.');
    await component.onSave();
    expect(service.updateRequirement).toHaveBeenCalledOnce();
    expect(component.requirement()?.status).toBe('DRAFT');
    expect(component.requirement()?.reviews).toEqual([]);
  });

  it('does not ask when only the requirement ID changes', async () => {
    const { component, service } = setUp();
    const confirmSpy = vi.spyOn(window, 'confirm');
    component.detailsForm.controls.requirementId.setValue('REQ-9');
    await component.onSave();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(service.updateRequirement).toHaveBeenCalledOnce();
  });

  it('sends the reason for change with the new wording and clears it after saving', async () => {
    const { component, service } = setUp();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    component.detailsForm.controls.shallText.setValue('The system shall export reports as PDF.');
    component.detailsForm.controls.rationale.setValue('  PDF was missing  ');
    await component.onSave();
    const [, id, shallText, , reference, rationale] = service.updateRequirement.mock.calls[0];
    expect([id, shallText, reference, rationale]).toEqual([1, 'The system shall export reports as PDF.', 'REQ-1', 'PDF was missing']);
    expect(component.detailsForm.controls.rationale.value).toBe('');
  });
});

describe('Refining with AI', () => {
  const base: RequirementDto = {
    id: 1, version: 4, requirementId: 'REQ-1', shallText: 'The system shall export reports.',
    status: 'IN_REVIEW', ideaId: null, ideaName: null, jamaItemId: null, createdBy: 'author',
    createdAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-16T12:00:00Z',
    reviews: [], allReviewsPassed: false, isApproved: false, isUploadedToJama: false,
    allowedReviewDepartments: ['QUALITY'], canApproveOrReopen: false, isPublished: false, canRefine: true,
  };
  type Suggestion = { revisedShall: string; requirementVersion: number };
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  /** The loaded version is private; a reload sets it in the real page. */
  const setVersion = (component: RequirementEditorComponent, version: number) =>
    ((component as unknown as { version: number }).version = version);

  function render(overrides: Partial<RequirementDto> = {}) {
    const service = { refineRequirement: vi.fn(), updateRequirement: vi.fn() };
    TestBed.configureTestingModule({
      imports: [RequirementEditorComponent],
      providers: [
        provideRouter([]), provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        { provide: RequirementService, useValue: service },
        { provide: CommandService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: PermissionService, useValue: { canEdit: () => true, canDelete: () => true, getRoles: () => [] } },
        { provide: EventStreamService, useValue: { removeSubscription: vi.fn().mockResolvedValue(undefined) } },
        { provide: AnnouncerService, useValue: { announce: vi.fn() } },
        { provide: MessageService, useValue: { add: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(RequirementEditorComponent);
    const component = fixture.componentInstance;
    component.projectName = 'alpha';
    component.isNew.set(false);
    component.loading.set(false);
    component.requirementId = 1;
    setVersion(component, overrides.version ?? base.version);
    component.requirement.set({ ...base, ...overrides });
    component.detailsForm.reset({ requirementId: 'REQ-1', shallText: base.shallText });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, component, service, el };
  }

  afterEach(() => vi.restoreAllMocks());

  it.each<[string, Partial<RequirementDto>]>([
    ['the server says the user may not refine', { canRefine: false }],
    ['the requirement is approved', { status: 'APPROVED', isApproved: true }],
  ])('hides the panel when %s', (_reason, overrides) => {
    const { el } = render(overrides);
    expect(el.querySelector('[data-testid="req-refine"]')).toBeNull();
  });

  it('asks for a suggestion only once there is feedback, with the version on screen', async () => {
    const { fixture, component, service, el } = render();
    const button = () => el.querySelector<HTMLButtonElement>('[data-testid="req-refine-request"] button')!;
    expect(button().disabled).toBe(true);

    const feedback = el.querySelector<HTMLTextAreaElement>('[data-testid="req-refine-feedback"]')!;
    feedback.value = '  Add a response time ';
    feedback.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button().disabled).toBe(false);

    service.refineRequirement.mockResolvedValue({ revisedShall: 'The system shall export reports within 5 s.', requirementVersion: 4 });
    button().click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.refineRequirement).toHaveBeenCalledWith('alpha', 1, 'Add a response time', 4);
    const compare = el.querySelector('[data-testid="req-refine-suggestion"]')!;
    expect(compare.textContent).toContain('The system shall export reports.');
    expect(el.querySelector('[data-testid="req-refine-suggested-text"]')?.textContent).toContain('within 5 s.');
    expect(component.detailsForm.controls.shallText.value).toBe('The system shall export reports.');
    expect(component.detailsForm.dirty).toBe(false);
  });

  it('copies the suggestion into the form and fills the reason, but does not save', async () => {
    const { fixture, component, service, el } = render();
    component.refineFeedback.setValue('Add a response time');
    service.refineRequirement.mockResolvedValue({ revisedShall: 'The system shall export reports within 5 s.', requirementVersion: 4 });
    await component.requestRefinement();
    fixture.detectChanges();

    el.querySelector<HTMLButtonElement>('[data-testid="req-refine-use"] button')!.click();
    fixture.detectChanges();

    expect(component.detailsForm.controls.shallText.value).toBe('The system shall export reports within 5 s.');
    expect(component.detailsForm.controls.rationale.value).toBe('AI-assisted: Add a response time');
    expect(component.detailsForm.dirty).toBe(true);
    expect(component.canSave()).toBe(true);
    expect(service.updateRequirement).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="req-refine-suggestion"]')).toBeNull();
  });

  it('keeps a reason the reviewer already typed', async () => {
    const { component, service } = render();
    component.detailsForm.controls.rationale.setValue('Customer asked for it');
    component.refineFeedback.setValue('Add a response time');
    service.refineRequirement.mockResolvedValue({ revisedShall: 'New wording.', requirementVersion: 4 });
    await component.requestRefinement();
    component.useRefinement();
    expect(component.detailsForm.controls.rationale.value).toBe('Customer asked for it');
  });

  it('discards a suggestion without touching the form', async () => {
    const { component, service } = render();
    component.refineFeedback.setValue('Add a response time');
    service.refineRequirement.mockResolvedValue({ revisedShall: 'New wording.', requirementVersion: 4 });
    await component.requestRefinement();
    component.discardRefinement();
    expect(component.refineSuggestion()).toBeNull();
    expect(component.detailsForm.controls.shallText.value).toBe('The system shall export reports.');
  });

  it('shows the server message when the suggestion fails, and allows another try', async () => {
    const { fixture, component, service, el } = render();
    component.refineFeedback.setValue('Add a response time');
    service.refineRequirement.mockRejectedValueOnce({ status: 503, error: { message: 'AI refinement is not enabled.' } });
    await component.requestRefinement();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="req-refine-error"]')?.textContent).toContain('AI refinement is not enabled.');
    expect(component.canRequestRefinement()).toBe(true);
  });

  it('refuses a suggestion for a version the page no longer shows', async () => {
    const { component, service } = render();
    component.refineFeedback.setValue('Add a response time');
    const wait = deferred<Suggestion>();
    service.refineRequirement.mockReturnValueOnce(wait.promise);
    const pending = component.requestRefinement();
    setVersion(component, 5); // reloaded after someone else saved
    wait.resolve({ revisedShall: 'Stale wording.', requirementVersion: 4 });
    await pending;
    expect(component.refineSuggestion()).toBeNull();
    expect(component.refineError()).toContain('changed');
  });

  it('prevents duplicate requests while one is pending', async () => {
    const { component, service } = render();
    component.refineFeedback.setValue('Add a response time');
    const wait = deferred<Suggestion>();
    service.refineRequirement.mockReturnValueOnce(wait.promise);
    const first = component.requestRefinement();
    await component.requestRefinement();
    expect(service.refineRequirement).toHaveBeenCalledTimes(1);
    wait.resolve({ revisedShall: 'New wording.', requirementVersion: 4 });
    await first;
  });

  it('clears the panel after the wording is saved', async () => {
    const { component, service } = render();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    component.refineFeedback.setValue('Add a response time');
    service.refineRequirement.mockResolvedValue({ revisedShall: 'New wording.', requirementVersion: 4 });
    await component.requestRefinement();
    component.useRefinement();
    service.updateRequirement.mockResolvedValue({ ...base, version: 5, status: 'DRAFT', shallText: 'New wording.' });
    await component.onSave();
    expect(service.updateRequirement).toHaveBeenCalledWith('alpha', 1, 'New wording.', 4, 'REQ-1', 'AI-assisted: Add a response time');
    expect(component.refineFeedback.value).toBe('');
    expect(component.refineSuggestion()).toBeNull();
  });
});
