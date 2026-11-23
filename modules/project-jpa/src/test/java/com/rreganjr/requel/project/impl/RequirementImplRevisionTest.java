package com.rreganjr.requel.project.impl;

import static org.junit.jupiter.api.Assertions.*;

import com.rreganjr.requel.project.Requirement.Department;
import com.rreganjr.requel.project.Requirement.Result;
import com.rreganjr.requel.project.Requirement.Status;
import com.rreganjr.requel.project.impl.RequirementImpl.ShallTextRevision;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Behaviour of reviewer-saved shall statement versions on {@link RequirementImpl}. */
class RequirementImplRevisionTest {

    private static RequirementImpl newRequirement() {
        return new RequirementImpl(1L, null, "The system shall log in users.", "alice");
    }

    private static void passAllReviews(RequirementImpl requirement) {
        for (Department d : Department.values()) requirement.review(d, Result.PASSED, null, "bob", "Analyst");
    }

    @Test
    void newRequirementRecordsOriginalWordingAsRevisionOne() {
        List<ShallTextRevision> revisions = newRequirement().getShallTextRevisions();
        assertEquals(1, revisions.size());
        assertEquals(1, revisions.get(0).getRevisionNumber());
        assertEquals("The system shall log in users.", revisions.get(0).getShallText());
        assertEquals("alice", revisions.get(0).getRevisedBy());
    }

    @Test
    void savingChangedTextAppendsRevisionAndResetsReviews() {
        RequirementImpl r = newRequirement();
        r.review(Department.QUALITY, Result.PASSED, null, "bob", "Analyst");

        assertTrue(r.saveShallTextVersion("  The system shall log in users within 2 s.  ", "bob", "Analyst", " Added timing "));

        assertEquals("The system shall log in users within 2 s.", r.getShallText());
        assertEquals(Status.DRAFT, r.getStatus());
        assertTrue(r.getReviews().isEmpty());
        ShallTextRevision latest = r.getShallTextRevisions().get(1);
        assertEquals(2, latest.getRevisionNumber());
        assertEquals("bob", latest.getRevisedBy());
        assertEquals("Analyst", latest.getRevisedByRole());
        assertEquals("Added timing", latest.getRationale());
        assertNotNull(latest.getRevisedAt());
    }

    @Test
    void savingUnchangedTextRecordsNothingAndKeepsReviews() {
        RequirementImpl r = newRequirement();
        r.review(Department.QUALITY, Result.PASSED, null, "bob", "Analyst");

        assertFalse(r.saveShallTextVersion(" The system shall log in users. ", "bob", "Analyst", null));

        assertEquals(1, r.getShallTextRevisions().size());
        assertEquals(Status.IN_REVIEW, r.getStatus());
        assertEquals(1, r.getReviews().size());
    }

    @Test
    void blankRationaleIsStoredAsNull() {
        RequirementImpl r = newRequirement();
        r.saveShallTextVersion("The system shall lock accounts.", "bob", "Analyst", "   ");
        assertNull(r.getShallTextRevisions().get(1).getRationale());
    }

    @Test
    void blankTextOrReviewerIsRejected() {
        RequirementImpl r = newRequirement();
        assertThrows(IllegalArgumentException.class, () -> r.saveShallTextVersion("  ", "bob", "Analyst", null));
        assertThrows(IllegalArgumentException.class, () -> r.saveShallTextVersion("The system shall x.", " ", "Analyst", null));
        assertEquals(1, r.getShallTextRevisions().size());
    }

    @Test
    void approvedRequirementMustBeReopenedBeforeEditing() {
        RequirementImpl r = newRequirement();
        passAllReviews(r);
        r.approve();

        assertThrows(IllegalStateException.class,
                () -> r.saveShallTextVersion("The system shall x.", "bob", "Analyst", null));

        r.reopen();
        assertTrue(r.saveShallTextVersion("The system shall x.", "bob", "Analyst", null));
    }

    @Test
    void rejectedRequirementCanBeEdited() {
        RequirementImpl r = newRequirement();
        r.review(Department.TESTABILITY, Result.FAILED, "Not testable", "tess", "TestEngineer");
        assertEquals(Status.REJECTED, r.getStatus());

        assertTrue(r.saveShallTextVersion("The system shall respond within 2 s.", "tess", "TestEngineer", null));
        assertEquals(Status.DRAFT, r.getStatus());
    }

    @Test
    void workflowReviseAlsoRecordsHistoryWithoutReviewer() {
        RequirementImpl r = newRequirement();
        r.revise("The system shall log out idle users.");

        ShallTextRevision latest = r.getShallTextRevisions().get(1);
        assertEquals(2, latest.getRevisionNumber());
        assertNull(latest.getRevisedBy());
    }

    @Test
    void revisionHistoryIsReadOnly() {
        RequirementImpl r = newRequirement();
        assertThrows(UnsupportedOperationException.class, () -> r.getShallTextRevisions().clear());
    }
}
