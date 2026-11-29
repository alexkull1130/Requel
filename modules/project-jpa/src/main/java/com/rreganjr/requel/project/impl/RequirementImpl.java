package com.rreganjr.requel.project.impl;

import com.rreganjr.requel.project.Requirement;
import jakarta.persistence.*;
import java.time.Instant;
import java.util.*;
import java.util.logging.Level;
import java.util.logging.Logger;

/** Persistent aggregate; transitions enforce review invalidation and approval prerequisites. */
@Entity
@Table(name = "workflow_requirements")
public class RequirementImpl implements Requirement {
    private static final Logger log = Logger.getLogger(RequirementImpl.class.getName());
    
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY) private Long id;
    @Version private long version;
    @Column(name = "project_id", nullable = false) private Long projectId;
    @ManyToOne(fetch = FetchType.LAZY) @JoinColumn(name = "idea_id") private IdeaImpl idea;
    @Column(name = "requirement_code", length = 255) private String requirementCode;
    @Lob @Column(name = "shall_text", nullable = false) private String shallText;
    @Enumerated(EnumType.STRING) @Column(nullable = false) private Status status = Status.DRAFT;
    @Enumerated(EnumType.STRING) @Column(name = "breakdown_action") private BreakdownAction breakdownAction;
    @Lob @Column(name = "breakdown_feedback") private String breakdownFeedback;
    @Column(name = "created_by", nullable = false) private String createdBy;
    @Column(name = "created_at", nullable = false) private Instant createdAt;
    @Column(name = "updated_at", nullable = false) private Instant updatedAt;
    @ElementCollection @CollectionTable(name = "workflow_reviews", joinColumns = @JoinColumn(name = "requirement_id"))
    @MapKeyColumn(name = "department") @MapKeyEnumerated(EnumType.STRING)
    private Map<Department, Review> reviews = new EnumMap<>(Department.class);

    // Transient fields for graceful handling of refinement operations
    @Transient private String previousShallText;
    @Transient private boolean revisionPending;

    protected RequirementImpl() { }
    public RequirementImpl(IdeaImpl idea, String text, String username) {
        this(Objects.requireNonNull(idea).getProjectId(), idea, text, username);
    }
    public RequirementImpl(Long projectId, IdeaImpl idea, String text, String username) {
        this.idea = idea;
        this.projectId = Objects.requireNonNull(projectId);
        this.shallText = validated(text);
        this.createdBy = username;
        this.createdAt = this.updatedAt = Instant.now();
    }
    private static String validated(String text) {
        if (text == null || text.isBlank()) throw new IllegalArgumentException("A requirement needs a shall statement.");
        return text.strip();
    }

    /** Begins a revision by storing current text for potential cancellation. */
    public void beginRevision() {
        if (status == Status.PUBLISHED) throw new IllegalStateException("Published requirements cannot be edited.");
        if (revisionPending) throw new IllegalStateException("Revision already in progress.");
        previousShallText = shallText;
        revisionPending = true;
        log.fine(() -> String.format("Requirement %d revision started", id));
    }

    /** Commits the pending revision. */
    public void commitRevision(String newText) {
        if (!revisionPending) throw new IllegalStateException("No revision in progress.");
        try {
            String next = validated(newText);
            if (!next.equals(shallText)) {
                String oldText = shallText;
                shallText = next;
                reviews.clear();
                status = Status.DRAFT;
                touch();
                log.info(() -> String.format("Requirement %d revised. Old text length: %d, New text length: %d", 
                    id, oldText.length(), next.length()));
            }
        } finally {
            clearRevisionState();
        }
    }

    /** Cancels the pending revision, restoring previous text. */
    public void cancelRevision() {
        if (!revisionPending) {
            log.warning(() -> String.format("Requirement %d cancelRevision called but no revision pending", id));
            return;
        }
        shallText = previousShallText;
        clearRevisionState();
        log.info(() -> String.format("Requirement %d revision cancelled, restored previous text", id));
    }

    private void clearRevisionState() {
        previousShallText = null;
        revisionPending = false;
    }

    /** The product manager's decision about a generated draft. */
    public enum BreakdownAction { KEEP, REJECT, REVISE }

    /** Record a decision while preserving this requirement's link to its source idea. */
    public void reviewBreakdown(BreakdownAction action, String revisedText, String feedback) {
        if (status != Status.DRAFT) throw new IllegalStateException("Only drafts can be reviewed in a breakdown.");
        log.info(() -> String.format("Requirement %d breakdown review: %s", id, action));
        try {
            switch (action) {
                case REVISE -> {
                    if (revisedText == null || revisedText.isBlank()) {
                        throw new SuggestionFailedException("Revised text cannot be empty");
                    }
                    beginRevision();
                    commitRevision(revisedText);
                }
                case REJECT -> {
                    status = Status.REJECTED;
                    touch();
                }
                case KEEP -> { /* Keep the original draft. */ }
            }
            breakdownAction = action;
            breakdownFeedback = feedback == null || feedback.isBlank() ? null : feedback.strip();
            touch();
        } catch (IllegalArgumentException e) {
            log.log(Level.WARNING, () -> String.format("Requirement %d breakdown review failed: %s", id, e.getMessage()));
            throw new SuggestionFailedException("Invalid suggestion: " + e.getMessage(), e);
        }
    }
    public BreakdownAction getBreakdownAction() { return breakdownAction; }
    public String getBreakdownFeedback() { return breakdownFeedback; }

    public void review(Department department, Result result, String comments, String username, String role) {
        if (status != Status.DRAFT && status != Status.IN_REVIEW && status != Status.REJECTED)
            throw new IllegalStateException("Reopen this requirement before reviewing it.");
        if (result == null || result == Result.NOT_REVIEWED) throw new IllegalArgumentException("Choose PASSED or FAILED.");
        log.info(() -> String.format("Requirement %d reviewed by %s (%s): %s", id, username, department, result));
        reviews.put(Objects.requireNonNull(department), new Review(result, comments, username, role));
        status = reviews.values().stream().anyMatch(r -> r.result == Result.FAILED) ? Status.REJECTED : Status.IN_REVIEW;
        touch();
    }
    public boolean allReviewsPassed() {
        return Arrays.stream(Department.values()).allMatch(d -> reviews.containsKey(d) && reviews.get(d).result == Result.PASSED);
    }
    public void approve() {
        if (status != Status.IN_REVIEW || !allReviewsPassed()) throw new IllegalStateException("All three department reviews must pass before approval.");
        log.info(() -> String.format("Requirement %d approved", id));
        status = Status.APPROVED;
        touch();
    }
    public void reopen() {
        if (status != Status.APPROVED && status != Status.REJECTED) throw new IllegalStateException("Only approved or rejected requirements can be reopened.");
        log.info(() -> String.format("Requirement %d reopened from %s", id, status));
        reviews.clear();
        status = Status.DRAFT;
        touch();
    }
    private void touch() { updatedAt = Instant.now(); }
    public Long getId() { return id; }
    public long getVersion() { return version; }
    public Long getProjectId() { return projectId; }
    public IdeaImpl getIdea() { return idea; }
    public String getShallText() { return shallText; }
    public Status getStatus() { return status; }
    public String getCreatedBy() { return createdBy; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public Map<Department, Review> getReviews() { return Collections.unmodifiableMap(reviews); }
    public String getRequirementCode() { return requirementCode == null ? "REQ-" + id : requirementCode; }
    public void setRequirementCode(String value) {
        if (value != null && !value.isBlank()) {
            if (value.strip().length() > 255) throw new IllegalArgumentException("Requirement ID is too long.");
            if (status == Status.PUBLISHED) throw new IllegalStateException("Published requirements cannot be edited.");
            String oldCode = requirementCode;
            requirementCode = value.strip();
            log.info(() -> String.format("Requirement %d code changed from '%s' to '%s'", id, oldCode, requirementCode));
        }
    }

    /** Validates the current state before persistence to prevent save failures. */
    public void validateForSave() {
        if (shallText == null || shallText.isBlank()) {
            throw new SaveValidationException("Requirement text cannot be empty");
        }
        if (projectId == null) {
            throw new SaveValidationException("Project ID is required");
        }
        if (createdBy == null || createdBy.isBlank()) {
            throw new SaveValidationException("Created by user is required");
        }
        if (revisionPending) {
            throw new SaveValidationException("Pending revision must be committed or cancelled before save");
        }
    }

    /** Exception thrown when an AI suggestion fails validation or processing. */
    public static class SuggestionFailedException extends RuntimeException {
        public SuggestionFailedException(String message) { super(message); }
        public SuggestionFailedException(String message, Throwable cause) { super(message, cause); }
    }

    /** Exception thrown when entity validation fails before save. */
    public static class SaveValidationException extends RuntimeException {
        public SaveValidationException(String message) { super(message); }
    }

    @Embeddable
    public static class Review {
        @Enumerated(EnumType.STRING) @Column(name = "result", nullable = false) private Result result;
        @Lob private String comments;
        private String reviewer;
        @Column(name = "reviewer_role") private String reviewerRole;
        @Column(name = "reviewed_at") private Instant reviewedAt;
        protected Review() { }
        Review(Result result, String comments, String reviewer, String role) {
            this.result = result; this.comments = comments; this.reviewer = reviewer;
            this.reviewerRole = role; this.reviewedAt = Instant.now();
        }
        public Result getResult() { return result; }
        public String getComments() { return comments; }
        public String getReviewer() { return reviewer; }
        public String getReviewerRole() { return reviewerRole; }
        public Instant getReviewedAt() { return reviewedAt; }
    }
}
