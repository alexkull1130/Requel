package com.rreganjr.requel.requirements;

import com.fasterxml.jackson.databind.node.NullNode;
import com.rreganjr.AbstractIntegrationTestCase;
import com.rreganjr.requel.assistant.ai.*;
import com.rreganjr.requel.project.Idea;
import com.rreganjr.requel.project.impl.RequirementImpl.BreakdownAction;
import com.rreganjr.requel.user.WorkflowRole;
import com.rreganjr.requel.user.impl.UserImpl;
import jakarta.persistence.EntityManager;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * The idea flow end to end over real transactions: a new project from an idea gets one draft
 * requirement per generated proposal, and an idea can be deleted while those are still drafts.
 */
@TestPropertySource(properties = "requel.ai.enabled=true")
class IdeaWorkflowIT extends AbstractIntegrationTestCase {
    @org.springframework.test.context.bean.override.mockito.MockitoBean
    private AiAnalysisClient provider;

    @Autowired private RequirementController controller;
    @Autowired private IdeaGenerationService generation;
    @Autowired private PlatformTransactionManager transactions;
    @Autowired private EntityManager em;

    private static final String IDEA = "Let gym members book a class from their phone.";

    @BeforeEach void signIn() throws Exception {
        when(provider.analyze(any())).thenReturn(new AiAnalysisResponse("Gym bookings",
            NullNode.getInstance(), List.of(proposal("book a class"), proposal("cancel a booking"),
                proposal("send a reminder")),
            List.of(), AiUsage.noop("fixture", Duration.ZERO), Map.of()));
        SecurityContextHolder.getContext().setAuthentication(
            new UsernamePasswordAuthenticationToken("project", null, List.of()));
    }

    @AfterEach void signOut() { SecurityContextHolder.clearContext(); }

    private static AiFindingDraft proposal(String name) {
        return new AiFindingDraft("GOAL", null, 0.8, List.of(), "The system shall let members " + name + ".",
            null, List.of(), Map.of(ReviewResultMapper.SUGGESTED_ENTITY_NAME, name));
    }

    /** Create a project from the idea and run its generation (the test executor queues only). */
    private Map<String, Object> newProjectWithRequirements(String name) {
        var submitted = controller.submitNewProject(new RequirementController.NewProjectIdea(name, IDEA));
        assertEquals(Idea.Status.SUBMITTED, submitted.get("status"));
        assertEquals("PENDING", generation(submitted).get("status"));
        generation.run((String) submitted.get("generationId"));
        return controller.getIdea(name, (long) submitted.get("id"));
    }

    @Test void aNewProjectFromAnIdeaGetsOneDraftRequirementPerProposal() {
        String name = "Gym app " + System.nanoTime();

        var idea = newProjectWithRequirements(name);

        assertEquals(Idea.Status.BREAKDOWN_REVIEW, idea.get("status"));
        assertEquals("DRAFTED", generation(idea).get("status"));
        assertEquals(3, rows(idea).size());
        assertEquals(3, controller.list(name, null).size(), "the project's requirements list");
        assertEquals(true, idea.get("canDelete"));
    }

    @Test void requirementsAreNumberedPerProjectFromOne() {
        // another project first, so the table's ids are well past 3
        newProjectWithRequirements("Gym app other " + System.nanoTime());
        String name = "Gym app numbering " + System.nanoTime();

        var first = newProjectWithRequirements(name);
        assertEquals(List.of("REQ-1", "REQ-2", "REQ-3"), codes(first));

        var second = controller.submit(name, new RequirementController.Submit(IDEA + " And cancel them."));
        generation.run((String) second.get("generationId"));
        assertEquals(List.of("REQ-4", "REQ-5", "REQ-6"), codes(controller.getIdea(name, (long) second.get("id"))));
    }

    private static List<Object> codes(Map<String, Object> idea) {
        return rows(idea).stream().map(r -> r.get("requirementId")).toList();
    }

    @Test void aTakenProjectNameIsRefusedWithoutASecondIdea() {
        String name = "Gym app taken " + System.nanoTime();
        controller.submitNewProject(new RequirementController.NewProjectIdea(name, IDEA));

        var error = assertThrows(ResponseStatusException.class,
            () -> controller.submitNewProject(new RequirementController.NewProjectIdea(name, IDEA)));

        assertEquals(409, error.getStatusCode().value());
        assertEquals(1, controller.ideas(name).size());
    }

    @Test void aShortIdeaIsRefusedBeforeTheProjectIsCreated() {
        String name = "Gym app short " + System.nanoTime();

        assertThrows(IllegalArgumentException.class,
            () -> controller.submitNewProject(new RequirementController.NewProjectIdea(name, "too short")));

        assertThrows(Exception.class, () -> getProjectRepository().findProjectByName(name));
    }

    @Test void deletingAnIdeaRemovesItsDraftRequirementsAndGeneration() {
        String name = "Gym app delete " + System.nanoTime();
        var idea = newProjectWithRequirements(name);
        long id = (long) idea.get("id");
        String generationId = (String) idea.get("generationId");

        controller.deleteIdea(name, id, (long) idea.get("version"));

        var missing = assertThrows(ResponseStatusException.class, () -> controller.getIdea(name, id));
        assertEquals(404, missing.getStatusCode().value());
        assertTrue(controller.list(name, null).isEmpty());
        assertTrue(generation.summary(generationId).isEmpty());
    }

    @Test void anIdeaIsKeptOnceAnyRequirementHasLeftDraft() {
        String name = "Gym app reviewed " + System.nanoTime();
        var idea = newProjectWithRequirements(name);
        long id = (long) idea.get("id");
        var user = getUserRepository().findUserByUsername("project");
        new TransactionTemplate(transactions).executeWithoutResult(tx ->
            em.find(UserImpl.class, user.getId()).setWorkflowRole(WorkflowRole.PRODUCT_MANAGER));
        var decisions = rows(idea).stream().map(r -> new RequirementController.Decision(
            (Long) r.get("id"), BreakdownAction.REJECT, null, null, (Long) r.get("version"))).toList();
        var reviewed = controller.reviewBreakdown(name, id, new RequirementController.BreakdownReview(decisions));
        assertEquals(false, reviewed.get("canDelete"));

        assertThrows(IllegalStateException.class,
            () -> controller.deleteIdea(name, id, (long) reviewed.get("version")));
        assertEquals(3, controller.list(name, null).size());
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> generation(Map<String, Object> idea) {
        return (Map<String, Object>) idea.get("generation");
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> rows(Map<String, Object> idea) {
        return (List<Map<String, Object>>) idea.get("derivedRequirements");
    }
}
