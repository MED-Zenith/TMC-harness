export interface SetupOptions {
  all?: boolean;
  provider?: string;
  claudeCode?: boolean;
  codex?: boolean;
  antigravity?: boolean;
  generic?: boolean;
  force?: boolean;
  dryRun?: boolean;
}

export interface SetupUninstallOptions {
  force?: boolean;
  dryRun?: boolean;
}

export interface SetupFilePlan {
  path: string;
  action: 'create' | 'update' | 'skip';
  content: string;
}
