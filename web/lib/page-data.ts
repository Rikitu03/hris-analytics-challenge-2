import { redirect } from 'next/navigation';
import { cache } from 'react';
import { api, ApiError } from './api';

/** True for API, network, timeout and malformed-response errors. Next.js control-flow errors must be rethrown. */
export function isReadFailure(error: unknown) {
  return error instanceof ApiError || error instanceof TypeError || error instanceof DOMException;
}

/** Keep temporary read failures on the current URL so Retry can repeat the same request. */
export async function pageData<T>(path: string): Promise<T | null> {
  try {
    return await api<T>(path);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login?expired=1');
    if (isReadFailure(error)) return null;
    throw error;
  }
}

interface Viewer {
  role: string;
  employee: { firstName: string; lastName: string; employeeNo: string };
}

export const getViewer = cache(() => pageData<Viewer>('/auth/me'));
