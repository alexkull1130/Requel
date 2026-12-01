package com.rreganjr.requel.requirements;

import com.rreganjr.platform.command.AuthorizationException;
import com.rreganjr.requel.project.Idea;
import com.rreganjr.requel.project.Project;
import com.rreganjr.requel.project.ProjectRepository;
import com.rreganjr.requel.project.Requirement;
import com.rreganjr.requel.project.StakeholderAuthorizationChecker;
import com.rreganjr.requel.project.exception.NoSuchProjectException;
import com.rreganjr.requel.project.impl.IdeaImpl;
import com.rreganjr.requel.project.impl.RequirementImpl;
import com.rreganjr.requel.service.auth.CurrentUserResolver;
import com.rreganjr.requel.user.WorkflowRole;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.util.Objects;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/** Validates a breakdown revision in a short transaction, returning no managed entities. */
@Service
public class RequirementAiPreviewService {
    private final ProjectRepository projects;
    private final CurrentUserResolver users;
    @PersistenceContext private EntityManager em;

    /** Build the snapshot boundary with project lookup and authenticated-user resolution. */
    public RequirementAiPreviewService(ProjectRepository projects, CurrentUserResolver users) {
        this.projects = projects;
        this.users = users;
    }

    /**
     * Check PM/edit authorization, ownership, review state and optimistic versions before AI.
     * Zero is a valid JPA version. Only copied values escape this read-only transaction.
     */
    @Transactional(readOnly = true)
    public RequirementAiPreviewSnapshot snapshot(String projectName, long ideaId, long requirementId,
            String feedback, Long expectedIdeaVersion, Long expectedRequirementVersion) {
        if (feedback == null || feedback.isBlank())
            throw new IllegalArgumentException("Enter feedback before requesting an AI revision.");
        if (feedback.length() > 10000)
            throw new IllegalArgumentException("Revision feedback must be at most 10,000 characters.");
        if (expectedIdeaVersion == null || expectedIdeaVersion < 0
                || expectedRequirementVersion == null || expectedRequirementVersion < 0)
            throw new IllegalArgumentException("Nonnegative idea and requirement versions are required.");

        var user = users.resolve();
        if (user == null) throw new AuthorizationException("Sign in before requesting a revision.");
        Project project;
        try {
            project = projects.findProjectByName(projectName);
        } catch (NoSuchProjectException e) {
            throw missing();
        }
        if (project == null) throw missing();
        StakeholderAuthorizationChecker.require(project, user, Project.class, "Edit");
        if (user.getWorkflowRole() != WorkflowRole.PRODUCT_MANAGER)
            throw new AuthorizationException("Only product managers can request breakdown revisions.");

        IdeaImpl idea = em.find(IdeaImpl.class, ideaId);
        RequirementImpl requirement = em.find(RequirementImpl.class, requirementId);
        if (idea == null || requirement == null
                || !Objects.equals(idea.getProjectId(), project.getId())
                || !Objects.equals(requirement.getProjectId(), project.getId())
                || requirement.getIdea() == null
                || !Objects.equals(requirement.getIdea().getId(), idea.getId())) throw missing();
        if (idea.getStatus() != Idea.Status.BREAKDOWN_REVIEW
                || requirement.getStatus() != Requirement.Status.DRAFT)
            throw new IllegalStateException("This proposal is no longer awaiting breakdown review. Reload the idea.");
        if (idea.getVersion() != expectedIdeaVersion
                || requirement.getVersion() != expectedRequirementVersion)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This idea or proposal changed. Reload before requesting a revision.");

        return new RequirementAiPreviewSnapshot(project.getId(), idea.getId(), requirement.getId(),
            idea.getVersion(), requirement.getVersion(), idea.getText(), requirement.getShallText(),
            feedback.strip(), user.getId(), user.getUsername());
    }

    /** Sent as the idea context for a requirement that was written by hand, with no source idea. */
    static final String NO_SOURCE_IDEA =
        "No source idea is recorded for this requirement. Revise it on its own terms.";

