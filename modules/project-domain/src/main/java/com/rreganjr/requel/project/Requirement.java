package com.rreganjr.requel.project;

import java.time.Instant;
import java.util.List;

/** A versioned requirement whose content must pass three independent department reviews. */
public interface Requirement {
    enum Status { DRAFT, IN_REVIEW, APPROVED, PUBLISHED, REJECTED, UPLOADED_TO_JAMA }
    enum Department { QUALITY, FEASIBILITY, TESTABILITY }
    enum Result { NOT_REVIEWED, PASSED, FAILED }
    Long getId();
    long getVersion();
    Long getProjectId();
    String getShallText();
    Status getStatus();
    Idea getIdea();
    Instant getCreatedAt();
    Instant getUpdatedAt();

    /**
     * The version history of the shall statement, for display. Contains at least the original
     * wording as revision 1 for any requirement whose text has been saved since history existed.
     *
     * @return every saved wording, oldest first; read-only
     */
    List<? extends RequirementRevision> getShallTextRevisions();
}
