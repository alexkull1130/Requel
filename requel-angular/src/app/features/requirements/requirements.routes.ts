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
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with Requel. If not, see <http://www.gnu.org/licenses/>.
 *
 */
import { Routes } from '@angular/router';
import { routeData } from '../../core/route-data';
import { dirtyCheckGuard } from '../../core/dirty-check.guard';

/**
 * The requirement review workflow and the ideas that feed it. Flat and lazy like the other
 * project routes; listed before `projects/:name` so the project editor never claims them.
 */
export const REQUIREMENTS_ROUTES: Routes = [
  {
    path: 'projects/:name/requirements',
    title: 'Requirements',
    data: routeData({ section: 'project', breadcrumb: 'Requirements' }),
    loadComponent: () => import('./requirement-list').then(m => m.RequirementListComponent),
  },
  {
    path: 'projects/:name/requirements/new',
    title: 'New requirement',
    data: routeData({ section: 'project', breadcrumb: 'New requirement' }),
    loadComponent: () => import('./requirement-editor').then(m => m.RequirementEditorComponent),
    canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/requirements/:requirementId',
    title: 'Requirement',
    data: routeData({ section: 'project', breadcrumb: 'Requirement' }),
    loadComponent: () => import('./requirement-editor').then(m => m.RequirementEditorComponent),
    canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/requirements/:requirementId/edit',
    title: 'Edit requirement',
    data: routeData({ section: 'project', breadcrumb: 'Edit requirement' }),
    loadComponent: () => import('./requirement-editor').then(m => m.RequirementEditorComponent),
    canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/ideas',
    title: 'Ideas',
    data: routeData({ section: 'project', breadcrumb: 'Ideas' }),
    loadComponent: () => import('../ideas/idea-list').then(m => m.IdeaListComponent),
  },
  {
    path: 'projects/:name/ideas/new',
    title: 'New idea',
    data: routeData({ section: 'project', breadcrumb: 'New idea' }),
    loadComponent: () => import('../ideas/idea-editor').then(m => m.IdeaEditorComponent),
    canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/ideas/:ideaId',
    title: 'Idea',
    data: routeData({ section: 'project', breadcrumb: 'Idea' }),
    loadComponent: () => import('../ideas/idea-editor').then(m => m.IdeaEditorComponent),
    canDeactivate: [dirtyCheckGuard],
  },
];
