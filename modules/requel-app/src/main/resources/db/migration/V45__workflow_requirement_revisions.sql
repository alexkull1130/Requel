-- History of a workflow requirement's shall statement (RequirementImpl.revisions, an
-- @ElementCollection of ShallTextRevision ordered by revision_index).
CREATE TABLE workflow_requirement_revisions (
 requirement_id bigint NOT NULL,
 revision_index int NOT NULL,
 revision_number int NOT NULL,
 shall_text longtext NOT NULL,
 revised_by varchar(255),
 revised_by_role varchar(255),
 rationale longtext,
 revised_at datetime(6) NOT NULL,
 PRIMARY KEY (requirement_id, revision_index),
 UNIQUE KEY uq_workflow_revision_number (requirement_id, revision_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Existing requirements start their history with their current wording as revision 1, the same
-- thing RequirementImpl does for a row that has no history when it is first revised.
INSERT INTO workflow_requirement_revisions
 (requirement_id, revision_index, revision_number, shall_text, revised_by, revised_by_role, rationale, revised_at)
SELECT id, 0, 1, shall_text, created_by, NULL, NULL, created_at
FROM workflow_requirements;
