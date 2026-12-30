/** Shallow single-branch clone into `dir` (used with the GitHub URL or a local file:// fixture). */
export declare function cloneShallowGit(url: string, dir: string, branch: string | null, depth: number): Promise<boolean>;
export interface Candidate {
    id: string;
    kind: 'file' | 'diff';
    source: 'github';
    repo: string;
    repo_url: string;
    stars: number;
    license: string;
    license_spdx: string;
    default_branch: string;
    file_path: string;
    language: string;
    commit_sha: string;
    file_sha?: string;
    content?: string;
    content_hash: string;
    size: number;
    estimated_functions?: string[];
    commit_message?: string;
    parent_sha?: string;
    before_content?: string;
    after_content?: string;
    patch?: string;
    fetched_at: string;
}
export interface LocalRepoMiningOptions {
    repo: string;
    repoUrl: string;
    languages: string[];
    gitDir: string;
    branch: string;
    stars: number;
    license: string;
    perRepoFiles: number;
    commitsPerRepo: number;
    withDiffs: boolean;
    gitCommitCap: number;
    limit: number;
    getTotal: () => number;
    emit: (cand: Candidate) => boolean;
}
/**
 * Mine function files and single-function commit diffs from a local shallow
 * clone without any GitHub API calls. Files come from `git ls-tree -l HEAD`;
 * diffs come from `git log -p`, and before/after blobs from `git show`.
 */
export declare function mineLocalRepo(o: LocalRepoMiningOptions): Promise<{
    files: number;
    diffs: number;
    unsafe: number;
}>;
//# sourceMappingURL=fetch-open-code.d.ts.map