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
import { EntityReferenceDto } from './entity-reference';

/** Requirement status in the review workflow. */
export type RequirementStatus = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'PUBLISHED' | 'REJECTED' | 'UPLOADED_TO_JAMA';

/** Department that performs a review. */
export type ReviewDepartment = 'QUALITY' | 'FEASIBILITY' | 'TESTABILITY';

/** Result of a review. */
export type ReviewResult = 'NOT_REVIEWED' | 'PASSED' | 'FAILED';

/** Review record for a single department. */
export interface RequirementReviewDto {
  id: number;
  version: number;
  department: ReviewDepartment;
  result: ReviewResult;
  reviewer: string | null;
  reviewerRole: string | null;
  comments: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One saved wording of a requirement's shall statement. */
export interface RequirementRevisionDto {
  /** 1 for the original wording, increasing by one per saved change. */
  revisionNumber: number;
  shallText: string;
  /** Null when a workflow step (not a named reviewer) made the change. */
  revisedBy: string | null;
  revisedByRole: string | null;
  rationale: string | null;
  revisedAt: string;
}

/** Body for saving a reviewer's new version of the shall statement. */
export interface SaveShallTextRequest {
  /** The requirement version the reviewer edited; a stale value is rejected with 409. */
  version: number;
  shallText: string;
  rationale?: string;
}

/** A requirement in the Jama-style workflow. */
export interface RequirementDto {
  id: number;
  version: number;
  requirementId: string;           // Human-readable ID like "REQ-123"
  shallText: string;               // The "shall" statement
  status: RequirementStatus;
  ideaId: number | null;           // Link to originating idea
  ideaName: string | null;
  jamaItemId: string | null;       // Jama Connect item ID after publish
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  reviews: RequirementReviewDto[];
  /** Derived: true when all three reviews have PASSED. */
  allReviewsPassed: boolean;
  allowedReviewDepartments: ReviewDepartment[];
  canApproveOrReopen: boolean;
  /** Server-derived: a reviewer with edit access may ask the AI to refine this wording now. */
  canRefine?: boolean;
  /** Server-derived: the current user holds a reviewer role and the status allows editing. */
  canEditShallText?: boolean;
  /** Shall statement history, oldest first. */
  revisions?: RequirementRevisionDto[];
  /** Derived: true when status is APPROVED, PUBLISHED, or UPLOADED_TO_JAMA. */
  isApproved: boolean;
  /** Derived: true when status is PUBLISHED. */
  isPublished: boolean;
  /** Derived: true when status is UPLOADED_TO_JAMA. */
  isUploadedToJama: boolean;
}

export type BreakdownAction = 'KEEP' | 'REJECT' | 'REVISE';

/** AI-suggested wording for one requirement; nothing is saved until the reviewer saves it. */
export interface AiRefineSuggestion {
  revisedShall: string;
  requirementVersion: number;
}

export interface AiRevisionPreview {
  revisedShall: string;
  ideaVersion: number;
  requirementVersion: number;
}

export interface BreakdownDecision {
  requirementId: number;
  action: BreakdownAction;
  version: number;
  revisedText?: string;
  feedback?: string;
}

export interface BreakdownProposal {
  id: number;
  version: number;
  requirementId: string;
  shallText: string;
  status: RequirementStatus;
  breakdownAction: BreakdownAction | null;
  feedback: string | null;
}

export type IdeaStatus = 'SUBMITTED' | 'CLARIFYING' | 'BREAKDOWN_REVIEW' | 'COMPLETE';
export type GenerationStatus = 'PENDING' | 'GENERATING' | 'DRAFTED' | 'FAILED' | 'SKIPPED';

/** The AI generation that proposes an idea's requirements. */
export interface IdeaGeneration {
  status: GenerationStatus;
  /** Why the last attempt failed or was skipped. */
  error: string | null;
  retryable: boolean;
}

/** Idea that spawns requirements (UC-01..03). */
export interface IdeaDto {
  id: number;
  version: number;
  externalId: string | null;
  sourceText: string;
  status: IdeaStatus;
  createdBy: string | null;
  createdAt: string;
  generationId: string | null;
  /** Null when AI is off or the idea was never linked to a generation. */
  generation: IdeaGeneration | null;
  canReviewBreakdown: boolean;
  canDelete: boolean;
  derivedRequirements: BreakdownProposal[] | null;
}

/** Overlap comparison between a draft and an existing requirement (UC-05, F-02/08). */
export interface OverlapComparisonDto {
  id: number;
  version: number;
  draftRequirementId: number;
  existingRequirementId: number;
  existingRequirementRef: EntityReferenceDto;
  aiFinding: string;
  resolution: 'ACCEPTED' | 'REJECTED' | 'MODIFIED' | null;
  justification: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

/** Department display info for UI. */
export const REVIEW_DEPARTMENTS: { value: ReviewDepartment; label: string; description: string; icon: string }[] = [
  { value: 'QUALITY', label: 'Analyst Review', description: 'Quality, completeness, ambiguity', icon: 'pi pi-search' },
  { value: 'FEASIBILITY', label: 'Engineer Review', description: 'Technical feasibility', icon: 'pi pi-cog' },
  { value: 'TESTABILITY', label: 'Test Engineer Review', description: 'Testability, verifiability', icon: 'pi pi-check-circle' },
];

/** Status display info for UI. */
export const REQUIREMENT_STATUS_OPTIONS: { value: RequirementStatus; label: string; severity: 'success' | 'info' | 'warn' | 'danger' | 'secondary' }[] = [
  { value: 'DRAFT', label: 'Draft', severity: 'secondary' },
  { value: 'IN_REVIEW', label: 'In Review', severity: 'info' },
  { value: 'APPROVED', label: 'Approved', severity: 'success' },
  { value: 'PUBLISHED', label: 'Published', severity: 'success' },
  { value: 'REJECTED', label: 'Rejected', severity: 'danger' },
  { value: 'UPLOADED_TO_JAMA', label: 'Uploaded to Jama', severity: 'success' },
];

/** Review result display info. */
export const REVIEW_RESULT_OPTIONS: { value: ReviewResult; label: string; severity: 'success' | 'warn' | 'danger' | 'secondary' }[] = [
  { value: 'NOT_REVIEWED', label: 'Not Reviewed', severity: 'secondary' },
  { value: 'PASSED', label: 'Passed', severity: 'success' },
  { value: 'FAILED', label: 'Failed', severity: 'danger' },
];

/** Get display label for a department. */
export function getDepartmentLabel(dept: ReviewDepartment): string {
  return REVIEW_DEPARTMENTS.find(d => d.value === dept)?.label ?? dept;
}

/** Get display label for a status. */
export function getStatusLabel(status: RequirementStatus): string {
  return REQUIREMENT_STATUS_OPTIONS.find(s => s.value === status)?.label ?? status;
}

/** Get display label for a review result. */
export function getReviewResultLabel(result: ReviewResult): string {
  return REVIEW_RESULT_OPTIONS.find(r => r.value === result)?.label ?? result;
}

/** Get severity for a status. */
export function getStatusSeverity(status: RequirementStatus): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
  return REQUIREMENT_STATUS_OPTIONS.find(s => s.value === status)?.severity ?? 'secondary';
}

/** Get severity for a review result. */
export function getReviewResultSeverity(result: ReviewResult): 'success' | 'warn' | 'danger' | 'secondary' {
  return REVIEW_RESULT_OPTIONS.find(r => r.value === result)?.severity ?? 'secondary';
}

/**
 * Whether the shall statement can still be edited in this status. APPROVED must be reopened first
 * and PUBLISHED is final. Saving a changed statement clears every department review and returns
 * the requirement to DRAFT.
 */
export function isShallTextEditable(status: RequirementStatus | null | undefined): boolean {
  return status === 'DRAFT' || status === 'IN_REVIEW' || status === 'REJECTED';
}

/**
 * The shall statement history for display, newest first. Returns an empty array when the
 * response carried no history. Does not mutate the requirement's own array.
 */
export function revisionsNewestFirst(requirement: Pick<RequirementDto, 'revisions'> | null | undefined): RequirementRevisionDto[] {
  return [...(requirement?.revisions ?? [])].sort((a, b) => b.revisionNumber - a.revisionNumber);
}

/** Check if a user role can publish to Jama. */
export function canPublish(userRoles: string[]): boolean {
  return userRoles.includes('Analyst') || userRoles.includes('ProductManager');
}
