package com.rreganjr.requel.requirements;

import com.rreganjr.platform.command.AuthorizationException;
import com.rreganjr.requel.assistant.ai.IdeaGenerationService;
import com.rreganjr.requel.assistant.ai.IdeaToRequirementsService;
import com.rreganjr.requel.assistant.api.UserRef;
import com.rreganjr.requel.assistant.api.AssistantContext;
import com.rreganjr.requel.assistant.api.AssistantException;
import com.rreganjr.requel.assistant.api.EntityRef;
import com.rreganjr.requel.assistant.ai.IdeaToRequirements;
import com.rreganjr.requel.gateway.CommandGateway;
import com.rreganjr.requel.gateway.GatewayException;
import com.rreganjr.requel.gateway.GatewayRequest;
import com.rreganjr.requel.project.*;
import com.rreganjr.requel.project.Requirement.*;
import com.rreganjr.requel.project.impl.IdeaImpl;
import com.rreganjr.requel.project.impl.RequirementImpl;
import com.rreganjr.requel.project.impl.RequirementImpl.BreakdownAction;
import com.rreganjr.requel.service.auth.CurrentUserResolver;
import com.rreganjr.requel.service.audit.CommandAuditLog;
import com.rreganjr.requel.service.command.IdeaFileText;
import com.rreganjr.requel.user.User;
import com.rreganjr.requel.user.WorkflowRole;
import com.rreganjr.requel.user.impl.SystemAdminUserRole;
import jakarta.persistence.*;
import java.time.Instant;
import java.time.Clock;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.lang.Nullable;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/** Local requirement review API. External generation and Jama operations fail explicitly until configured. */
@RestController
@RequestMapping("/api/requirements")
@Transactional
public class RequirementController {
    private static final Logger log = LoggerFactory.getLogger(RequirementController.class);
    @PersistenceContext private EntityManager em;
    private final ProjectRepository projects;
    private final CurrentUserResolver users;
    private final IdeaGenerationService ideaGenerationService;
    private final CommandGateway gateway;
    private final TransactionOperations transactions;
    private final RequirementAiPreviewService aiPreviews;
    private final IdeaToRequirementsService ideaAi;

    /** Wire review persistence and the separate short-transaction/AI preview boundaries. */
    @Autowired
    public RequirementController(ProjectRepository projects, CurrentUserResolver users,
            @Nullable IdeaGenerationService ideaGenerationService, CommandGateway gateway,
            PlatformTransactionManager transactionManager,
            RequirementAiPreviewService aiPreviews, @Nullable IdeaToRequirementsService ideaAi) {
        this(projects, users, ideaGenerationService, gateway, new TransactionTemplate(transactionManager),
            aiPreviews, ideaAi);
    }

    RequirementController(ProjectRepository projects, CurrentUserResolver users,
            @Nullable IdeaGenerationService ideaGenerationService, CommandGateway gateway,
            TransactionOperations transactions,
            RequirementAiPreviewService aiPreviews, @Nullable IdeaToRequirementsService ideaAi) {
        this.projects = projects;
        this.users = users;
        this.ideaGenerationService = ideaGenerationService;
        this.gateway = gateway;
        this.transactions = transactions;
        this.aiPreviews = aiPreviews;
        this.ideaAi = ideaAi;
    }
    public record Create(Long ideaId, String shallText, String requirementId) { }
    /** An edit of a requirement; a changed shall statement is recorded in its history with the optional rationale. */
    /** A details edit; {@code rationale} explains a changed shall statement and is optional. */
    public record Edit(String shallText, Long version, String requirementId, String rationale) {
        public Edit(String shallText, Long version, String requirementId) { this(shallText, version, requirementId, null); }
    }
    public record Version(Long version) { }
    public record ReviewRequest(Department department, Result result, String comments, Long version) { }
    public record Submit(String sourceText) { }
    public record NewProjectIdea(String projectName, String sourceText) { }
    /** One proposal identified by its database ID and optionally its displayed version. */
    public record Decision(Long requirementId, BreakdownAction action, String revisedText, String feedback, Long version) { }
    /** Complete set of decisions for one idea. */
    public record BreakdownReview(List<Decision> decisions) { }
    /** Feedback and optimistic versions for a nonpersistent AI revision request. */
    public record RevisionPreviewRequest(String feedback, Long expectedIdeaVersion, Long expectedRequirementVersion) { }
    /** Generated wording and the versions it was based on; accepting it is still a local UI action. */
    public record RevisionPreview(String revisedShall, long ideaVersion, long requirementVersion) { }
    /** What a reviewer wants changed, and the requirement version they are looking at. */
    public record RefineRequest(String feedback, Long expectedVersion) { }
    /** Suggested wording and the version it was based on; nothing is saved until the reviewer saves it. */
    public record RefineSuggestion(String revisedShall, long requirementVersion) { }
    private record Caller(Project project, User user) { }

