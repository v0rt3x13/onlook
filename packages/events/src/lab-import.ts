export type LabKind = 'template' | 'widget';
export type LabScope = 'mine' | 'public';
export interface LabAccountProject { projectId: number; name?: string }
export interface LabPin { package: string; version: string; digest: string }
export interface LabSource { id: string; name: string; kind: LabKind; ownerProjectId: number; latestRelease?: { version: string; pin?: LabPin } | null }
export interface LabActiveTemplate { pin: LabPin; source?: LabSource }
export interface LabSitePage { path: string; name: string }
export interface LabPage { projects: LabSource[]; next?: number }

export type LabImportCommand =
  | { kind: 'status' | 'connect' | 'cancel' | 'disconnect' | 'copy-sign-in-link' }
  | { kind: 'active-template'; projectId: number }
  | { kind: 'list'; projectId: number; scope: LabScope; sourceKind: LabKind; query: string; page: number }
  | { kind: 'import'; projectId: number; source: LabSource } & (
    { scope: 'mine' } | { scope: 'public'; version?: string } | { scope: 'active'; pin: LabPin; editDraft?: true }
  );

export type LabImportResponse =
  | { kind: 'account'; projects: LabAccountProject[] | null; previewInstalled: boolean }
  | { kind: 'page'; page: LabPage }
  | { kind: 'active-template'; template?: LabActiveTemplate }
  | { kind: 'workspace'; path: string }
  | { kind: 'sign-in-link-copied' }
  | { kind: 'error'; code: 'login' | 'denied' | 'unsupported' | 'previewMissing' | 'unavailable' | 'importFailed'
    | 'versionMissing' | 'libraryUnavailable' | 'projectDataUnavailable' | 'activeChanged' | 'siteUnavailable' };

export type LabDraftCommand = 'status' | 'save';
export type LabDraftResponse =
  | { kind: 'linked'; projectId: number; name: string }
  | { kind: 'unlinked' | 'saved' | 'unchanged' | 'busy' }
  | { kind: 'error'; code: 'login' | 'denied' | 'conflict' | 'libraryChanged' | 'saveFailed' };
