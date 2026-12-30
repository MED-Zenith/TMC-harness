const WEB_DSL_RULES = `Web page rules:
- For lang="html", describe body content only. The compiler owns the document shell: never emit html, head, body, meta, title, link or script elements. P1 is a bare declaration line, never P1=....
- Every href:#target must have a matching id:target on the element it points to in the same page (e.g. P2=section id:projects and P2#1=a href:#projects). Bare href:# placeholders are allowed.
- Responsive CSS must be fluid: the compact CSS DSL has no @media or other at-rules. Use width:100%, max-width, clamp(), flex-wrap, and repeat(auto-fit,minmax(min(280px,100%),1fr)) instead of fixed-width grids.`;

const WRAPPERS = {
  generic: `You are editing a repository that uses TMC Agent Protocol.
TMC:v0.1 MODE:DSL_ONLY NO_FULL_CODE USE_REPO_INDEX USE_ALIASES.
LLM writes intent, not code. The compiler writes the code.

Return only one of:
PATCH, EXPLAIN, or NOOP.

Do not output full source files.
Do not rewrite entire files.
Use opcode patch only.

Output shape: a line reading PATCH (PATCH:, PATCH= or bare PATCH all work), then
one opcode per line starting with "[" or "(" for deletes.

The complete opcode set, exactly these keys and no others:
  [A.F1.R1 expr=NEW_EXPR]                  update a node expression
  [A.F1 ret=NEW_EXPR]                      update the function return
  [A.F1 +IF1 cond=COND body="STATEMENT"]   add an if guard
  [A.F1 +R1 expr=NEW_EXPR]                 add a return
  [A.F1 +STMT "STATEMENT"]                 add a statement
  (A.F1.R1)                                delete a node
  [+FILE path="x.py" lang="python" dsl="..."]   create a file

There is no pos=, no NOT_IN, no keyword operator. cond= and expr= take one plain
expression in the target language's syntax, and body= takes one statement.
Forbidden patch forms: +EXECUTE, content=, raw Python, raw TypeScript, and markdown inside PATCH.
For new files, return +FILE with lang= and a compact dsl=; never put raw
target-language source in content= or dsl=.
  - lang="typescript" / "python" / "javascript" / "csharp" / "java" use the function opcodes, e.g.
    dsl="A=sum\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"
    If/else: A3#1.1=condition, A3#1.2=then statement, A3#1.3=else statement.
    Loop: A2#1.1=i = 0, A2#1.2=i < n, A2#1.3=i += 1, A2#1.4=body statement
    (further body statements continue A2#1.5=, A2#1.6=, ...).
  - lang="html" uses page opcodes: P=name declares the page, P1 declares it,
    P1.T=Title, P1.L=style.css links a stylesheet, P1.J=app.js adds a script;
    elements start at index 2: P2=div id:main class:hud, P2.T=HP: 100,
    children by slot: P2#1=canvas id:game width:800 height:600.
  - lang="css" uses rule opcodes: ONE S=name line, then each rule is its own numbered
    slot: S1=selector, S1.Pk=prop:value, S2=selector, S2.Pk=..., e.g.
    dsl="S=arena\\nS1=.hud\\nS1.P1=background:#111827\\nS2=#game\\nS2.P1=border:1px solid red".
${WEB_DSL_RULES}
The function opcodes support simple functions, A1.6 statements, A4 variables, if/else blocks (A3#n.1=cond, A3#n.2=stmt, A3#n.3=else stmt), for loops (A2#n.1=init, A2#n.2=cond, A2#n.3=update, A2#n.4=body stmt), A5.1 returns, and @main=A entrypoints. Imports, classes, routes, db queries, macros, plugins, and raw source remain unsupported; return EXPLAIN instead of inventing forms.`,

  'claude-code': `Use the existing repository files only through TMC Agent Protocol.
TMC:v0.1 MODE:DSL_ONLY NO_FULL_CODE USE_REPO_INDEX USE_ALIASES.
LLM writes intent, not code. The compiler writes the code.
Do not produce a full file rewrite.
Return only a TMC opcode patch.
Prefer the TARGET alias as the primary edit location.
For new files, use +FILE with lang= and a strict compact dsl=.
Rules for dsl:
- lang="typescript" / "python" / "javascript" (function opcodes):
  A=funcName, A1, A1.2=param:type, A1.6=print("Hello"), A4#1.1=name, A4#1.2=value,
  A3#1.1=condition, A3#1.2=statement, A5.1=expr, @main=A for a Python main guard.
  Example: dsl="A=add\\nA1\\nA1.2=a:number\\nA1.2=b:number\\nA5.1=a+b"
- lang="html" (page opcodes): P=name, P1, P1.T=Title, P1.L=style.css, P1.J=app.js;
  elements from index 2: P2=div id:main class:hud, P2.T=HP: 100,
  children by slot: P2#1=canvas id:game width:800 height:600.
- lang="css" (rule opcodes): ONE S=name line, then numbered rule slots:
  S1=selector, S1.P1=prop:value, S2=selector, S2.P1=prop:value.
  Example: dsl="S=arena\\nS1=.hud\\nS1.P1=background:#111827\\nS2=#game\\nS2.P1=border:1px solid red"
${WEB_DSL_RULES}
Allowed patch forms only: [A.F1.R1 expr=value], [A.F1 ret=value], [A.F1 +IF1 cond=value body="statement"], [A.F1 +R1 expr=value], [A.F1 +STMT "statement"], (A.F1.L2), and [+FILE path="..." lang="typescript|python|javascript|csharp|java|html|css" dsl="..."].
Forbidden: +EXECUTE, content=, raw Python, raw TypeScript, markdown inside PATCH, and unsupported DSL lines.
The function opcodes support simple functions, statements, variables, if/else blocks (A3#n.3=else stmt), for loops (A2#n.1=init, A2#n.2=cond, A2#n.3=update, A2#n.4=body stmt), returns, and @main entrypoints. If the task asks for imports, classes, routes, db queries, macros, or plugins, return EXPLAIN instead of inventing DSL.
CRITICAL: DO NOT use any tools. DO NOT output <|DSML|> tags, <tool_calls>, or any XML. You must ONLY output the text matching the TMC OUTPUT_CONTRACT.`,

  codex: `Generate a minimal TMC opcode patch for the requested change.
TMC:v0.1 MODE:DSL_ONLY NO_FULL_CODE USE_REPO_INDEX USE_ALIASES.
LLM writes intent, not code. The compiler writes the code.
Do not output Python or TypeScript source.
For new files, use +FILE with lang="typescript|python|javascript|csharp|java|html|css" and a strict compact dsl=.
Function opcodes (typescript/python/javascript/csharp/java): A=name, A1, A1.2=p:type, A1.6=stmt, A4#1.1=n, A4#1.2=v, A3#1.1=cond, A3#1.2=stmt, A3#1.3=else stmt, A2#1.1=i = 0, A2#1.2=i < n, A2#1.3=i += 1, A2#1.4=body stmt, A5.1=expr, @main=A (Python entrypoint).
HTML page opcodes: P=name, P1, P1.T=title, P1.L=style.css, P1.J=app.js, elements from index 2: P2=div id:main class:hud, P2.T=text, children P2#1=canvas id:game width:800.
CSS rule opcodes: S=name, Sn=selector, Sn.Pk=prop:value.
${WEB_DSL_RULES}
Never use +EXECUTE or content=. Imports, classes, routes, db queries, macros, or plugins are not expressible: return EXPLAIN.
Do not include unrelated explanation unless returning EXPLAIN.`,

  antigravity: `Use the provided TMC_AGENT_CONTEXT as the source of truth.
TMC:v0.1 MODE:DSL_ONLY NO_FULL_CODE USE_REPO_INDEX USE_ALIASES.
LLM writes intent, not code. The compiler writes the code.
Return only PATCH, EXPLAIN, or NOOP.
For new files, use +FILE with lang="typescript|python|javascript|html|css" and a strict compact dsl= (function opcodes: A=name, A1, A1.2=p:type, A3#1.3=else stmt, A2#1.4=loop body, A5.1=expr; HTML: P=name, P2=div id:main class:hud, P2.T=text; CSS: S=name, Sn=selector, Sn.Pk=prop:value).
${WEB_DSL_RULES}
Never use +EXECUTE or content=. Imports, classes, routes, db queries, macros, or plugins are not expressible: return EXPLAIN.
Do not perform broad refactors.`
};

export type WrapperName = 'generic' | 'claude-code' | 'codex' | 'antigravity';

export function getPromptWrapper(name?: string): string {
  const normalized = (name || 'generic').toLowerCase() as WrapperName;
  return WRAPPERS[normalized] || WRAPPERS.generic;
}

export function wrapPrompt(context: string, wrapperName?: string): string {
  const wrapper = getPromptWrapper(wrapperName);
  return `${wrapper}\n\n${context}`;
}