    private Caller caller(String name, String permission, Class<?> type) {
        Project p = projects.findProjectByName(name);
        User u = users.resolve();
        if (permission != null) {
            StakeholderAuthorizationChecker.require(p, u, type, permission);
        } else if (!u.hasRole(SystemAdminUserRole.class)) {
            try {
                if (p.getUserStakeholder(u) == null) throw new AuthorizationException("Not a stakeholder");
            } catch (RuntimeException e) { throw new AuthorizationException("Not a stakeholder of this project"); }
        }
        return new Caller(p, u);
    }
    /**
     * The departments the user may review, decided by their workflow role alone: a product
     * manager approves and reopens but never reviews, even with the system administrator role.
     */
    private static List<Department> allowedReviewDepartments(User user) {
        WorkflowRole role = user.getWorkflowRole();
        if (role == null) return List.of();
        return switch (role) {
            case ANALYST -> List.of(Department.QUALITY);
            case ENGINEER -> List.of(Department.FEASIBILITY);
            case TEST_ENGINEER -> List.of(Department.TESTABILITY);
            case PRODUCT_MANAGER -> List.of();
        };
    }
    private boolean manager(Caller c) { return c.user.getWorkflowRole() == WorkflowRole.PRODUCT_MANAGER; }
    private void requireManager(Caller c) {
        if (!manager(c)) throw new AuthorizationException("Only Product Managers can approve or reopen requirements.");
    }
    private RequirementImpl requirement(Caller c, long id) {
        RequirementImpl r = em.find(RequirementImpl.class, id);
        if (r == null || !r.getProjectId().equals(c.project.getId())) throw missing();
        return r;
    }
    private IdeaImpl idea(Caller c, long id) {
        IdeaImpl i = em.find(IdeaImpl.class, id);
        if (i == null || !i.getProjectId().equals(c.project.getId())) throw missing();
        return i;
    }
    private static ResponseStatusException missing() { return new ResponseStatusException(HttpStatus.NOT_FOUND, "Not found in this project."); }
    private static void version(RequirementImpl r, Long expected) {
        if (expected == null) throw new IllegalArgumentException("Reload " + r.getRequirementCode() + " to get its current version.");
        if (r.getVersion() != expected) throw new ResponseStatusException(HttpStatus.CONFLICT,
            r.getRequirementCode() + " has changed. Review the latest wording before trying again.");
    }
    private void audit(Caller c, String operation, Long id) {
        em.persist(new CommandAuditLog(c.user.getId(), Instant.now(), operation,
            getClass().getName(), c.project.getId(), "{\"entityId\":" + id + "}"));
    }
    private Map<String, Object> view(Caller c, RequirementImpl r) {
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("id", r.getId()); v.put("version", r.getVersion());
        v.put("requirementId", r.getRequirementCode()); v.put("shallText", r.getShallText());
        v.put("status", r.getStatus()); v.put("ideaId", r.getIdea() == null ? null : r.getIdea().getId());
        v.put("ideaName", r.getIdea() == null ? null : "Idea " + r.getIdea().getId()); v.put("jamaItemId", null);
        v.put("createdBy", r.getCreatedBy()); v.put("createdAt", r.getCreatedAt()); v.put("updatedAt", r.getUpdatedAt());
        v.put("allReviewsPassed", r.allReviewsPassed());
        v.put("allowedReviewDepartments", allowedReviewDepartments(c.user));
        v.put("canApproveOrReopen", manager(c));
        v.put("canRefine", ideaAi != null && r.isEditable()
            && RequirementAiPreviewService.isReviewer(c.user.getWorkflowRole())
            && StakeholderAuthorizationChecker.isSatisfied(c.project, c.user, Project.class, "Edit"));
        v.put("isApproved", r.getStatus() == Status.APPROVED || r.getStatus() == Status.PUBLISHED || r.getStatus() == Status.UPLOADED_TO_JAMA);
        v.put("isPublished", r.getStatus() == Status.PUBLISHED);
        v.put("isUploadedToJama", r.getStatus() == Status.UPLOADED_TO_JAMA);
        v.put("reviews", r.getReviews().entrySet().stream().map(e -> {
            var review = e.getValue();
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", r.getId() * 10 + e.getKey().ordinal()); item.put("version", r.getVersion());
            item.put("department", e.getKey()); item.put("result", review.getResult());
            item.put("reviewer", review.getReviewer()); item.put("reviewerRole", review.getReviewerRole());
            item.put("comments", review.getComments()); item.put("reviewedAt", review.getReviewedAt());
            item.put("createdAt", review.getReviewedAt()); item.put("updatedAt", review.getReviewedAt());
            return item;
        }).toList());
        v.put("revisions", r.getShallTextRevisions().stream().map(rev -> {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("revisionNumber", rev.getRevisionNumber()); item.put("shallText", rev.getShallText());
            item.put("revisedBy", rev.getRevisedBy()); item.put("revisedByRole", rev.getRevisedByRole());
            item.put("rationale", rev.getRationale()); item.put("revisedAt", rev.getRevisedAt());
            return item;
        }).toList());
        return v;
    }
    private Map<String, Object> ideaView(Caller c, IdeaImpl i) {
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("id", i.getId()); v.put("version", i.getVersion()); v.put("externalId", null);
        v.put("sourceText", i.getText()); v.put("status", i.getStatus());
        v.put("createdBy", i.getCreatedBy() == null ? null : i.getCreatedBy().getUsername());
        v.put("createdAt", i.getDateCreated());
        v.put("generationId", i.getGenerationId());
        v.put("generation", generation(i));
        v.put("canDelete", deletable(i)
            && StakeholderAuthorizationChecker.isSatisfied(c.project, c.user, Project.class, "Delete"));
        v.put("canReviewBreakdown", i.getStatus() == Idea.Status.BREAKDOWN_REVIEW && manager(c)
            && StakeholderAuthorizationChecker.isSatisfied(c.project, c.user, Project.class, "Edit"));
        v.put("derivedRequirements", i.getDerivedRequirementsInternal().stream()
            .sorted(Comparator.comparing(RequirementImpl::getId)).map(r -> {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", r.getId()); row.put("name", "REQ-" + r.getId()); row.put("type", "Requirement");
                row.put("requirementId", r.getRequirementCode()); row.put("version", r.getVersion());
                row.put("shallText", r.getShallText()); row.put("status", r.getStatus());
                row.put("breakdownAction", r.getBreakdownAction()); row.put("feedback", r.getBreakdownFeedback());
                return row;
            }).toList());
        return v;
    }
    /** The AI generation's state, or null when AI is off or the idea was never linked to one. */
    private Map<String, Object> generation(IdeaImpl i) {
        if (ideaGenerationService == null || i.getGenerationId() == null) return null;
        return ideaGenerationService.summary(i.getGenerationId()).map(g -> {
            Map<String, Object> v = new LinkedHashMap<>();
            v.put("status", g.status()); v.put("error", g.errorSummary()); v.put("retryable", g.retryable());
            return v;
        }).orElse(null);
    }
    /** An idea can be deleted until any of its requirements has moved past draft. */
    private static boolean deletable(IdeaImpl i) {
        return i.getDerivedRequirementsInternal().stream().allMatch(r -> r.getStatus() == Status.DRAFT);
    }
    @GetMapping
    @Transactional(readOnly = true)
    public List<Map<String, Object>> list(@RequestParam String projectName, @RequestParam(required = false) Status status) {
        Caller c = caller(projectName, null, null);
        return em.createQuery("select r from RequirementImpl r where r.projectId = :p order by r.id desc", RequirementImpl.class)
            .setParameter("p", c.project.getId()).getResultList().stream()
            .filter(r -> status == null || r.getStatus() == status).map(r -> view(c, r)).toList();
    }
    @GetMapping("/{id}")
    @Transactional(readOnly = true)
    public Map<String, Object> get(@RequestParam String projectName, @PathVariable long id) {
        Caller c = caller(projectName, null, null);
        return view(c, requirement(c, id));
    }
    @PostMapping
    public Map<String, Object> create(@RequestParam String projectName, @RequestBody Create body) {
        Caller c = caller(projectName, "Edit", Project.class);
        RequirementImpl r = new RequirementImpl(c.project.getId(), body.ideaId == null ? null : idea(c, body.ideaId), body.shallText, c.user.getUsername());
        r.setRequirementCode(body.requirementId == null || body.requirementId.isBlank()
            ? RequirementCodes.code(RequirementCodes.highestNumber(em, c.project.getId()) + 1) : body.requirementId);
        em.persist(r); em.flush(); audit(c, "CreateRequirement", r.getId()); return view(c, r);
    }
    @PutMapping("/{id}")
    public Map<String, Object> edit(@RequestParam String projectName, @PathVariable long id, @RequestBody Edit body) {
        Caller c = caller(projectName, "Edit", Project.class);
        RequirementImpl r = requirement(c, id); version(r, body.version);
        WorkflowRole role = c.user.getWorkflowRole();
        r.saveShallTextVersion(body.shallText, c.user.getUsername(), role == null ? null : role.getDisplayName(), body.rationale);
        r.setRequirementCode(body.requirementId);
        em.flush(); audit(c, "EditRequirement", id); return view(c, r);
    }
    @PostMapping("/{id}/reviews")
    public Map<String, Object> review(@RequestParam String projectName, @PathVariable long id, @RequestBody ReviewRequest body) {
        Caller c = caller(projectName, null, null);
        if (body.department == null) throw new IllegalArgumentException("A department is required.");
        if (!allowedReviewDepartments(c.user).contains(body.department)) {
            throw new AuthorizationException("Your workflow role cannot submit this department review.");
        }
        RequirementImpl r = requirement(c, id); version(r, body.version);
        String reviewerRole = c.user.getWorkflowRole().getDisplayName();
        r.review(body.department, body.result, body.comments, c.user.getUsername(), reviewerRole);
        em.flush(); audit(c, "ReviewRequirement", id); return view(c, r);
    }
    @PostMapping("/{id}/approve")
    public Map<String, Object> approve(@RequestParam String projectName, @PathVariable long id, @RequestBody Version body) {
        Caller c = caller(projectName, null, null); requireManager(c);
        RequirementImpl r = requirement(c, id); version(r, body.version); r.approve();
        em.flush(); audit(c, "ApproveRequirement", id); return view(c, r);
    }
    @PostMapping("/{id}/reopen")
    public Map<String, Object> reopen(@RequestParam String projectName, @PathVariable long id, @RequestBody Version body) {
        Caller c = caller(projectName, null, null); requireManager(c);
        RequirementImpl r = requirement(c, id); version(r, body.version); r.reopen();
        em.flush(); audit(c, "ReopenRequirement", id); return view(c, r);
    }
    @PostMapping("/{id}/upload-to-jama")
    public Map<String, Object> uploadToJama(@RequestParam String projectName, @PathVariable long id, @RequestBody Version body) {
        Caller c = caller(projectName, "Edit", Project.class);
        RequirementImpl r = requirement(c, id); version(r, body.version);
        if (r.getStatus() != Status.APPROVED) throw new IllegalStateException("Only approved requirements can be uploaded to Jama Connect.");
        r.uploadToJama();
        em.flush(); audit(c, "UploadToJama", id); return view(c, r);
    }
    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@RequestParam String projectName, @PathVariable long id, @RequestParam long version) {
        Caller c = caller(projectName, "Delete", Project.class);
        RequirementImpl r = requirement(c, id); version(r, version);
        if (r.getStatus() != Status.DRAFT) throw new IllegalStateException("Only drafts may be deleted.");
        em.remove(r); audit(c, "DeleteRequirement", id);
    }
    @GetMapping("/ideas")
    @Transactional(readOnly = true)
    public List<Map<String, Object>> ideas(@RequestParam String projectName) {
        Caller c = caller(projectName, null, null);
        return em.createQuery("select i from IdeaImpl i where i.projectId = :p order by i.id desc", IdeaImpl.class)
            .setParameter("p", c.project.getId()).getResultList().stream().map(i -> ideaView(c, i)).toList();
    }
    @GetMapping("/ideas/{id}")
    @Transactional(readOnly = true)
    public Map<String, Object> getIdea(@RequestParam String projectName, @PathVariable long id) {
        Caller c = caller(projectName, null, null);
        return ideaView(c, idea(c, id));
    }
    @PostMapping(value = "/ideas", consumes = "application/json")
    public Map<String, Object> submit(@RequestParam String projectName, @RequestBody Submit body) {
        return submit(projectName, body.sourceText, null);
    }
    @PostMapping(value = "/ideas", consumes = "multipart/form-data")
    public Map<String, Object> submitFile(@RequestParam String projectName,
            @RequestParam(defaultValue = "") String sourceText, @RequestParam(required = false) MultipartFile file) {
        return submit(projectName, withFile(sourceText, file), fileName(file));
    }

    /** Create a project from an idea: the project first, then the idea submitted to it. */
    @PostMapping(value = "/ideas/new-project", consumes = "application/json")
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> submitNewProject(@RequestBody NewProjectIdea body) {
        return newProject(body.projectName(), body.sourceText(), null);
    }
    @PostMapping(value = "/ideas/new-project", consumes = "multipart/form-data")
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> submitNewProjectFile(@RequestParam String projectName,
            @RequestParam(defaultValue = "") String sourceText, @RequestParam(required = false) MultipartFile file) {
        return newProject(projectName, withFile(sourceText, file), fileName(file));
    }

    /**
     * Runs outside this class's transaction: the project is created through the command gateway
     * in its own transaction, and a refused command (e.g. the name is taken) must not leave a
     * surrounding one rollback-only. The idea is then submitted in a transaction of its own.
     */
    private Map<String, Object> newProject(String projectName, String text, String filename) {
        String name = projectName == null ? "" : projectName.strip();
        if (name.isEmpty()) throw new IllegalArgumentException("A project name is required.");
        requireIdeaText(text);
        try {
            gateway.execute(new GatewayRequest("EditProject",
                Map.of("name", name, "description", "Created from an idea.")));
        } catch (GatewayException e) {
            throw new ResponseStatusException(gatewayStatus(e), e.getMessage());
        }
        return transactions.execute(status -> submit(name, text, filename));
    }

    private static HttpStatus gatewayStatus(GatewayException e) {
        return switch (e.getKind()) {
            case UNAUTHORIZED -> HttpStatus.FORBIDDEN;
            case INVALID_INPUT, NOT_ALLOWED -> HttpStatus.BAD_REQUEST;
            case NOT_FOUND -> HttpStatus.NOT_FOUND;
            default -> HttpStatus.CONFLICT;
        };
    }
    private static String withFile(String sourceText, MultipartFile file) {
        String typed = sourceText == null ? "" : sourceText;
        return file == null || file.isEmpty() ? typed : typed + "\n\n" + IdeaFileText.read(file);
    }
    private static String fileName(MultipartFile file) {
        return file == null || file.isEmpty() ? null : file.getOriginalFilename();
    }
    private static void requireIdeaText(String text) {
        if (text == null || text.strip().length() < 10) throw new IllegalArgumentException("An idea needs at least 10 characters.");
    }

    /**
     * Save the idea and, when AI is on, queue its generation and link the two in this
     * transaction. The generation runs only after the commit, so the link is in place when
     * {@link IdeaGenerationCallback} looks the idea up to create its requirements.
     */
    private Map<String, Object> submit(String projectName, String text, String filename) {
        Caller c = caller(projectName, "Edit", Project.class);
        requireIdeaText(text);
        IdeaImpl i = new IdeaImpl(c.project.getId(), text.strip(), filename, c.user);
        em.persist(i);
        if (ideaGenerationService != null) {
            var input = new IdeaToRequirementsService.Idea(i.getText(), List.of(), List.of(), List.of());
            var user = new UserRef(c.user.getId(), c.user.getUsername());
            try {
                i.setGenerationId(ideaGenerationService.submit(c.project.getId(), user, input));
            } catch (RuntimeException e) {
                log.warn("Could not queue generation for workflow idea {}", i.getId(), e);
            }
        }
        em.flush();
        audit(c, "SubmitWorkflowIdea", i.getId());
        return ideaView(c, i);
    }

    /** Run the idea's AI generation again after it failed or was skipped. */
    @PostMapping("/ideas/{id}/retry-generation")
    public Map<String, Object> retryGeneration(@RequestParam String projectName, @PathVariable long id) {
        Caller c = caller(projectName, "Edit", Project.class);
        IdeaImpl i = idea(c, id);
        if (ideaGenerationService == null || i.getGenerationId() == null)
            throw new IllegalStateException("AI generation is not available for this idea.");
        if (i.getStatus() != Idea.Status.SUBMITTED)
            throw new IllegalStateException("This idea's requirements have already been generated.");
        try {
            ideaGenerationService.retry(i.getGenerationId());
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("This idea's AI generation no longer exists.");
        }
        audit(c, "RetryIdeaGeneration", id);
        return ideaView(c, i);
    }

    /** Delete an idea, its draft requirements and its AI generation. */
    @DeleteMapping("/ideas/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteIdea(@RequestParam String projectName, @PathVariable long id, @RequestParam long version) {
        Caller c = caller(projectName, "Delete", Project.class);
        IdeaImpl i = idea(c, id);
        if (i.getVersion() != version)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This idea changed. Reload before deleting.");
        if (!deletable(i))
            throw new IllegalStateException("Only an idea whose requirements are all still drafts can be deleted.");
        String generationId = i.getGenerationId();
        em.remove(i); // its requirements go with it (cascade + orphan removal)
        if (generationId != null && ideaGenerationService != null) ideaGenerationService.delete(generationId);
        audit(c, "DeleteWorkflowIdea", id);
    }

    /**
     * Preview a single proposal revision without modifying its text or any review decision.
     * The endpoint suspends ambient transactions; validation happens through a separate bean's
     * short read-only transaction, which finishes before the slow provider call begins.
     */
    @PostMapping("/ideas/{ideaId}/requirements/{requirementId}/ai-preview")
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public RevisionPreview previewRevision(@RequestParam String projectName, @PathVariable long ideaId,
            @PathVariable long requirementId, @RequestBody RevisionPreviewRequest body) {
        if (body == null) throw new IllegalArgumentException("Revision feedback and versions are required.");
        var snapshot = aiPreviews.snapshot(projectName, ideaId, requirementId, body.feedback(),
            body.expectedIdeaVersion(), body.expectedRequirementVersion());
        if (ideaAi == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
            "AI revision is not enabled. Your review is unchanged; you can still edit the wording manually.");
        UserRef user = new UserRef(snapshot.userId(), snapshot.username());
        AssistantContext context = new AssistantContext(UUID.randomUUID(), user, user,
            EntityRef.of("Project", snapshot.projectId()), IdeaToRequirements.TASK_TYPE,
            Locale.ROOT, Clock.systemUTC(), Map.of("ideaId", snapshot.ideaId(),
                "requirementId", snapshot.requirementId()));
        String revised;
        try {
            revised = ideaAi.previewRevision(context, snapshot.ideaText(), snapshot.shallText(), snapshot.feedback());
        } catch (AssistantException e) {
            log.warn("AI revision failed for idea {} requirement {}", ideaId, requirementId, e);
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                "AI revision could not be generated. Your review is unchanged. Try again or edit the wording manually.");
        }
        // Refuse a preview if ownership, permissions, state or versions changed during generation.
        aiPreviews.snapshot(projectName, ideaId, requirementId, body.feedback(),
            body.expectedIdeaVersion(), body.expectedRequirementVersion());
        return new RevisionPreview(revised, snapshot.ideaVersion(), snapshot.requirementVersion());
    }

    /**
     * Suggest new wording for one requirement from a reviewer's feedback, without saving anything.
     * Like the breakdown preview, validation runs in its own short read-only transaction that ends
     * before the slow provider call, and is repeated afterwards so a stale suggestion is refused.
     */
    @PostMapping("/{id}/ai-refine")
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public RefineSuggestion refine(@RequestParam String projectName, @PathVariable long id,
            @RequestBody RefineRequest body) {
        if (body == null) throw new IllegalArgumentException("Refinement feedback and the requirement version are required.");
        var snapshot = aiPreviews.refineSnapshot(projectName, id, body.feedback(), body.expectedVersion());
        if (ideaAi == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
            "AI refinement is not enabled. Nothing was changed; you can still edit the wording yourself.");
        UserRef user = new UserRef(snapshot.userId(), snapshot.username());
        Map<String, Object> attributes = new LinkedHashMap<>();
        attributes.put("requirementId", snapshot.requirementId());
        if (snapshot.ideaId() != null) attributes.put("ideaId", snapshot.ideaId());
        AssistantContext context = new AssistantContext(UUID.randomUUID(), user, user,
            EntityRef.of("Project", snapshot.projectId()), IdeaToRequirements.TASK_TYPE,
            Locale.ROOT, Clock.systemUTC(), Map.copyOf(attributes));
        String revised;
        try {
            revised = ideaAi.previewRevision(context, snapshot.ideaText(), snapshot.shallText(), snapshot.feedback());
        } catch (AssistantException e) {
            log.warn("AI refinement failed for requirement {}", id, e);
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                "AI refinement could not be generated. Nothing was changed. Try again or edit the wording yourself.");
        }
        // Refuse a suggestion if permissions, state or the version changed during generation.
        aiPreviews.refineSnapshot(projectName, id, body.feedback(), body.expectedVersion());
        return new RefineSuggestion(revised, snapshot.requirementVersion());
    }

    /** Apply the PM's decisions and complete the idea in the same transaction as the audit. */
    @PostMapping("/ideas/{id}/breakdown-review")
    public Map<String, Object> reviewBreakdown(@RequestParam String projectName, @PathVariable long id,
            @RequestBody BreakdownReview body) {
        Caller c = caller(projectName, "Edit", Project.class);
        if (!manager(c)) throw new AuthorizationException("Only product managers can review a breakdown.");
        IdeaImpl idea = idea(c, id);
        if (idea.getStatus() != Idea.Status.BREAKDOWN_REVIEW)
            throw new IllegalStateException("This idea is not awaiting breakdown review.");

        Map<Long, Decision> decisions = new HashMap<>();
        if (body == null || body.decisions() == null || body.decisions().isEmpty())
            throw new IllegalArgumentException("Review each proposal before submitting.");
        for (Decision decision : body.decisions()) {
            if (decision == null || decision.requirementId() == null
                    || decisions.putIfAbsent(decision.requirementId(), decision) != null)
                throw new IllegalArgumentException("Provide one decision per requirement.");
        }
        var drafts = idea.getDerivedRequirementsInternal();
        if (drafts.size() != decisions.size()) throw new IllegalArgumentException("Review every proposal for this idea.");
        for (RequirementImpl draft : drafts) {
            Decision decision = decisions.get(draft.getId());
            if (decision == null || !draft.getProjectId().equals(c.project.getId()))
                throw new IllegalArgumentException("The submitted proposals do not match this idea.");
            String code = draft.getRequirementCode();
            if (decision.action() == null)
                throw new IllegalArgumentException("Choose Keep, Reject, or Revise for " + code + ".");
            if (decision.action() == BreakdownAction.REVISE &&
                    (decision.revisedText() == null || decision.revisedText().isBlank()))
                throw new IllegalArgumentException("Enter a revised shall statement for " + code + " before submitting.");
            if (draft.getStatus() != Status.DRAFT)
                throw new IllegalStateException(code + " is no longer a draft. Reload the idea to see its current status.");
            if (decision.version() != null) version(draft, decision.version());
        }
        WorkflowRole role = c.user.getWorkflowRole();
        for (RequirementImpl draft : drafts) {
            Decision decision = decisions.get(draft.getId());
            draft.reviewBreakdown(decision.action(), decision.revisedText(), decision.feedback(),
                c.user.getUsername(), role == null ? null : role.getDisplayName());
        }
        idea.setStatus(Idea.Status.COMPLETE);
        audit(c, "ReviewBreakdown", id);
        em.flush();
        return ideaView(c, idea);
    }
    @PostMapping("/{id}/publish")
    public void publish(@RequestParam String projectName, @PathVariable long id, @RequestBody Version body) {
        Caller c = caller(projectName, "Edit", Project.class);
        RequirementImpl r = requirement(c, id); version(r, body.version);
        if (r.getStatus() != Status.APPROVED) throw new IllegalStateException("Approve this requirement before publishing.");
        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Jama publishing is not configured. Nothing has been published.");
    }
    @GetMapping("/jama/search")
    public void jamaSearch(@RequestParam String projectName) {
        caller(projectName, null, null);
        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Jama search is not configured.");
    }
    @PostMapping({"/{id}/compare", "/comparisons/{id}/resolve"})
    public void unconfigured(@RequestParam String projectName, @PathVariable long id) {
        caller(projectName, "Edit", Project.class);
        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
            "AI comparison is not connected to this workflow yet.");
    }
    @ExceptionHandler(AuthorizationException.class)
    public ResponseEntity<?> forbidden(AuthorizationException e) { return ResponseEntity.status(403).body(Map.of("message", e.getMessage())); }
    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<?> invalid(IllegalArgumentException e) { return ResponseEntity.badRequest().body(Map.of("message", e.getMessage())); }
    @ExceptionHandler(IllegalStateException.class)
    public ResponseEntity<?> conflict(IllegalStateException e) { return ResponseEntity.status(409).body(Map.of("message", e.getMessage())); }
    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<?> status(ResponseStatusException e) {
        return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", Objects.requireNonNullElse(e.getReason(), "Request failed.")));
    }
}
