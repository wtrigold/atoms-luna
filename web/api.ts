import { getLlmConfig, type LlmConfig } from './lib/llmConfig.ts';
import type { MeInfo, Mode, Project, ProjectSummary, Version, VersionInfo } from '../shared/types.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error || `请求失败（${res.status}）`);
  return data as T;
}

export const api = {
  me: () => request<MeInfo>('GET', '/api/me'),
  listProjects: () => request<ProjectSummary[]>('GET', '/api/projects'),
  createProject: (prompt: string, mode: Mode, race: number) =>
    request<{ id: string }>('POST', '/api/projects', { prompt, mode, race, llm: getLlmConfig() ?? undefined }),
  renameProject: (id: string, title: string) => request<Project>('PATCH', `/api/projects/${id}`, { title }),
  deleteProject: (id: string) => request<{ ok: true }>('DELETE', `/api/projects/${id}`),
  sendMessage: (id: string, content: string, mode: Mode, errors?: string[]) =>
    request<{ ok: true }>('POST', `/api/projects/${id}/messages`, { content, mode, errors, llm: getLlmConfig() ?? undefined }),
  testLlm: (llm: LlmConfig) => request<{ ok: boolean; model?: string; ms?: number; error?: string }>('POST', '/api/llm/test', { llm }),
  stop: (id: string) => request<{ ok: true }>('POST', `/api/projects/${id}/stop`),
  getVersion: (id: string, vid: string) => request<Version>('GET', `/api/projects/${id}/versions/${vid}`),
  restoreVersion: (id: string, vid: string) => request<VersionInfo>('POST', `/api/projects/${id}/versions/${vid}/restore`),
  publish: (id: string) => request<Project>('POST', `/api/projects/${id}/publish`),
  unpublish: (id: string) => request<Project>('DELETE', `/api/projects/${id}/publish`),
  selectCandidate: (id: string, candidateId: string) =>
    request<{ ok: true }>('POST', `/api/projects/${id}/race/select`, { candidateId }),
};

export const previewUrl = (versionId: string) => `/preview/v/${versionId}/`;
export const candidateUrl = (candidateId: string) => `/preview/c/${candidateId}/`;
export const publishedUrl = (slug: string) => `${location.origin}/p/${slug}/`;
