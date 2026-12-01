package com.rreganjr.requel.requirements;

import com.rreganjr.platform.command.AuthorizationException;
import com.rreganjr.requel.assistant.ai.IdeaToRequirementsService;
import com.rreganjr.requel.assistant.api.AssistantContext;
import com.rreganjr.requel.assistant.api.AssistantException;
import com.rreganjr.requel.project.*;
import com.rreganjr.requel.project.Requirement.Department;
import com.rreganjr.requel.project.Requirement.Result;
import com.rreganjr.requel.project.impl.IdeaImpl;
import com.rreganjr.requel.project.impl.RequirementImpl;
import com.rreganjr.requel.service.auth.CurrentUserResolver;
import com.rreganjr.requel.user.User;
import com.rreganjr.requel.user.WorkflowRole;
import jakarta.persistence.EntityManager;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** Who may ask the AI to refine a requirement's wording, and that asking never saves anything. */
class RequirementRefineTest {
    private final ProjectRepository projects = mock(ProjectRepository.class);
    private final CurrentUserResolver users = mock(CurrentUserResolver.class);
    private final EntityManager em = mock(EntityManager.class);
    private final Project project = mock(Project.class);
    private final User user = mock(User.class);
    private final UserStakeholder stakeholder = mock(UserStakeholder.class);
    private final StakeholderPermission edit = mock(StakeholderPermission.class);
    private final IdeaToRequirementsService ai = mock(IdeaToRequirementsService.class);
    private RequirementAiPreviewService snapshots;
    private RequirementController controller;
    private RequirementImpl requirement;
    private final RequirementController.RefineRequest request =
        new RequirementController.RefineRequest("Add a response time", 0L);

