import { useCallback, useEffect, useState } from 'react';
import {
  ALL_TASK_STATUSES,
  PRIORITY_ORDER,
  type TaskOptionsDto,
} from '../../types/src/index';
import { api } from './api';

/** Built-ins, used until the server answers so nothing renders empty. */
const FALLBACK: TaskOptionsDto = {
  statuses: [...ALL_TASK_STATUSES],
  priorities: [...PRIORITY_ORDER],
  custom: [],
};

/**
 * The team's task vocabulary — built-in statuses and priorities merged with
 * whatever a manager added. Every status dropdown, priority dropdown and
 * kanban column list reads from here, so a new value shows up everywhere at
 * once.
 *
 * Readable by any signed-in user; only supervisors can change it.
 */
export function useTaskOptions() {
  const [options, setOptions] = useState<TaskOptionsDto>(FALLBACK);

  const refresh = useCallback(async () => {
    try {
      setOptions(await api.get<TaskOptionsDto>('/task-options'));
    } catch {
      // Keep the built-ins — a task form is still usable without customs.
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return {
    options,
    setOptions,
    refresh,
    /** Board columns: everything except BUG, which has its own view. */
    boardColumns: options.statuses.filter((s) => s !== 'BUG'),
  };
}
