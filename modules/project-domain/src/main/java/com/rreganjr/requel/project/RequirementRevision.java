package com.rreganjr.requel.project;

import java.time.Instant;

/**
 * One saved wording of a requirement's shall statement, as recorded in its version history.
 * Revisions are immutable once recorded; this view is read-only.
 */
public interface RequirementRevision {

    /** @return 1 for the original wording, increasing by one per saved change. */
    int getRevisionNumber();

    /** @return the shall statement as worded in this revision; never null. */
    String getShallText();

    /** @return who saved this wording; null when a workflow step (not a named reviewer) made the change. */
    String getRevisedBy();

    /** @return the role of the reviewer who saved this wording, recorded for audit; may be null. */
    String getRevisedByRole();

    /** @return why the wording changed; null when no rationale was given. */
    String getRationale();

    /** @return when this wording was saved; never null. */
    Instant getRevisedAt();
}
