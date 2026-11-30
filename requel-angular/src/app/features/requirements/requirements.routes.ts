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
import { dirtyCheckGuard } from '../../core/dirty-check.guard';
import { routeData } from '../../core/route-data';

const requirementEditor = () => import('./requirement-editor').then(m => m.RequirementEditorComponent);
const ideaEditor = () => import('../ideas/idea-editor').then(m => m.IdeaEditorComponent);
const requirements = routeData({ section: 'project', breadcrumb: 'Requirements' });
const ideas = routeData({ section: 'project', breadcrumb: 'Ideas' });

export const REQUIREMENTS_ROUTES: Routes = [
  {
    path: 'projects/:name/requirements',
    title: 'Requirements', data: requirements,
    loadComponent: () => import('./requirement-list').then(m => m.RequirementListComponent),
  },
  {
    path: 'projects/:name/requirements/new', title: 'New requirement', data: requirements,
    loadComponent: requirementEditor, canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/requirements/:requirementId', title: 'Requirement', data: requirements,
    loadComponent: requirementEditor, canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/requirements/:requirementId/edit', title: 'Edit requirement', data: requirements,
    loadComponent: requirementEditor, canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/ideas/new', title: 'New idea', data: ideas,
    loadComponent: ideaEditor, canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/ideas/:ideaId', title: 'Idea', data: ideas,
    loadComponent: ideaEditor, canDeactivate: [dirtyCheckGuard],
  },
  {
    path: 'projects/:name/ideas/:ideaId/edit', title: 'Edit idea', data: ideas,
    loadComponent: ideaEditor, canDeactivate: [dirtyCheckGuard],
  },
];
