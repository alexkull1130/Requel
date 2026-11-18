import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { RequirementService } from '../../core/requirement.service';
import { IdeaDto } from '../../models/requirement';
import { IdeaListComponent } from './idea-list';

const idea = (overrides: Partial<IdeaDto>): IdeaDto => ({
  id: 1, version: 0, externalId: null, sourceText: 'Book classes', status: 'SUBMITTED', createdBy: 'pm',
  createdAt: '2026-11-17T00:00:00Z', generationId: 'g', generation: null, canReviewBreakdown: false,
  canDelete: true, derivedRequirements: [], ...overrides,
});

describe('IdeaListComponent', () => {
  const listIdeas = vi.fn();

  async function render() {
    TestBed.configureTestingModule({
      imports: [IdeaListComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ name: 'alpha' })) } },
        { provide: RequirementService, useValue: { listIdeas } },
      ],
    });
    const fixture = TestBed.createComponent(IdeaListComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => listIdeas.mockReset());

  it('says so when the project has no ideas', async () => {
    listIdeas.mockResolvedValue([]);
    const el = (await render()).nativeElement as HTMLElement;
    expect(listIdeas).toHaveBeenCalledWith('alpha');
    expect(el.querySelector('[data-testid="idea-list-empty"]')).not.toBeNull();
  });

  it('lists the ideas with where each one is', async () => {
    listIdeas.mockResolvedValue([
      idea({ id: 1, generation: { status: 'GENERATING', error: null, retryable: false } }),
      idea({ id: 2, generation: { status: 'FAILED', error: 'x', retryable: true } }),
      idea({ id: 3, status: 'BREAKDOWN_REVIEW' }),
      idea({ id: 4, status: 'COMPLETE' }),
    ]);
    const fixture = await render();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    for (const label of ['Generating', 'Generation failed', 'In review', 'Complete']) expect(text).toContain(label);
  });

  it('opens an idea', async () => {
    listIdeas.mockResolvedValue([idea({ id: 7 })]);
    const fixture = await render();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.componentInstance.open(idea({ id: 7 }));
    expect(navigate).toHaveBeenCalledWith(['/projects', 'alpha', 'ideas', 7]);
  });
});
