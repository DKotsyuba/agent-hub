/** Optional bounded counters for Markdown migration status and evidence. */
export interface MigrationMetadata {
  classification_sections_done?: number;
  classification_total?: number;
  classification_finished?: number;
  classification_eta_seconds?: number;
  rows_total?: number;
  planned_writes?: number;
  write_rate_scope?: 'approved_migration';
  ordinary_live_capacity?: { limit: number; projected: number; reached: boolean };
}

/** Reads an exact nonnegative JSON count, preserving zero and rejecting unsafe integers. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Projects optional resident metrics while retaining compatibility with older snapshots. */
export function migrationMetadata(
  fields: Record<string, unknown>, state: string, sections: number, adds: number, offset: number, rowCount: number, next: number | null,
): MigrationMetadata {
  if (state === 'running') {
    const plannedJobs = count(fields.classification_total);
    const finishedJobs = count(fields.classification_finished);
    const jobs = plannedJobs !== undefined && plannedJobs > 0 && finishedJobs !== undefined && finishedJobs <= plannedJobs
      ? { classification_total: plannedJobs, classification_finished: finishedJobs } : {};
    const done = count(fields.classification_sections_done);
    if (sections === 0 || done === undefined || done > sections) return jobs;
    const eta = count(fields.classification_eta_seconds);
    return {
      ...jobs, classification_sections_done: done,
      ...(done > 0 && done < sections && eta !== undefined && eta > 0 ? { classification_eta_seconds: eta } : {}),
    };
  }
  if (state !== 'ready' && state !== 'applied') return {};
  const writes = count(fields.planned_writes);
  const plan: MigrationMetadata = writes === adds ? {
    planned_writes: writes,
    ...(fields.write_rate_scope === 'approved_migration' ? { write_rate_scope: fields.write_rate_scope } : {}),
  } : {};
  const capacity = fields.ordinary_live_capacity;
  if (capacity && typeof capacity === 'object' && !Array.isArray(capacity)) {
    const { limit, projected, reached } = capacity as Record<string, unknown>;
    const safeLimit = count(limit), safeProjected = count(projected);
    if (safeLimit !== undefined && safeLimit <= 0xffffffff && safeProjected !== undefined && reached === (safeProjected >= safeLimit)) {
      plan.ordinary_live_capacity = { limit: safeLimit, projected: safeProjected, reached };
    }
  }
  const total = count(fields.rows_total);
  if (total === undefined) return plan;
  const end = offset + rowCount;
  if (offset > total) return rowCount === 0 && next === null ? { ...plan, rows_total: total } : plan;
  if (end > total || (end < total ? rowCount === 0 || next !== end : next !== null)) return plan;
  return { ...plan, rows_total: total };
}