    @BeforeEach void setUp() {
        when(projects.findProjectByName("alpha")).thenReturn(project);
        when(project.getId()).thenReturn(1L);
        when(users.resolve()).thenReturn(user);
        when(user.getId()).thenReturn(42L);
        when(user.getUsername()).thenReturn("quinn");
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.ANALYST);
        when(project.getUserStakeholder(user)).thenReturn(stakeholder);
        when(edit.getPermissionKey()).thenReturn(Project.class.getName() + "[Edit]");
        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of(edit));
        var idea = new IdeaImpl(1L, "Export reports", null, user);
        ReflectionTestUtils.setField(idea, "id", 8L);
        requirement = new RequirementImpl(idea, "The system shall export CSV.", "pm");
        ReflectionTestUtils.setField(requirement, "id", 7L);
        when(em.find(RequirementImpl.class, 7L)).thenReturn(requirement);
        snapshots = new RequirementAiPreviewService(projects, users);
        ReflectionTestUtils.setField(snapshots, "em", em);
        controller = controller(ai);
    }

    private RequirementController controller(IdeaToRequirementsService ideaAi) {
        var c = new RequirementController(projects, users, null, null, TransactionOperations.withoutTransaction(),
            snapshots, ideaAi);
        ReflectionTestUtils.setField(c, "em", em);
        return c;
    }

    @ParameterizedTest
    @EnumSource(value = WorkflowRole.class, names = {"ANALYST", "ENGINEER", "TEST_ENGINEER"})
    void everyReviewerGetsASuggestionWithoutAnythingBeingSaved(WorkflowRole role) throws Exception {
        when(user.getWorkflowRole()).thenReturn(role);
        requirement.review(Department.QUALITY, Result.PASSED, "Fine", "quinn", "Analyst");
        when(ai.previewRevision(any(), anyString(), anyString(), anyString())).thenAnswer(invocation -> {
            AssistantContext context = invocation.getArgument(0);
            assertEquals(42L, context.triggeringUser().userId());
            assertEquals(1L, context.projectRef().entityId());
            assertEquals(7L, context.attributes().get("requirementId"));
            assertEquals(8L, context.attributes().get("ideaId"));
            assertEquals("Export reports", invocation.getArgument(1));
            assertEquals("The system shall export CSV.", invocation.getArgument(2));
            assertEquals("Add a response time", invocation.getArgument(3));
            return "The system shall export CSV within 5 seconds.";
        });

        var suggestion = controller.refine("alpha", 7, request);

        assertEquals("The system shall export CSV within 5 seconds.", suggestion.revisedShall());
        assertEquals(0, suggestion.requirementVersion());
        assertEquals("The system shall export CSV.", requirement.getShallText());
        assertEquals(Requirement.Status.IN_REVIEW, requirement.getStatus());
        assertEquals(1, requirement.getReviews().size());
        assertEquals(1, requirement.getShallTextRevisions().size());
        verify(em, never()).persist(any());
        verify(em, never()).flush();
    }

    @Test void aProductManagerCannotRequestARefinement() {
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        assertThrows(AuthorizationException.class, () -> controller.refine("alpha", 7, request));
        when(user.getWorkflowRole()).thenReturn(null);
        assertThrows(AuthorizationException.class, () -> controller.refine("alpha", 7, request));
        verifyNoInteractions(ai);
    }

    @Test void aReviewerWithoutEditAccessCannotRequestARefinement() {
        when(stakeholder.getStakeholderPermissions()).thenReturn(Set.of());
        assertThrows(AuthorizationException.class, () -> controller.refine("alpha", 7, request));
        verifyNoInteractions(ai);
    }

    @Test void anApprovedRequirementMustBeReopenedFirst() {
        for (Department d : Department.values()) requirement.review(d, Result.PASSED, "Fine", "r", "R");
        requirement.approve();
        assertThrows(IllegalStateException.class, () -> controller.refine("alpha", 7, request));
        verifyNoInteractions(ai);
    }

    @Test void aStaleVersionOrRequirementFromAnotherProjectIsRefused() {
        assertStatus(409, () -> controller.refine("alpha", 7, new RequirementController.RefineRequest("Add a time", 3L)));
        when(project.getId()).thenReturn(2L);
        assertStatus(404, () -> controller.refine("alpha", 7, request));
        verifyNoInteractions(ai);
    }

    @Test void blankFeedbackIsRefused() {
        assertThrows(IllegalArgumentException.class,
            () -> controller.refine("alpha", 7, new RequirementController.RefineRequest("  ", 0L)));
        verifyNoInteractions(ai);
    }

    @Test void aSuggestionThatWentStaleDuringGenerationIsRefused() throws Exception {
        when(ai.previewRevision(any(), anyString(), anyString(), anyString())).thenAnswer(i -> {
            ReflectionTestUtils.setField(requirement, "version", 1L);
            return "An obsolete suggestion";
        });
        assertStatus(409, () -> controller.refine("alpha", 7, request));
    }

    @Test void aHandWrittenRequirementIsRefinedOnItsOwnTerms() throws Exception {
        var handWritten = new RequirementImpl(1L, null, "The system shall log in users.", "pm");
        ReflectionTestUtils.setField(handWritten, "id", 9L);
        when(em.find(RequirementImpl.class, 9L)).thenReturn(handWritten);
        when(ai.previewRevision(any(), anyString(), anyString(), anyString())).thenAnswer(invocation -> {
            AssistantContext context = invocation.getArgument(0);
            assertFalse(context.attributes().containsKey("ideaId"));
            assertEquals(RequirementAiPreviewService.NO_SOURCE_IDEA, invocation.getArgument(1));
            return "The system shall log in users with SSO.";
        });
        assertEquals("The system shall log in users with SSO.", controller.refine("alpha", 9, request).revisedShall());
    }

    @Test void aiOffOrFailingIsReportedAndChangesNothing() throws Exception {
        assertStatus(503, () -> controller(null).refine("alpha", 7, request));
        when(ai.previewRevision(any(), anyString(), anyString(), anyString())).thenThrow(new AssistantException("down"));
        assertStatus(503, () -> controller.refine("alpha", 7, request));
        assertEquals("The system shall export CSV.", requirement.getShallText());
    }

    @Test void theViewTellsTheEditorWhoMayRefine() {
        assertEquals(true, controller.get("alpha", 7).get("canRefine"));
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.PRODUCT_MANAGER);
        assertEquals(false, controller.get("alpha", 7).get("canRefine"));
        when(user.getWorkflowRole()).thenReturn(WorkflowRole.TEST_ENGINEER);
        assertEquals(false, controller(null).get("alpha", 7).get("canRefine"));
        for (Department d : Department.values()) requirement.review(d, Result.PASSED, "Fine", "r", "R");
        requirement.approve();
        assertEquals(false, controller.get("alpha", 7).get("canRefine"));
    }

    @Test void httpEndpointMapsTheRequest() throws Exception {
        when(ai.previewRevision(any(), anyString(), anyString(), anyString())).thenReturn("The system shall export CSV fast.");
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        mvc.perform(post("/api/requirements/7/ai-refine?projectName=alpha").contentType("application/json")
                .content("{\"feedback\":\"Make it fast\",\"expectedVersion\":0}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.revisedShall").value("The system shall export CSV fast."))
            .andExpect(jsonPath("$.requirementVersion").value(0));
        mvc.perform(post("/api/requirements/7/ai-refine?projectName=alpha").contentType("application/json")
                .content("{\"feedback\":\"Make it fast\"}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").exists());
    }

    private static void assertStatus(int status, org.junit.jupiter.api.function.Executable action) {
        assertEquals(status, assertThrows(ResponseStatusException.class, action).getStatusCode().value());
    }
}
