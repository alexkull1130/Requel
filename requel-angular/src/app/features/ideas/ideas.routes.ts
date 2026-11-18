import { Routes } from '@angular/router';
import { routeData } from '../../core/route-data';
import { dirtyCheckGuard } from '../../core/dirty-check.guard';

/** A new project from an idea: the project-scoped idea page, with a field for the project name. */
export const ideaRoutes: Routes = [
  {
    path: 'ideas/new',
    loadComponent: () => import('./idea-editor').then(m => m.IdeaEditorComponent),
    title: 'New project from an idea',
    data: { ...routeData({ section: 'project', breadcrumb: 'New project from an idea' }), newProject: true },
    canDeactivate: [dirtyCheckGuard],
  },
];
