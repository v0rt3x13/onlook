export type LabKind = 'template' | 'widget';
export type LabDemo = 'cafe' | 'restaurant';
export type LabScope = 'mine' | 'public';
export interface LabAccountProject { projectId: number; name?: string }
export interface LabSource { id: string; name: string; kind: LabKind; ownerProjectId: number; latestRelease?: { version: string } | null }
export interface LabPage { projects: LabSource[]; next?: number }

export type LabImportCommand =
  | { kind: 'status' | 'connect' | 'cancel' | 'disconnect' | 'copy-sign-in-link' }
  | { kind: 'list'; projectId: number; scope: LabScope; sourceKind: LabKind; query: string; page: number }
  | { kind: 'import'; projectId: number; source: LabSource } & (
    { scope: 'mine' } | { scope: 'public'; demo: LabDemo; version?: string }
  );

export type LabImportResponse =
  | { kind: 'account'; projects: LabAccountProject[] | null; previewInstalled: boolean }
  | { kind: 'page'; page: LabPage }
  | { kind: 'workspace'; path: string }
  | { kind: 'sign-in-link-copied' }
  | { kind: 'error'; code: 'login' | 'denied' | 'unsupported' | 'previewMissing' | 'unavailable' | 'importFailed'
    | 'versionMissing' | 'libraryUnavailable' | 'projectDataUnavailable' };

export type LabDraftCommand = 'status' | 'save';
export type LabDraftResponse =
  | { kind: 'linked'; projectId: number; name: string }
  | { kind: 'unlinked' | 'saved' | 'unchanged' | 'busy' }
  | { kind: 'error'; code: 'login' | 'denied' | 'conflict' | 'libraryChanged' | 'saveFailed' };
