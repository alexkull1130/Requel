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
    component.detailsForm.setValue({ requirementId: 'REQ-locked', shallText: 'Changed while stale.' });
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
    component.detailsForm.setValue({ requirementId: 'REQ-dirty', shallText: 'Unsaved draft text.' });
    component.detailsForm.markAsDirty();
    const draft = component.requirement()!;

    for (const status of lockedStatuses) {
      component.requirement.set({ ...draft, status });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(component.detailsForm.getRawValue()).toEqual({ requirementId: 'REQ-dirty', shallText: 'Unsaved draft text.' });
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
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall save again.' });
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
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall not submit.' });
    component.detailsForm.markAsDirty();

    expect(component.canSave()).toBe(false);
    await component.onSave();
    expect(requirementService.updateRequirement).not.toHaveBeenCalled();
    expect(requirementService.createRequirement).not.toHaveBeenCalled();
  });

  it('keeps regular draft create and save behavior', async () => {
    const { fixture, requirementService } = render('DRAFT');
    const component = fixture.componentInstance;
    component.requirementId = 1;
    component.detailsForm.setValue({ requirementId: 'REQ-1', shallText: 'The system shall save.' });
    component.detailsForm.markAsDirty();
    requirementService.updateRequirement.mockResolvedValue({ ...component.requirement()!, version: 1 });

    expect(component.canSave()).toBe(true);
    await component.onSave();
    expect(requirementService.updateRequirement).toHaveBeenCalledOnce();

    component.isNew.set(true);
    component.requirement.set(null);
    component.requirementId = null;
    component.detailsForm.setValue({ requirementId: 'REQ-new', shallText: 'The system shall create.' });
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
});
