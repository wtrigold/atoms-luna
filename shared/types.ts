// Types shared by the server and the web client.

export type AgentId = 'mike' | 'emma' | 'bob' | 'alex';
export type Mode = 'engineer' | 'team';
export type ProjectStatus = 'idle' | 'running' | 'racing';

export type Files = Record<string, string>;

/** Token usage, summed over one or more model calls. */
export interface TokenUsage {
  /** Prompt tokens at the normal rate (excludes cache reads/writes). */
  input: number;
  output: number;
  /** Prompt tokens served from the provider's prompt cache. */
  cacheRead?: number;
  /** Prompt tokens written to the cache (Anthropic only). */
  cacheWrite?: number;
  /** Number of model calls included. */
  calls?: number;
}

export function addUsage(a: TokenUsage | undefined | null, b: TokenUsage): TokenUsage {
  return {
    input: (a?.input ?? 0) + b.input,
    output: (a?.output ?? 0) + b.output,
    cacheRead: (a?.cacheRead ?? 0) + (b.cacheRead ?? 0),
    cacheWrite: (a?.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    calls: (a?.calls ?? 0) + (b.calls ?? 1),
  };
}

export const totalTokens = (u: TokenUsage | undefined | null): number =>
  u ? u.input + u.output + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0;

export interface Project {
  id: string;
  title: string;
  prompt: string;
  mode: Mode;
  status: ProjectStatus;
  currentVersionId: string | null;
  publishSlug: string | null;
  publishedVersionId: string | null;
  raceId: string | null;
  /** All model calls made for this project, whoever's key paid for them. */
  usage: TokenUsage;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSummary extends Project {
  currentVersionNumber: number | null;
}

export type StepKind =
  | 'note'
  | 'test_app'
  | 'search_files'
  | 'read_file'
  | 'write_file'
  | 'edit_file'
  | 'delete_file'
  | 'validate'
  | 'finish';

export interface Step {
  id: string;
  kind: StepKind;
  label: string;
  path?: string;
  status: 'running' | 'done' | 'error';
  detail?: string;
  lines?: number;
}

export type MessageKind =
  | 'text' // plain user / agent text
  | 'brief' // Mike's task brief
  | 'prd' // Emma's product requirements
  | 'design' // Bob's architecture
  | 'build' // Alex's build turn (steps + version)
  | 'race' // race announcement
  | 'resolve' // user asked to fix runtime errors
  | 'questions' // Mike's clarifying questions (plan mode)
  | 'plan' // Mike's proposed plan awaiting approval (plan mode)
  | 'system'
  | 'error';

/** An element the user picked in the live preview ("select element" editing). */
export interface SelectedElement {
  selector: string;
  label: string;
  text: string;
  html: string;
}

export interface PlanStep {
  title: string;
  detail: string;
}

export interface Plan {
  title: string;
  summary: string;
  steps: PlanStep[];
  status: 'pending' | 'approved' | 'declined' | 'superseded';
}

/** Build = start building now; Plan = Mike clarifies and proposes a plan for approval first. */
export type Intent = 'build' | 'plan';

export interface MessageMeta {
  steps?: Step[];
  versionId?: string;
  versionNumber?: number;
  versionTitle?: string;
  handoff?: AgentId;
  errors?: string[];
  raceId?: string;
  model?: string;
  element?: SelectedElement;
  /** User message sent in plan mode. */
  intent?: Intent;
  questions?: string[];
  plan?: Plan;
  /** User message that approved a plan → id of the plan message. */
  planId?: string;
  /** Tokens used to produce this agent message. */
  usage?: TokenUsage;
  /** The visitor's own API key paid for this message (vs. the platform key). */
  ownKey?: boolean;
}

export interface Message {
  id: string;
  projectId: string;
  role: 'user' | 'agent' | 'system';
  agent: AgentId | null;
  kind: MessageKind;
  content: string;
  meta: MessageMeta;
  status: 'streaming' | 'done' | 'error' | 'stopped';
  createdAt: number;
}

export interface VersionInfo {
  id: string;
  projectId: string;
  number: number;
  title: string;
  summary: string;
  source: 'agent' | 'restore' | 'race';
  messageId: string | null;
  createdAt: number;
  fileCount: number;
}

export interface Version extends VersionInfo {
  files: Files;
}

export interface RaceCandidate {
  id: string;
  raceId: string;
  idx: number;
  label: string;
  direction: string;
  status: 'running' | 'done' | 'error' | 'stopped';
  title: string;
  summary: string;
  error: string | null;
  steps: Step[];
  /** Set when racing models against each other (same brief, different model). */
  model: string | null;
  usage: TokenUsage | null;
}

export type RaceBy = 'direction' | 'model';

export interface Race {
  id: string;
  projectId: string;
  status: 'running' | 'done' | 'selected';
  selectedCandidateId: string | null;
  candidates: RaceCandidate[];
  createdAt: number;
}

export interface LiveState {
  files: Files; // working copy while an agent is writing
  writingPath: string | null;
}

export interface Snapshot {
  project: Project;
  messages: Message[];
  versions: VersionInfo[];
  currentFiles: Files;
  race: Race | null;
  live: LiveState | null;
}

export type StreamEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'project'; project: Project }
  | { type: 'message'; message: Message }
  | { type: 'delta'; messageId: string; text: string }
  | { type: 'version'; version: VersionInfo; files: Files }
  | { type: 'file'; path: string; content: string; done: boolean }
  | { type: 'file_delete'; path: string }
  | { type: 'live_reset'; files: Files }
  | { type: 'live_end' }
  | { type: 'race'; race: Race };

export interface MeInfo {
  visitorId: string;
  credits: { used: number; limit: number };
  provider: { name: string; smartModel: string; fastModel: string };
}

export const AGENTS: Record<AgentId, { name: string; role: string; color: string }> = {
  mike: { name: 'Mike', role: '团队负责人', color: '#7c3aed' },
  emma: { name: 'Emma', role: '产品经理', color: '#db2777' },
  bob: { name: 'Bob', role: '架构师', color: '#d97706' },
  alex: { name: 'Alex', role: '工程师', color: '#2563eb' },
};
