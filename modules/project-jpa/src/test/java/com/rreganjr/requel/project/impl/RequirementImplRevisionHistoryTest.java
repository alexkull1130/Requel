package com.rreganjr.requel.project.impl;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.rreganjr.requel.project.Requirement;
import com.rreganjr.requel.project.RequirementRevision;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Verifies the shall statement version history exposed through {@link Requirement}. */
class RequirementImplRevisionHistoryTest {

    private static RequirementImpl newRequirement() {
        return new RequirementImpl(1L, null, "  The system shall log in users.  ", "alice");
    }

    @Test
    void newRequirementRecordsOriginalWordingAsRevisionOne() {
        List<? extends RequirementRevision> revisions = newRequirement().getShallTextRevisions();

        assertEquals(1, revisions.size());
        RequirementRevision first = revisions.get(0);
        assertEquals(1, first.getRevisionNumber());
        assertEquals("The system shall log in users.", first.getShallText());
        assertEquals("alice", first.getRevisedBy());
        assertNull(first.getRevisedByRole());
        assertNull(first.getRationale());
        assertNotNull(first.getRevisedAt());
    }

    @Test
    void reviewerSaveAppendsRevisionWithAuditFields() {
        RequirementImpl requirement = newRequirement();

        assertTrue(requirement.saveShallTextVersion("The system shall authenticate users.", " bob ", "Analyst", "  clearer  "));

        List<? extends RequirementRevision> revisions = requirement.getShallTextRevisions();
        assertEquals(2, revisions.size());
        RequirementRevision latest = revisions.get(1);
        assertEquals(2, latest.getRevisionNumber());
        assertEquals("The system shall authenticate users.", latest.getShallText());
        assertEquals("bob", latest.getRevisedBy());
        assertEquals("Analyst", latest.getRevisedByRole());
        assertEquals("clearer", latest.getRationale());
        assertEquals(requirement.getShallText(), latest.getShallText());
    }

    @Test
    void unchangedTextRecordsNoRevision() {
        RequirementImpl requirement = newRequirement();

        assertFalse(requirement.saveShallTextVersion(" The system shall log in users. ", "bob", "Analyst", null));

        assertEquals(1, requirement.getShallTextRevisions().size());
    }

    @Test
    void workflowRevisionHasNoNamedReviewer() {
        RequirementImpl requirement = newRequirement();

        requirement.revise("The system shall sign in users.");

        RequirementRevision latest = requirement.getShallTextRevisions().get(1);
        assertEquals(2, latest.getRevisionNumber());
        assertNull(latest.getRevisedBy());
        assertNull(latest.getRevisedByRole());
    }

    @Test
    void historyIsOrderedOldestFirst() {
        RequirementImpl requirement = newRequirement();
        requirement.revise("Second wording.");
        requirement.saveShallTextVersion("Third wording.", "bob", "Analyst", null);

        List<? extends RequirementRevision> revisions = requirement.getShallTextRevisions();
        assertEquals(List.of(1, 2, 3), revisions.stream().map(RequirementRevision::getRevisionNumber).toList());
    }

    @Test
    void historyIsReadOnlyThroughDomainInterface() {
        Requirement requirement = newRequirement();

        assertThrows(UnsupportedOperationException.class, () -> requirement.getShallTextRevisions().clear());
    }

    @Test void breakdownReviseRecordsPmAuditAsRevision() {
        RequirementImpl requirement = newRequirement();

        requirement.reviewBreakdown(RequirementImpl.BreakdownAction.REVISE,
            "The system shall authenticate users.", "unclear wording", "pm", "ProductManager");

        List<? extends RequirementRevision> revisions = requirement.getShallTextRevisions();
        assertEquals(2, revisions.size());
        RequirementRevision latest = revisions.get(1);
        assertEquals(2, latest.getRevisionNumber());
        assertEquals("The system shall authenticate users.", latest.getShallText());
        assertEquals("pm", latest.getRevisedBy());
        assertEquals("ProductManager", latest.getRevisedByRole());
        assertEquals("unclear wording", latest.getRationale());
        assertEquals("The system shall authenticate users.", requirement.getShallText());
    }

    @Test void breakdownReviseUnchangedTextRecordsNoRevision() {
        RequirementImpl requirement = newRequirement();

        requirement.reviewBreakdown(RequirementImpl.BreakdownAction.REVISE,
            "The system shall log in users.", "minor tweak", "pm", "ProductManager");

        assertEquals(1, requirement.getShallTextRevisions().size());
        assertEquals(RequirementImpl.BreakdownAction.REVISE, requirement.getBreakdownAction());
        assertEquals("minor tweak", requirement.getBreakdownFeedback());
    }
}
