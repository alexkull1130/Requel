package com.rreganjr.requel.requirements;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.rreganjr.requel.assistant.ai.IdeaGenerationService;
import com.rreganjr.requel.gateway.CommandGateway;
import com.rreganjr.requel.gateway.GatewayException;
import org.springframework.transaction.support.TransactionOperations;
import com.rreganjr.requel.project.Idea;
import com.rreganjr.requel.assistant.ai.IdeaToRequirementsService;
import com.rreganjr.requel.project.impl.IdeaImpl;
import com.rreganjr.requel.project.impl.RequirementImpl.BreakdownAction;
import com.rreganjr.requel.service.audit.CommandAuditLog;
import com.rreganjr.requel.assistant.api.UserRef;
import com.rreganjr.platform.command.AuthorizationException;
import com.rreganjr.requel.project.Project;
import com.rreganjr.requel.project.ProjectRepository;
import com.rreganjr.requel.project.Requirement.Department;
import com.rreganjr.requel.project.Requirement.Result;
import com.rreganjr.requel.project.Requirement.Status;
import com.rreganjr.requel.project.StakeholderPermission;
import com.rreganjr.requel.project.UserStakeholder;
import com.rreganjr.requel.project.impl.RequirementImpl;
import com.rreganjr.requel.service.auth.CurrentUserResolver;
import com.rreganjr.requel.user.User;
import com.rreganjr.requel.user.WorkflowRole;
import com.rreganjr.requel.user.impl.SystemAdminUserRole;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class RequirementControllerTest {
    private final ProjectRepository projects = mock(ProjectRepository.class);
    private final CurrentUserResolver users = mock(CurrentUserResolver.class);
    private final EntityManager em = mock(EntityManager.class);
    private final Project project = mock(Project.class);
    private final User user = mock(User.class);
    private final IdeaGenerationService ideaGenerationService = mock(IdeaGenerationService.class);
    private final UserStakeholder stakeholder = mock(UserStakeholder.class);
    private final StakeholderPermission editPermission = mock(StakeholderPermission.class);
    private final StakeholderPermission deletePermission = mock(StakeholderPermission.class);
    private final CommandGateway gateway = mock(CommandGateway.class);

    private RequirementController controller(boolean member) {
        return controller(member, ideaGenerationService);
    }

    private RequirementController controller(boolean member, IdeaGenerationService genService) {
        var c = new RequirementController(projects, users, genService, gateway,
                TransactionOperations.withoutTransaction(), mock(RequirementAiPreviewService.class), null);
        ReflectionTestUtils.setField(c, "em", em);
        when(projects.findProjectByName("alpha")).thenReturn(project);
        when(users.resolve()).thenReturn(user);
        when(user.getUsername()).thenReturn("pm"); // edits record who saved them
        when(project.getId()).thenReturn(1L);
        when(project.getUserStakeholder(user)).thenReturn(member ? stakeholder : null);
        when(editPermission.getPermissionKey()).thenReturn(Project.class.getName() + "[Edit]");
        when(deletePermission.getPermissionKey()).thenReturn(Project.class.getName() + "[Delete]");
        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of(editPermission));
        return c;
    }

    @Test void nonStakeholdersCannotReadRequirements() {
        var c = controller(false);
        assertThrows(AuthorizationException.class, () -> c.get("alpha", 7));
        verifyNoInteractions(em);
    }

    @Test void idsFromAnotherProjectAreNotExposed() {
        var c = controller(true);
        var r = new RequirementImpl(2L, null, "The system shall export.", "author");
        when(em.find(RequirementImpl.class, 7L)).thenReturn(r);
        var error = assertThrows(ResponseStatusException.class, () -> c.get("alpha", 7));
        assertEquals(404, error.getStatusCode().value());
    }

    @Test void editRejectsBlankTextAndAllowsCorrectedSave() {
        var c = controller(true);
        var requirement = requirementInProject();
        var invalidEdit = new RequirementController.Edit("  ", 0L, null);

        var error = assertThrows(IllegalArgumentException.class, () -> c.edit("alpha", 7, invalidEdit));
        assertEquals(400, c.invalid(error).getStatusCode().value());
        assertEquals("The system shall export.", requirement.getShallText());
        verify(em, never()).flush();

        var correctedEdit = new RequirementController.Edit("The system shall export to PDF.", 0L, null);
        assertEquals("The system shall export to PDF.", c.edit("alpha", 7, correctedEdit).get("shallText"));
        verify(em).flush();
    }

    @ParameterizedTest
    @CsvSource(value = {"ANALYST, QUALITY", "ENGINEER, FEASIBILITY",
            "TEST_ENGINEER, TESTABILITY", "PRODUCT_MANAGER, NONE"}, nullValues = "NONE")
    void workflowRoleRestrictsDepartmentReviews(WorkflowRole role, Department allowedDepartment) {
        var c = controller(true);
        when(user.getWorkflowRole()).thenReturn(role);
        when(user.getUsername()).thenReturn("reviewer");
        var requirement = requirementInProject();

        var view = c.get("alpha", 7);
        assertEquals(allowedDepartment == null ? List.of() : List.of(allowedDepartment),
                view.get("allowedReviewDepartments"));
        assertEquals(role == WorkflowRole.PRODUCT_MANAGER, view.get("canApproveOrReopen"));

        for (Department department : Department.values()) {
            var request = new RequirementController.ReviewRequest(department, Result.PASSED, null, 0L);
            if (department == allowedDepartment) {
                c.review("alpha", 7, request);
                var review = requirement.getReviews().get(department);
                assertEquals("reviewer", review.getReviewer());
                assertEquals(role.getDisplayName(), review.getReviewerRole());
            } else {
                assertThrows(AuthorizationException.class, () -> c.review("alpha", 7, request));
                assertFalse(requirement.getReviews().containsKey(department));
            }
        }
    }

    @Test void reviewerOutsideTheProjectCannotSubmitEvenTheirOwnReview() {
        var c = controller(false);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ANALYST);
        var request = new RequirementController.ReviewRequest(Department.QUALITY, Result.PASSED, null, 0L);
        assertThrows(AuthorizationException.class, () -> c.review("alpha", 7, request));
        verifyNoInteractions(em);
    }

    @Test void systemAdministratorReviewsOnlyAsTheirWorkflowRoleAllows() {
        var c = controller(false);
        when(user.hasRole(SystemAdminUserRole.class)).thenReturn(true);
        when(user.getUsername()).thenReturn("admin");
        var requirement = requirementInProject();

        // a product manager approves and reopens; the admin role does not add reviews
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        assertEquals(List.of(), c.get("alpha", 7).get("allowedReviewDepartments"));
        for (Department department : Department.values()) {
            var request = new RequirementController.ReviewRequest(department, Result.PASSED, null, 0L);
            assertThrows(AuthorizationException.class, () -> c.review("alpha", 7, request));
        }
        assertTrue(requirement.getReviews().isEmpty());

        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ANALYST);
        assertEquals(List.of(Department.QUALITY), c.get("alpha", 7).get("allowedReviewDepartments"));
        c.review("alpha", 7, new RequirementController.ReviewRequest(Department.QUALITY, Result.PASSED, null, 0L));
        assertEquals("Analyst", requirement.getReviews().get(Department.QUALITY).getReviewerRole());
    }

    @Test void productManagerRoleIsRequiredForApprovalAndReopening() {
        var c = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ANALYST);
        assertThrows(AuthorizationException.class, () -> c.approve("alpha", 7, new RequirementController.Version(0L)));
        assertThrows(AuthorizationException.class, () -> c.reopen("alpha", 7, new RequirementController.Version(0L)));
        verifyNoInteractions(em);
    }

    @Test void productManagerCanApproveAfterAllReviewsPassAndReopenForFreshReview() {
        var c = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        var requirement = requirementInProject();
        var version = new RequirementController.Version(0L);
        assertThrows(IllegalStateException.class, () -> c.approve("alpha", 7, version));

        for (Department department : Department.values()) {
            requirement.review(department, Result.PASSED, null, "reviewer", "Reviewer");
        }
        c.approve("alpha", 7, version);
        assertEquals(Status.APPROVED, requirement.getStatus());
        c.reopen("alpha", 7, version);
        assertEquals(Status.DRAFT, requirement.getStatus());
        assertTrue(requirement.getReviews().isEmpty());
    }

    @Test void viewIncludesTheShallStatementHistory() {
        var c = controller(true);
        requirementInProject();

        @SuppressWarnings("unchecked")
        var revisions = (List<java.util.Map<String, Object>>) c.get("alpha", 7).get("revisions");
        assertEquals(1, revisions.size());
        assertEquals(1, revisions.get(0).get("revisionNumber"));
        assertEquals("The system shall export.", revisions.get(0).get("shallText"));
        assertEquals("author", revisions.get(0).get("revisedBy"));
    }

    @Test void editRecordsWhoChangedTheShallStatementAndWhy() {
        var c = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ANALYST);
        when(user.getUsername()).thenReturn("quinn");
        var requirement = requirementInProject();
        requirement.review(Department.QUALITY, Result.PASSED, null, "quinn", "Analyst");

        var view = c.edit("alpha", 7, new RequirementController.Edit(
                "The system shall export as PDF.", 0L, "REQ-7", " PDF was missing "));

        assertEquals(Status.DRAFT, requirement.getStatus());
        assertTrue(requirement.getReviews().isEmpty());
        @SuppressWarnings("unchecked")
        var revisions = (List<java.util.Map<String, Object>>) view.get("revisions");
        assertEquals(2, revisions.size());
        var latest = revisions.get(1);
        assertEquals(2, latest.get("revisionNumber"));
        assertEquals("The system shall export as PDF.", latest.get("shallText"));
        assertEquals("quinn", latest.get("revisedBy"));
        assertEquals("Analyst", latest.get("revisedByRole"));
        assertEquals("PDF was missing", latest.get("rationale"));
    }

    @ParameterizedTest
    @CsvSource(value = {"NONE", "''", "'   '"}, nullValues = "NONE")
    void aFailedReviewIsRefusedWithoutAReason(String comments) {
        var c = controller(true);
        var requirement = requirementInProject();
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.TEST_ENGINEER);
        when(user.getUsername()).thenReturn("tess");
        var request = new RequirementController.ReviewRequest(Department.TESTABILITY, Result.FAILED, comments, 0L);

        var error = assertThrows(IllegalArgumentException.class, () -> c.review("alpha", 7, request));
        assertEquals("Give a reason for failing this review.", error.getMessage());
        assertTrue(requirement.getReviews().isEmpty());
        assertEquals(Status.DRAFT, requirement.getStatus());
    }

    @Test void aFailedReviewWithAReasonRejectsTheRequirement() {
        var c = controller(true);
        var requirement = requirementInProject();
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.TEST_ENGINEER);
        when(user.getUsername()).thenReturn("tess");

        c.review("alpha", 7, new RequirementController.ReviewRequest(
                Department.TESTABILITY, Result.FAILED, "Not measurable", 0L));
        assertEquals(Status.REJECTED, requirement.getStatus());
        assertEquals("Not measurable", requirement.getReviews().get(Department.TESTABILITY).getComments());
    }

    @Test void editOfAnApprovedRequirementIsRefusedUntilReopened() {
        var c = controller(true);
        when(user.getUsername()).thenReturn("quinn");
        var requirement = requirementInProject();
        for (Department department : Department.values()) {
            requirement.review(department, Result.PASSED, null, "reviewer", "Reviewer");
        }
        requirement.approve();

        var edit = new RequirementController.Edit("The system shall export as PDF.", 0L, null, null);
        assertThrows(IllegalStateException.class, () -> c.edit("alpha", 7, edit));
        assertEquals(1, requirement.getShallTextRevisions().size());
    }

    @Test void ideaSubmissionWithoutAIGenerationWorks() {
        var c = controller(true, null); // No AI generation service
        when(user.getId()).thenReturn(42L);
        when(user.getUsername()).thenReturn("pm");

        var result = c.submit("alpha", new RequirementController.Submit("The system shall allow users to login with SSO."));

        assertEquals(Idea.Status.SUBMITTED, result.get("status"));
        assertNull(result.get("generationId"));
        verify(em).persist(any(IdeaImpl.class));
        verify(em).persist(any(CommandAuditLog.class));
        verify(em).flush();
    }

    @Test void ideaSubmissionWithAIGenerationSavesGenerationId() {
        var c = controller(true);
        when(user.getId()).thenReturn(42L);
        when(user.getUsername()).thenReturn("pm");
        when(ideaGenerationService.submit(anyLong(), any(UserRef.class), any(IdeaToRequirementsService.Idea.class)))
            .thenReturn("gen-123");

        var result = c.submit("alpha", new RequirementController.Submit("The system shall allow users to login with SSO."));

        assertEquals(Idea.Status.SUBMITTED, result.get("status"));
        assertEquals("gen-123", result.get("generationId"));
        verify(ideaGenerationService).submit(eq(1L), any(UserRef.class), any(IdeaToRequirementsService.Idea.class));
        verify(em).persist(any(IdeaImpl.class));
        verify(em).persist(any(CommandAuditLog.class));
        verify(em).flush();
    }

    @Test void ideaSubmissionWithAIGenerationFailureDoesNotFailRequest() {
        var c = controller(true);
        when(user.getId()).thenReturn(42L);
        when(user.getUsername()).thenReturn("pm");
        when(ideaGenerationService.submit(anyLong(), any(UserRef.class), any(IdeaToRequirementsService.Idea.class)))
            .thenThrow(new RuntimeException("AI service unavailable"));

        var result = c.submit("alpha", new RequirementController.Submit("The system shall allow users to login with SSO."));

        assertEquals(Idea.Status.SUBMITTED, result.get("status"));
        assertNull(result.get("generationId"));
        verify(em).persist(any(IdeaImpl.class));
        verify(em).persist(any(CommandAuditLog.class));
        verify(em).flush();
    }

    @Test void ideaSubmissionWithFileAndAIGeneration() {
        var c = controller(true);
        when(user.getId()).thenReturn(42L);
        when(user.getUsername()).thenReturn("pm");
        when(ideaGenerationService.submit(anyLong(), any(UserRef.class), any(IdeaToRequirementsService.Idea.class)))
            .thenReturn("gen-456");

        var result = c.submitFile("alpha", "The system shall", null);

        assertEquals(Idea.Status.SUBMITTED, result.get("status"));
        assertEquals("gen-456", result.get("generationId"));
    }

    @Test void onlyProjectManagersWithEditAccessCanSubmitBreakdowns() {
        var controller = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ENGINEER);
        assertThrows(AuthorizationException.class, () -> controller.reviewBreakdown("alpha", 8, null));
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of());
        assertThrows(AuthorizationException.class, () -> controller.reviewBreakdown("alpha", 8, null));
        verifyNoInteractions(em);
    }

    @Test void invalidOrRepeatedReviewsCannotChangeAnyProposal() {
        var controller = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        var idea = new IdeaImpl(1L, "The original idea", null, user);
        when(em.find(IdeaImpl.class, 8L)).thenReturn(idea);
        var draft = new RequirementImpl(idea, "The original proposal", "pm");
        ReflectionTestUtils.setField(draft, "id", 7L);
        idea.getDerivedRequirementsInternal().add(draft);
        var reject = new RequirementController.Decision(7L, BreakdownAction.REJECT, null, "out of scope", 0L);
        var valid = new RequirementController.BreakdownReview(List.of(reject));
        assertThrows(IllegalStateException.class, () -> controller.reviewBreakdown("alpha", 8, valid));

        idea.setStatus(Idea.Status.BREAKDOWN_REVIEW);
        for (var invalid : List.of(List.<RequirementController.Decision>of(), List.of(reject, reject),
                List.of(new RequirementController.Decision(42L, BreakdownAction.KEEP, null, null, null)),
                List.of(new RequirementController.Decision(7L, BreakdownAction.REVISE, " ", null, null)))) {
            assertThrows(IllegalArgumentException.class, () -> controller.reviewBreakdown(
                "alpha", 8, new RequirementController.BreakdownReview(invalid)));
        }
        var stale = new RequirementController.Decision(7L, BreakdownAction.KEEP, null, null, 12L);
        assertThrows(ResponseStatusException.class, () -> controller.reviewBreakdown(
            "alpha", 8, new RequirementController.BreakdownReview(List.of(stale))));
        assertEquals(Status.DRAFT, draft.getStatus());
        assertEquals(Idea.Status.BREAKDOWN_REVIEW, idea.getStatus());
        verify(em, never()).persist(any());

        controller.reviewBreakdown("alpha", 8, valid);
        assertEquals(Status.REJECTED, draft.getStatus());
        assertEquals("out of scope", draft.getBreakdownFeedback());
        assertEquals(Idea.Status.COMPLETE, idea.getStatus());
        assertThrows(IllegalStateException.class, () -> controller.reviewBreakdown("alpha", 8, valid));
        verify(em).persist(any(CommandAuditLog.class));
    }

    @ParameterizedTest
    @CsvSource(nullValues = "NULL", value = {
        "NULL, NULL, 0, 400, 'Choose Keep, Reject, or Revise for EXPORT-CSV.'",
        "REVISE, '   ', 0, 400, Enter a revised shall statement for EXPORT-CSV before submitting.",
        "REVISE, New wording, 1, 409, EXPORT-CSV has changed. Review the latest wording before trying again."
    })
    void breakdownErrorNamesTheProposalAndACorrectedSubmissionRecordsOneRevision(
            BreakdownAction action, String text, long version, int statusCode, String message) throws Exception {
        var controller = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        var idea = ideaInProject(null, Status.DRAFT, Status.DRAFT);
        idea.setStatus(Idea.Status.BREAKDOWN_REVIEW);
        var revised = idea.getDerivedRequirementsInternal().stream().filter(r -> r.getId() == 71L).findFirst().orElseThrow();
        revised.setRequirementCode("EXPORT-CSV");
        var reject = new RequirementController.Decision(70L, BreakdownAction.REJECT, null, "Out of scope", 0L);
        var invalid = new RequirementController.Decision(71L, action, text, "Specify CSV", version);
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        var json = new ObjectMapper();
        String url = "/api/requirements/ideas/8/breakdown-review?projectName=alpha";

        mvc.perform(post(url).contentType("application/json")
                .content(json.writeValueAsString(new RequirementController.BreakdownReview(List.of(reject, invalid)))))
            .andExpect(status().is(statusCode)).andExpect(jsonPath("$.message").value(message));
        assertEquals(Idea.Status.BREAKDOWN_REVIEW, idea.getStatus());
        for (var draft : idea.getDerivedRequirementsInternal()) {
            assertEquals(Status.DRAFT, draft.getStatus());
            assertNull(draft.getBreakdownAction());
            assertEquals(1, draft.getShallTextRevisions().size());
        }
        verify(em, never()).persist(any());
        verify(em, never()).flush();

        var corrected = new RequirementController.Decision(71L, BreakdownAction.REVISE,
            "The system shall export CSV.", "Specify CSV", 0L);
        mvc.perform(post(url).contentType("application/json")
                .content(json.writeValueAsString(new RequirementController.BreakdownReview(List.of(reject, corrected)))))
            .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("COMPLETE"));
        assertEquals(2, revised.getShallTextRevisions().size());
        var revision = revised.getShallTextRevisions().get(1);
        assertEquals(corrected.revisedText(), revision.getShallText());
        assertEquals("pm", revision.getRevisedBy());
        assertEquals(WorkflowRole.PRODUCT_MANAGER.getDisplayName(), revision.getRevisedByRole());
        assertEquals(corrected.feedback(), revision.getRationale());
    }

    private IdeaImpl ideaInProject(String generationId, Status... requirementStatuses) {
        var idea = new IdeaImpl(1L, "The original idea", null, user);
        idea.setGenerationId(generationId);
        long next = 70;
        for (Status status : requirementStatuses) {
            var r = new RequirementImpl(idea, "The system shall do " + next + ".", "pm");
            ReflectionTestUtils.setField(r, "id", next++);
            ReflectionTestUtils.setField(r, "status", status);
            idea.getDerivedRequirementsInternal().add(r);
        }
        when(em.find(IdeaImpl.class, 8L)).thenReturn(idea);
        return idea;
    }

    private static IdeaGenerationService.IdeaView generationView(String status, String error, boolean retryable) {
        return new IdeaGenerationService.IdeaView("gen-1", 1L, "idea", status, error, null, 1, retryable,
                List.of(), List.of(), List.of(), java.time.Instant.EPOCH, java.time.Instant.EPOCH);
    }

    @Test void ideaViewReportsTheGenerationState() {
        var c = controller(true);
        ideaInProject("gen-1");
        when(ideaGenerationService.summary("gen-1"))
                .thenReturn(java.util.Optional.of(generationView("FAILED", "provider down", true)));

        @SuppressWarnings("unchecked")
        var generation = (java.util.Map<String, Object>) c.getIdea("alpha", 8).get("generation");

        assertEquals("FAILED", generation.get("status"));
        assertEquals("provider down", generation.get("error"));
        assertEquals(true, generation.get("retryable"));
    }

    @Test void ideaViewHasNoGenerationWhenAIIsOffOrTheIdeaIsUnlinked() {
        ideaInProject(null);
        assertNull(controller(true).getIdea("alpha", 8).get("generation"));
        ideaInProject("gen-1");
        assertNull(controller(true, null).getIdea("alpha", 8).get("generation"));
    }

    @Test void retryRequeuesAFailedGeneration() {
        var c = controller(true);
        ideaInProject("gen-1");

        c.retryGeneration("alpha", 8);

        verify(ideaGenerationService).retry("gen-1");
        verify(em).persist(any(CommandAuditLog.class));
    }

    @Test void retryIsRefusedWithoutAGenerationOrOnceGenerated() {
        ideaInProject(null);
        assertThrows(IllegalStateException.class, () -> controller(true).retryGeneration("alpha", 8));
        ideaInProject("gen-1");
        assertThrows(IllegalStateException.class, () -> controller(true, null).retryGeneration("alpha", 8));
        ideaInProject("gen-1").setStatus(Idea.Status.BREAKDOWN_REVIEW);
        assertThrows(IllegalStateException.class, () -> controller(true).retryGeneration("alpha", 8));
        verify(ideaGenerationService, never()).retry(anyString());
    }

    @Test void deleteRemovesADraftOnlyIdeaAndItsGeneration() {
        var c = controller(true);
        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of(editPermission, deletePermission));
        var idea = ideaInProject("gen-1", Status.DRAFT, Status.DRAFT);
        assertEquals(true, c.getIdea("alpha", 8).get("canDelete"));

        c.deleteIdea("alpha", 8, 0L);

        verify(em).remove(idea);
        verify(ideaGenerationService).delete("gen-1");
        verify(em).persist(any(CommandAuditLog.class));
    }

    @Test void deleteIsRefusedWithoutPermissionOnAStaleVersionOrOnceReviewed() {
        var c = controller(true);
        ideaInProject("gen-1", Status.DRAFT);
        assertEquals(false, c.getIdea("alpha", 8).get("canDelete"));
        assertThrows(AuthorizationException.class, () -> c.deleteIdea("alpha", 8, 0L));

        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of(editPermission, deletePermission));
        var stale = assertThrows(ResponseStatusException.class, () -> c.deleteIdea("alpha", 8, 3L));
        assertEquals(409, stale.getStatusCode().value());

        ideaInProject("gen-1", Status.DRAFT, Status.REJECTED);
        assertEquals(false, c.getIdea("alpha", 8).get("canDelete"));
        assertThrows(IllegalStateException.class, () -> c.deleteIdea("alpha", 8, 0L));
        verify(em, never()).remove(any());
        verify(ideaGenerationService, never()).delete(anyString());
    }

    @Test void newProjectRefusesAShortIdeaBeforeCreatingTheProject() throws Exception {
        var c = controller(true);
        assertThrows(IllegalArgumentException.class, () -> c.submitNewProject(
                new RequirementController.NewProjectIdea("Gym", "too short")));
        assertThrows(IllegalArgumentException.class, () -> c.submitNewProject(
                new RequirementController.NewProjectIdea("  ", "long enough idea text")));
        verifyNoInteractions(gateway);
    }

    @Test void newProjectMapsARefusedProjectToAnHttpStatus() throws Exception {
        var c = controller(true);
        when(gateway.execute(any())).thenThrow(new GatewayException(GatewayException.Kind.EXECUTION_ERROR,
                "The name conflicts with an existing Project"));

        var error = assertThrows(ResponseStatusException.class, () -> c.submitNewProject(
                new RequirementController.NewProjectIdea("Gym", "long enough idea text")));

        assertEquals(409, error.getStatusCode().value());
        assertEquals("The name conflicts with an existing Project", error.getReason());
        verify(em, never()).persist(any());
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.EnumSource(value = Status.class, names = {"APPROVED", "PUBLISHED"})
    void protectedRequirementsRejectHttpEditsWithoutChangingState(Status status) throws Exception {
        var c = controller(true);
        var r = requirementInProject();
        r.setRequirementCode("REQ-ORIGINAL");
        for (Department department : Department.values())
            r.review(department, Result.PASSED, "Reviewed", "reviewer", "Reviewer");
        r.approve();
        if (status == Status.PUBLISHED) ReflectionTestUtils.setField(r, "status", status);
        var before = c.get("alpha", 7);
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(c).build();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/requirements/7")
            .param("projectName", "alpha").contentType("application/json")
            .content("{\"shallText\":\"A changed statement\",\"requirementId\":\"REQ-CHANGED\",\"version\":0}"))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isConflict())
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.message")
                .value(org.hamcrest.Matchers.containsString("read-only")));
        // An ID-only/no-op wording request must not evade the same guard.
        assertThrows(IllegalStateException.class, () -> c.edit("alpha", 7,
            new RequirementController.Edit(r.getShallText(), 0L, "REQ-CHANGED")));
        assertEquals(before, c.get("alpha", 7));
        assertTrue(r.allReviewsPassed());
        verify(em, never()).persist(any());
        verify(em, never()).flush();
    }

    @Test void ordinaryDraftEditsAndExplicitlyReopenedEditsStillWork() {
        var c = controller(true);
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        var r = requirementInProject();
        c.edit("alpha", 7, new RequirementController.Edit("The system shall export CSV.", 0L, "REQ-CSV"));
        assertEquals("The system shall export CSV.", r.getShallText());
        assertEquals("REQ-CSV", r.getRequirementCode());
        for (Department department : Department.values())
            r.review(department, Result.PASSED, "Reviewed", "reviewer", "Reviewer");
        r.approve();
        assertThrows(IllegalStateException.class, () -> c.edit("alpha", 7,
            new RequirementController.Edit("The system shall export signed CSV.", 0L, "REQ-SIGNED")));
        c.reopen("alpha", 7, new RequirementController.Version(0L));
        c.edit("alpha", 7, new RequirementController.Edit("The system shall export signed CSV.", 0L, "REQ-SIGNED"));
        assertEquals(Status.DRAFT, r.getStatus());
        assertEquals("REQ-SIGNED", r.getRequirementCode());
        assertEquals("The system shall export signed CSV.", r.getShallText());
        assertTrue(r.getReviews().isEmpty());
    }

    private RequirementImpl requirementInProject() {
        var requirement = new RequirementImpl(1L, null, "The system shall export.", "author");
        ReflectionTestUtils.setField(requirement, "id", 7L);
        when(em.find(RequirementImpl.class, 7L)).thenReturn(requirement);
        return requirement;
    }
}
