package com.rreganjr.requel.project.impl;

import com.rreganjr.requel.project.Requirement;
import com.rreganjr.requel.project.RequirementRevision;
import jakarta.persistence.*;
import java.time.Instant;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Persistent aggregate; transitions enforce review invalidation and approval prerequisites. */
@Entity
@Table(name = "workflow_requirements")
public class RequirementImpl implements Requirement {
    private static final Logger log = LoggerFactory.getLogger(RequirementImpl.class);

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
    @ElementCollection
    @CollectionTable(name = "workflow_requirement_revisions", joinColumns = @JoinColumn(name = "requirement_id"),
            uniqueConstraints = @UniqueConstraint(columnNames = { "requirement_id", "revision_number" }))
    @OrderColumn(name = "revision_index")
    private List<ShallTextRevision> revisions = new ArrayList<>();

    protected RequirementImpl() { }
    public RequirementImpl(IdeaImpl idea, String text, String username) {
        this(Objects.requireNonNull(idea).getProjectId(), idea, text, username);
    }
    public RequirementImpl(Long projectId, IdeaImpl idea, String text, String username) {
        this.idea = idea;
        if (projectId == null) throw new IllegalArgumentException("A project ID is required.");
        if (username == null || username.isBlank()) throw new IllegalArgumentException("A requirement needs a creator.");
        this.projectId = projectId;
        this.shallText = validated(text);
        this.createdBy = username;
        this.createdAt = this.updatedAt = Instant.now();
        this.revisions.add(new ShallTextRevision(1, shallText, username, null, null, createdAt));
    }
    private static String validated(String text) {
        if (text == null || text.isBlank()) throw new IllegalArgumentException("A requirement needs a shall statement.");
        return text.strip();
    }
    /**
     * Replace the shall statement on behalf of a workflow step (e.g. a breakdown revision) that has
     * no named reviewer. Refused while the requirement is read-only (approved, published or uploaded).
     * A changed text is recorded as a new revision, clears every department review and returns the
     * requirement to DRAFT.
     *
     * @param text the new shall statement; must not be blank
     */
    public void revise(String text) {
        requireEditable();
        applyRevision(validated(text), null, null, null);
    }

    /**
     * Save a reviewer's new version of the shall statement. Refused while the requirement is
     * read-only (approved, published or uploaded); it must be reopened first. A changed text is
     * appended to the revision history, clears every department review and returns the requirement
     * to DRAFT. Text equal to the current statement (after stripping) records nothing.
     * Authorisation of the reviewer's role is the caller's responsibility.
     *
     * @param text      the new shall statement; must not be blank
     * @param username  the reviewer saving the version; must not be blank
     * @param role      the reviewer's role, recorded for audit; may be null
     * @param rationale why the wording changed; optional, blank is stored as null
     * @return true if a new version was recorded, false if the text was unchanged
     */
    public boolean saveShallTextVersion(String text, String username, String role, String rationale) {
        requireEditable();
        if (username == null || username.isBlank())
            throw new IllegalArgumentException("A new version needs the reviewer who saved it.");
        return applyRevision(validated(text), username.strip(), role, rationale);
    }

    private boolean applyRevision(String next, String username, String role, String rationale) {
        if (next.equals(shallText)) return false;
        if (revisions.isEmpty()) {
            // Rows created before history existed: keep their original wording as revision 1.
            revisions.add(new ShallTextRevision(1, shallText, createdBy, null, null, createdAt));
        }
        int number = revisions.get(revisions.size() - 1).getRevisionNumber() + 1;
        int oldTextLength = shallText.length();
        shallText = next;
        reviews.clear();
        status = Status.DRAFT;
        touch();
        String note = rationale == null || rationale.isBlank() ? null : rationale.strip();
        revisions.add(new ShallTextRevision(number, next, username, role, note, updatedAt));
        log.info("Requirement {} revised (revision={}, oldTextLength={}, newTextLength={})", id, number, oldTextLength, next.length());
        return true;
    }

    /** The product manager's decision about a generated draft. */
    public enum BreakdownAction { KEEP, REJECT, REVISE }

    /**
     * Record a decision while preserving this requirement's link to its source idea.
     * When the decision is REVISE, the previous shall text is archived as a numbered
     * revision with the product manager's username, role, and feedback as the rationale.
     *
     * @param action      the breakdown decision; required
     * @param revisedText the new shall statement when action is REVISE; required for REVISE
     * @param feedback    the PM's feedback; stored as the revision rationale on REVISE
     * @param username    the product manager making the decision; required for REVISE
     * @param role        the product manager's role; recorded for audit on REVISE
     */
    public void reviewBreakdown(BreakdownAction action, String revisedText, String feedback,
            String username, String role) {
        if (status != Status.DRAFT) throw new IllegalStateException("Only drafts can be reviewed in a breakdown.");
        if (action == null) throw new IllegalArgumentException("A breakdown decision is required.");
        switch (action) {
            case REVISE -> saveShallTextVersion(revisedText, username, role, feedback);
            case REJECT -> status = Status.REJECTED;
            case KEEP -> { /* Keep the original draft. */ }
        }
        breakdownAction = action;
        breakdownFeedback = feedback == null || feedback.isBlank() ? null : feedback.strip();
        touch();
        log.info("Requirement {} breakdown reviewed (action={}, reviewer={})", id, action, username);
    }
    public BreakdownAction getBreakdownAction() { return breakdownAction; }
    public String getBreakdownFeedback() { return breakdownFeedback; }