    /** @return whether the role reviews requirements and so may ask the AI to refine one. */
    public static boolean isReviewer(WorkflowRole role) {
        return role == WorkflowRole.ANALYST || role == WorkflowRole.ENGINEER || role == WorkflowRole.TEST_ENGINEER;
    }

    /**
     * Check that a reviewer with edit access may refine this requirement now, at the version the
     * page shows, before the slow AI call. Only copied values escape this read-only transaction.
     *
     * @param expectedVersion the requirement version the reviewer is looking at
     * @throws AuthorizationException if the caller has no edit access or is not a reviewer
     * @throws IllegalStateException if the requirement is approved, published or uploaded
     * @throws ResponseStatusException 404 if the requirement is not in the project, 409 if it changed
     */
    @Transactional(readOnly = true)
    public RequirementRefineSnapshot refineSnapshot(String projectName, long requirementId, String feedback,
            Long expectedVersion) {
        if (feedback == null || feedback.isBlank())
            throw new IllegalArgumentException("Say what should change before requesting an AI suggestion.");
        if (feedback.length() > 10000)
            throw new IllegalArgumentException("Refinement feedback must be at most 10,000 characters.");
        if (expectedVersion == null || expectedVersion < 0)
            throw new IllegalArgumentException("A nonnegative requirement version is required.");

        var user = users.resolve();
        if (user == null) throw new AuthorizationException("Sign in before requesting a refinement.");
        Project project;
        try {
            project = projects.findProjectByName(projectName);
        } catch (NoSuchProjectException e) {
            throw missingRequirement();
        }
        if (project == null) throw missingRequirement();
        StakeholderAuthorizationChecker.require(project, user, Project.class, "Edit");
        if (!isReviewer(user.getWorkflowRole()))
            throw new AuthorizationException("Only reviewers (Analyst, Engineer or Test Engineer) can request an AI refinement.");

        RequirementImpl requirement = em.find(RequirementImpl.class, requirementId);
        if (requirement == null || !Objects.equals(requirement.getProjectId(), project.getId()))
            throw missingRequirement();
        if (!requirement.isEditable())
            throw new IllegalStateException("This requirement is read-only. Reopen it before refining its wording.");
        if (requirement.getVersion() != expectedVersion)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This requirement changed. Reload before requesting a refinement.");

        IdeaImpl idea = requirement.getIdea();
        String ideaText = idea == null || idea.getText() == null || idea.getText().isBlank()
            ? NO_SOURCE_IDEA : idea.getText();
        return new RequirementRefineSnapshot(project.getId(), idea == null ? null : idea.getId(),
            requirement.getId(), requirement.getVersion(), ideaText, requirement.getShallText(),
            feedback.strip(), user.getId(), user.getUsername());
    }

    private static ResponseStatusException missingRequirement() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Requirement not found in this project.");
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Proposal not found in this idea and project.");
    }

    /** Immutable, detached input for refining one requirement; {@code ideaId} is null without a source idea. */
    public record RequirementRefineSnapshot(Long projectId, Long ideaId, Long requirementId,
            long requirementVersion, String ideaText, String shallText, String feedback,
            Long userId, String username) {
        public RequirementRefineSnapshot {
            Objects.requireNonNull(projectId); Objects.requireNonNull(requirementId);
            Objects.requireNonNull(ideaText); Objects.requireNonNull(shallText);
            Objects.requireNonNull(feedback); Objects.requireNonNull(userId); Objects.requireNonNull(username);
        }
    }

    /** Immutable, detached input for a preview; no entity or lazy association crosses this boundary. */
    public record RequirementAiPreviewSnapshot(Long projectId, Long ideaId, Long requirementId,
            long ideaVersion, long requirementVersion, String ideaText, String shallText,
            String feedback, Long userId, String username) {
        /** Reject incomplete internal snapshots rather than sending ambiguous identity/context to AI. */
        public RequirementAiPreviewSnapshot {
            Objects.requireNonNull(projectId); Objects.requireNonNull(ideaId);
            Objects.requireNonNull(requirementId); Objects.requireNonNull(ideaText);
            Objects.requireNonNull(shallText); Objects.requireNonNull(feedback);
            Objects.requireNonNull(userId); Objects.requireNonNull(username);
        }
    }
}
