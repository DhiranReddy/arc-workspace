/** Review edits without changing the server's original proposal. */
export const reviewPlan = (proposal) => {
  const assignments = proposal.assignments.map((row) => ({
    ...row,
    ...proposal.edits?.[row.issue_id],
  }));
  const rate = Number(proposal.hours_per_point) || 6;
  const invalid = assignments.some(
    (row) => !row.assignee_id || !Number.isInteger(row.story_points) || row.story_points < 0,
  );
  const workload = proposal.workload.map((base) => {
    const originalPoints = proposal.assignments
      .filter((row) => row.assignee_id === base.member_id)
      .reduce((sum, row) => sum + row.story_points, 0);
    const chosenPoints = assignments
      .filter((row) => row.assignee_id === base.member_id)
      .reduce((sum, row) => sum + (Number(row.story_points) || 0), 0);
    const assignedHours =
      Math.round(((Number(base.existing_hours) || 0) + chosenPoints * rate) * 10) / 10;
    const available = Number(base.available_hours) || 0;
    return {
      ...base,
      assigned_hours: assignedHours,
      assigned_points:
        Math.max(0, (Number(base.assigned_points) || 0) - originalPoints) + chosenPoints,
      utilization_percent: available
        ? (assignedHours / available) * 100
        : assignedHours > 0
          ? 100
          : 0,
      over_capacity: assignedHours > available + 0.01,
      increases_overload:
        assignedHours > available + 0.01 &&
        assignedHours > (base.current_hours ?? base.existing_hours ?? 0) + 0.01,
    };
  });
  return {
    ...proposal,
    assignments,
    workload,
    invalid,
    headroomKept: workload.every(
      (row) =>
        row.assigned_hours <= row.available_hours * (1 - proposal.headroom_percent / 100) + 0.01,
    ),
    needsOverride: workload.some((row) => row.increases_overload),
  };
};
