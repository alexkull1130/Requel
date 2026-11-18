package com.rreganjr.requel.requirements;

import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Hands out a project's requirement codes in sequence: REQ-1, REQ-2, … per project.
 *
 * <p>
 * A requirement used to show {@code REQ-<database id>}, and the id is shared by every project,
 * so a new project's first requirements were numbered from wherever the table had reached. A
 * code is now stored when the requirement is created. Rows saved before that still have no
 * stored code and still show {@code REQ-<id>}; that number is counted as taken, so a new code
 * never repeats one already on screen.
 */
final class RequirementCodes {
    private static final Pattern REQ_CODE = Pattern.compile("REQ-(\\d+)");

    private RequirementCodes() { }

    /** The number after the highest REQ-n in the project; the caller adds 1 per new requirement. */
    static long highestNumber(EntityManager em, Long projectId) {
        List<Object[]> rows = em.createQuery(
                "select r.id, r.requirementCode from RequirementImpl r where r.projectId = :p", Object[].class)
            .setParameter("p", projectId).getResultList();
        long highest = 0;
        for (Object[] row : rows) {
            String code = (String) row[1];
            long number = 0;
            if (code == null) {
                number = (Long) row[0]; // still shown as REQ-<id>
            } else {
                Matcher m = REQ_CODE.matcher(code.strip());
                if (m.matches()) {
                    try { number = Long.parseLong(m.group(1)); } catch (NumberFormatException ignored) { }
                }
            }
            highest = Math.max(highest, number);
        }
        return highest;
    }

    static String code(long number) {
        return "REQ-" + number;
    }
}
