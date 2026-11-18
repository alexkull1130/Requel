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
import { ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, signal, TemplateRef, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { AppDataTableComponent, DataTableColumn } from '../../shared/app-data-table';
import { AppCardComponent } from '../../shared/app-card';
import { PageHeaderComponent } from '../../shared/page-header';
import { LoadingStateComponent } from '../../shared/loading-state';
import { ErrorStateComponent } from '../../shared/error-state';
import { RequirementService } from '../../core/requirement.service';
import { IdeaDto } from '../../models/requirement';

/** The project's ideas, newest first, with where each one is. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-idea-list',
  standalone: true,
  imports: [DatePipe, RouterLink, ButtonModule, TagModule, AppDataTableComponent, AppCardComponent,
            PageHeaderComponent, LoadingStateComponent, ErrorStateComponent],
  template: `
    <div class="idea-list" data-testid="idea-list">
      <div class="page-header">
        <app-page-header title="Ideas" [eyebrow]="projectName" />
        <p-button label="New idea" icon="pi pi-plus" data-testid="idea-list-new"
                  [routerLink]="['/projects', projectName, 'ideas', 'new']" />
      </div>

      @if (loading()) {
        <app-card><app-loading-state label="Loading ideas…" [lines]="3" testid="idea-list-loading" /></app-card>
      } @else if (loadError()) {
        <app-error-state [message]="loadError()!" testid="idea-list-load-error" (retry)="load()" />
      } @else if (!ideas().length) {
        <app-card>
          <p class="empty" data-testid="idea-list-empty">
            No ideas yet. Submit one and Requel drafts requirements from it.
          </p>
        </app-card>
      } @else {
        <app-data-table
          [value]="ideas()"
          [columns]="columns"
          [paginator]="ideas().length > 20"
          [rows]="20"
          [showToolbar]="false"
          [defaultActions]="false"
          [rowClickable]="true"
          [dataKey]="'id'"
          [testid]="'idea-table'"
          (rowClick)="open($event)"
        />
      }

      <ng-template #idCell let-idea><span class="idea-id">#{{ idea.id }}</span></ng-template>
      <ng-template #textCell let-idea><div class="idea-text">{{ idea.sourceText }}</div></ng-template>
      <ng-template #statusCell let-idea><p-tag [value]="label(idea)" [severity]="severity(idea)" /></ng-template>
      <ng-template #countCell let-idea>{{ idea.derivedRequirements?.length ?? 0 }}</ng-template>
      <ng-template #dateCell let-idea>{{ idea.createdAt | date:'short' }}</ng-template>
    </div>
  `,
  styles: [`
    .page-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; }
    .idea-id { font-family: monospace; font-weight: 600; color: var(--p-primary-color); }
    .idea-text { max-width: 36rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 0.875rem; }
    .empty { color: var(--p-text-muted-color); margin: 0; }
  `]
})
export class IdeaListComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly requirementService = inject(RequirementService);
  private readonly destroyRef = inject(DestroyRef);

  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly ideas = signal<IdeaDto[]>([]);
  projectName = '';

  @ViewChild('idCell', { static: true }) idCell!: TemplateRef<{ $implicit: IdeaDto }>;
  @ViewChild('textCell', { static: true }) textCell!: TemplateRef<{ $implicit: IdeaDto }>;
  @ViewChild('statusCell', { static: true }) statusCell!: TemplateRef<{ $implicit: IdeaDto }>;
  @ViewChild('countCell', { static: true }) countCell!: TemplateRef<{ $implicit: IdeaDto }>;
  @ViewChild('dateCell', { static: true }) dateCell!: TemplateRef<{ $implicit: IdeaDto }>;
  columns: DataTableColumn<IdeaDto>[] = [];

  ngOnInit(): void {
    this.columns = [
      { field: 'id', header: 'ID', sortable: true, cellTemplate: this.idCell },
      { field: 'sourceText', header: 'Idea', cellTemplate: this.textCell },
      { field: 'status', header: 'Status', sortable: true, cellTemplate: this.statusCell },
      { field: 'derivedRequirements', header: 'Requirements', cellTemplate: this.countCell },
      { field: 'createdBy', header: 'Submitted by', sortable: true },
      { field: 'createdAt', header: 'Submitted', sortable: true, cellTemplate: this.dateCell },
    ];
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      this.projectName = params.get('name') ?? '';
      void this.load();
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      this.ideas.set(await this.requirementService.listIdeas(this.projectName));
    } catch {
      this.loadError.set('Failed to load ideas.');
    } finally {
      this.loading.set(false);
    }
  }

  open(idea: IdeaDto): void {
    void this.router.navigate(['/projects', this.projectName, 'ideas', idea.id]);
  }

  /** The status as the idea page shows it, folding in the AI generation while it runs. */
  label(idea: IdeaDto): string {
    if (idea.status === 'BREAKDOWN_REVIEW') return 'In review';
    if (idea.status === 'COMPLETE') return 'Complete';
    const generation = idea.generation?.status;
    if (generation === 'FAILED' || generation === 'SKIPPED') return 'Generation failed';
    if (generation) return 'Generating';
    return 'Submitted';
  }

  severity(idea: IdeaDto): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
    switch (this.label(idea)) {
      case 'Complete': return 'success';
      case 'In review': return 'warn';
      case 'Generation failed': return 'danger';
      case 'Generating': return 'info';
      default: return 'secondary';
    }
  }
}