    /**
     * Record a department's verdict, replacing that department's earlier one. A FAILED verdict
     * rejects the requirement and must say why, so the wording can be fixed.
     *
     * @param comments the reviewer's comments; required for FAILED
     */
    public void review(Department department, Result result, String comments, String username, String role) {
        if (status != Status.DRAFT && status != Status.IN_REVIEW && status != Status.REJECTED)
            throw new IllegalStateException("Reopen this requirement before reviewing it.");
        if (result == null || result == Result.NOT_REVIEWED) throw new IllegalArgumentException("Choose PASSED or FAILED.");
        if (result == Result.FAILED && (comments == null || comments.isBlank()))
            throw new IllegalArgumentException("Give a reason for failing this review.");
        reviews.put(Objects.requireNonNull(department), new Review(result, comments, username, role));
        status = reviews.values().stream().anyMatch(r -> r.result == Result.FAILED) ? Status.REJECTED : Status.IN_REVIEW;
        touch();
        log.info("Requirement {} reviewed (reviewer={}, department={}, result={})", id, username, department, result);
    }
    public boolean allReviewsPassed() {
        return Arrays.stream(Department.values()).allMatch(d -> reviews.containsKey(d) && reviews.get(d).result == Result.PASSED);
    }
    public void approve() {
        if (status != Status.IN_REVIEW || !allReviewsPassed()) throw new IllegalStateException("All three department reviews must pass before approval.");
        status = Status.APPROVED;
        touch();
        log.info("Requirement {} approved", id);
    }
    public void reopen() {
        if (status != Status.APPROVED && status != Status.REJECTED && status != Status.UPLOADED_TO_JAMA) throw new IllegalStateException("Only approved, rejected, or uploaded requirements can be reopened.");
        Status previousStatus = status;
        reviews.clear();
        status = Status.DRAFT;
        touch();
        log.info("Requirement {} reopened (previousStatus={})", id, previousStatus);
    }
    /** Faux upload to Jama Connect - moves requirement to uploaded state. */
    public void uploadToJama() {
        if (status != Status.APPROVED) throw new IllegalStateException("Only approved requirements can be uploaded to Jama Connect.");
        status = Status.UPLOADED_TO_JAMA;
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
    /** @return every saved wording of the shall statement, oldest first; read-only. */
    @Override
    public List<ShallTextRevision> getShallTextRevisions() { return Collections.unmodifiableList(revisions); }
    public String getRequirementCode() { return requirementCode == null ? "REQ-" + id : requirementCode; }
    /** The human-readable ID follows the same edit lock as the wording. */
    public void setRequirementCode(String value) {
        requireEditable();
        if (value != null && !value.isBlank()) {
            String next = value.strip();
            if (next.length() > 255) throw new IllegalArgumentException("Requirement ID is too long.");
            if (!next.equals(requirementCode)) {
                requirementCode = next;
                log.info("Requirement {} code changed", id);
            }
        }
    }

    /** @return false while approved, published or uploaded; such a requirement must be reopened first. */
    public boolean isEditable() {
        return status != Status.APPROVED && status != Status.PUBLISHED && status != Status.UPLOADED_TO_JAMA;
    }

    private void requireEditable() {
        if (status == Status.APPROVED)
            throw new IllegalStateException("Approved requirements are read-only. Reopen for review before editing.");
        if (status == Status.PUBLISHED)
            throw new IllegalStateException("Published requirements are read-only and cannot be edited.");
        if (status == Status.UPLOADED_TO_JAMA)
            throw new IllegalStateException("Uploaded requirements are read-only. Reopen for review before editing.");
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

    /** One saved wording of the shall statement; immutable once recorded. */
    @Embeddable
    public static class ShallTextRevision implements RequirementRevision {
        @Column(name = "revision_number", nullable = false) private int revisionNumber;
        @Lob @Column(name = "shall_text", nullable = false) private String shallText;
        @Column(name = "revised_by") private String revisedBy;
        @Column(name = "revised_by_role") private String revisedByRole;
        @Lob @Column(name = "rationale") private String rationale;
        @Column(name = "revised_at", nullable = false) private Instant revisedAt;
        protected ShallTextRevision() { }
        ShallTextRevision(int revisionNumber, String shallText, String revisedBy, String revisedByRole,
                String rationale, Instant revisedAt) {
            this.revisionNumber = revisionNumber; this.shallText = shallText; this.revisedBy = revisedBy;
            this.revisedByRole = revisedByRole; this.rationale = rationale; this.revisedAt = revisedAt;
        }
        /** @return 1 for the original wording, increasing by one per saved change. */
        public int getRevisionNumber() { return revisionNumber; }
        public String getShallText() { return shallText; }
        /** @return who saved this wording; null when a workflow step made the change. */
        public String getRevisedBy() { return revisedBy; }
        public String getRevisedByRole() { return revisedByRole; }
        public String getRationale() { return rationale; }
        public Instant getRevisedAt() { return revisedAt; }
    }
}
