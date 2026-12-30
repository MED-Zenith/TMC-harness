export type FileKind =
  | "tmc-source"
  | "tmc-patch"
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "html"
  | "css"
  | "python"
  | "go"
  | "csharp"
  | "java"
  | "markdown"
  | "json"
  | "text"
  | "unknown";

export type LanguageKind =
  | "tmc"
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "python"
  | "go"
  | "csharp"
  | "java"
  | "html"
  | "css"
  | "markdown"
  | "json"
  | "text"
  | "unknown";

export type WriteTargetRole =
  | "generated-typescript"
  | "generated-javascript"
  | "generated-html"
  | "generated-css"
  | "generated-python"
  | "generated-go"
  | "generated-csharp"
  | "generated-java"
  | "macro-output"
  | "benchmark-report"
  | "alias-registry"
  | "tmc-source"
  | "tmc-patch"
  | "docs"
  | "generic";

export const ROLE_ALLOWED_KINDS: Record<WriteTargetRole, FileKind[]> = {
  "generated-typescript": ["typescript", "tsx"],
  "generated-javascript": ["javascript", "jsx"],
  "generated-html": ["html"],
  "generated-css": ["css"],
  "generated-python": ["python"],
  "generated-go": ["go"],
  "generated-csharp": ["csharp"],
  "generated-java": ["java"],
  "macro-output": ["typescript", "tsx", "javascript", "jsx", "html", "css", "python", "go", "csharp", "java"],
  "benchmark-report": ["markdown", "json", "text"],
  "alias-registry": ["json"],
  "tmc-source": ["tmc-source"],
  "tmc-patch": ["tmc-patch"],
  "docs": ["markdown"],
  "generic": ["tmc-source", "tmc-patch", "typescript", "tsx", "javascript", "jsx", "html", "css", "python", "go", "csharp", "java", "markdown", "json", "text", "unknown"],
};
