/**
 * Dynamic Tool & Event Registry Scanner
 *
 * Scans the TypeScript source code of prompt-in-a-box (src/tools/ and src/events/)
 * to extract a complete, canonical catalogue of all granted tools, Zod schemas,
 * permissions, and Chrome event sources.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const KNOWN_ALIASES = {
  run_code: 'code_mode',
  read_page: 'tab_read',
  get_state: 'storage_get',
  set_state: 'storage_set',
  notify: 'notification_show',
  undo_action: 'action_undo',
};

function unwrapExpression(node) {
  let curr = node;
  while (
    curr &&
    (ts.isParenthesizedExpression(curr) ||
      ts.isAsExpression(curr) ||
      ts.isSatisfiesExpression(curr) ||
      ts.isNonNullExpression(curr))
  ) {
    curr = curr.expression;
  }
  return curr;
}

function extractStringLiteral(node, sourceFile) {
  const e = unwrapExpression(node);
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
    return e.text;
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = extractStringLiteral(e.left, sourceFile);
    const right = extractStringLiteral(e.right, sourceFile);
    if (left !== null && right !== null) {
      return left + right;
    }
  }
  if (ts.isTemplateExpression(e)) {
    let text = e.head.text;
    for (const span of e.templateSpans) {
      const inner = extractStringLiteral(span.expression, sourceFile);
      text += inner !== null ? inner : `\${${span.expression.getText(sourceFile)}}`;
      text += span.literal.text;
    }
    return text;
  }
  return null;
}

function getPropertyNameText(name, sourceFile) {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return extractStringLiteral(name.expression, sourceFile);
  }
  return null;
}

function findZodObjectLiteral(node, varInitializers) {
  const e = unwrapExpression(node);
  if (!e) return null;
  if (ts.isIdentifier(e) && varInitializers?.has(e.text)) {
    return findZodObjectLiteral(varInitializers.get(e.text), varInitializers);
  }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
    if (e.expression.name.text === 'object' && e.arguments.length >= 1) {
      const arg0 = unwrapExpression(e.arguments[0]);
      if (arg0 && ts.isObjectLiteralExpression(arg0)) {
        return arg0;
      }
    }
    return findZodObjectLiteral(e.expression.expression, varInitializers);
  }
  return null;
}

function extractToolsFromFile(sourceFile) {
  const varInitializers = new Map();
  const toolDefs = new Map();

  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      varInitializers.set(decl.name.text, decl.initializer);
    }
  }

  for (const [symbolName, rawInit] of varInitializers.entries()) {
    const init = unwrapExpression(rawInit);
    if (!init || !ts.isCallExpression(init)) continue;
    const callee = unwrapExpression(init.expression);
    if (!callee || !ts.isIdentifier(callee) || callee.text !== 'tool') continue;
    if (init.arguments.length === 0) continue;

    const configObj = unwrapExpression(init.arguments[0]);
    if (!configObj || !ts.isObjectLiteralExpression(configObj)) continue;

    let description = 'Granted extension tool.';
    let parameters = 'No parameters';

    for (const prop of configObj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const propName = getPropertyNameText(prop.name, sourceFile);
      if (propName === 'description') {
        const desc = extractStringLiteral(prop.initializer, sourceFile);
        if (desc !== null) {
          description = desc.trim().replace(/\s+/g, ' ');
        }
      } else if (propName === 'inputSchema') {
        const objLit = findZodObjectLiteral(prop.initializer, varInitializers);
        if (objLit) {
          if (objLit.properties.length > 0) {
            const inner = sourceFile.text.slice(objLit.getStart(sourceFile) + 1, objLit.getEnd() - 1);
            parameters = inner
              .trim()
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0)
              .join('\n    ');
          } else {
            parameters = 'No parameters';
          }
        } else {
          parameters = prop.initializer.getText(sourceFile).trim();
        }
      }
    }

    toolDefs.set(symbolName, { description, parameters });
  }

  return toolDefs;
}

/**
 * Scans src/tools/index.ts and individual tool files using the TypeScript
 * Compiler API to extract every real tool, its permission, description, and
 * inputSchema parameters.
 */
export function scanTools(rootDir = process.cwd()) {
  const toolsDir = path.join(rootDir, 'src/tools');
  const indexFile = path.join(toolsDir, 'index.ts');

  if (!fs.existsSync(indexFile)) {
    return [];
  }

  const indexContent = fs.readFileSync(indexFile, 'utf8');
  const indexSf = ts.createSourceFile(indexFile, indexContent, ts.ScriptTarget.Latest, true);

  // 1. Parse import statements to map local symbol names to source filenames + exported symbol names
  const importMap = new Map(); // localSymbol -> { fileName, exportedName }
  // 2. Parse TOOLS_BY_PERMISSION mapping
  const toolsToPermission = new Map(); // toolName -> { permission, symbolName }

  for (const stmt of indexSf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith('./')) continue;
      const relPath = spec.slice(2);
      const fileName = relPath.endsWith('.ts') ? relPath : `${relPath}.ts`;
      const namedBindings = stmt.importClause?.namedBindings;
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const el of namedBindings.elements) {
          if (el.isTypeOnly) continue;
          const localName = el.name.text;
          const exportedName = el.propertyName ? el.propertyName.text : localName;
          importMap.set(localName, { fileName, exportedName });
        }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== 'TOOLS_BY_PERMISSION' || !decl.initializer) {
          continue;
        }
        const mapObj = unwrapExpression(decl.initializer);
        if (!mapObj || !ts.isObjectLiteralExpression(mapObj)) continue;

        for (const permProp of mapObj.properties) {
          if (!ts.isPropertyAssignment(permProp)) continue;
          const perm = getPropertyNameText(permProp.name, indexSf);
          const bucketObj = unwrapExpression(permProp.initializer);
          if (!perm || !bucketObj || !ts.isObjectLiteralExpression(bucketObj)) continue;

          for (const toolProp of bucketObj.properties) {
            let toolName = null;
            let symbolName = null;
            if (ts.isPropertyAssignment(toolProp)) {
              toolName = getPropertyNameText(toolProp.name, indexSf);
              const val = unwrapExpression(toolProp.initializer);
              if (val && ts.isIdentifier(val)) {
                symbolName = val.text;
              }
            } else if (ts.isShorthandPropertyAssignment(toolProp)) {
              toolName = toolProp.name.text;
              symbolName = toolProp.name.text;
            }
            if (toolName && symbolName) {
              toolsToPermission.set(toolName, {
                permission: perm === '__always__' ? 'None (Always available)' : perm,
                symbolName,
              });
            }
          }
        }
      }
    }
  }

  // 3. Cache parsed tool definitions per file
  const parsedFileCache = new Map();
  function getToolDefsForFile(fileName) {
    if (!parsedFileCache.has(fileName)) {
      const fullPath = path.join(toolsDir, fileName);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const sf = ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true);
        parsedFileCache.set(fileName, extractToolsFromFile(sf));
      } else {
        parsedFileCache.set(fileName, new Map());
      }
    }
    return parsedFileCache.get(fileName);
  }

  const results = [];
  const seenCanonical = new Set();

  for (const [toolName, info] of toolsToPermission.entries()) {
    const isAlias = Boolean(KNOWN_ALIASES[toolName]);
    const canonicalName = KNOWN_ALIASES[toolName] || toolName;

    if (isAlias && seenCanonical.has(canonicalName)) {
      continue;
    }

    const importEntry = importMap.get(info.symbolName);
    let description = 'Granted extension tool.';
    let parametersStr = 'No parameters';

    if (importEntry) {
      const defs = getToolDefsForFile(importEntry.fileName);
      const def = defs.get(importEntry.exportedName);
      if (def) {
        description = def.description;
        parametersStr = def.parameters;
      }
    }

    results.push({
      name: canonicalName,
      permission: info.permission,
      description,
      parameters: parametersStr,
      aliases: Object.entries(KNOWN_ALIASES)
        .filter(([, canon]) => canon === canonicalName)
        .map(([alias]) => alias),
    });

    seenCanonical.add(canonicalName);
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Scans src/events/registry.ts using the TypeScript Compiler API to extract
 * all supported event triggers.
 */
export function scanEvents(rootDir = process.cwd()) {
  const registryFile = path.join(rootDir, 'src/events/registry.ts');
  if (!fs.existsSync(registryFile)) {
    return { immediate: [], queued: [] };
  }

  const content = fs.readFileSync(registryFile, 'utf8');
  const sf = ts.createSourceFile(registryFile, content, ts.ScriptTarget.Latest, true);

  const immediate = [];
  const queued = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'source' &&
      node.arguments.length >= 3
    ) {
      const id = extractStringLiteral(node.arguments[0], sf);
      const permArg = unwrapExpression(node.arguments[1]);
      const triggersArg = unwrapExpression(node.arguments[2]);

      if (id !== null && permArg && triggersArg) {
        const permission =
          permArg.kind === ts.SyntaxKind.NullKeyword
            ? 'None (Always on)'
            : extractStringLiteral(permArg, sf) || 'None (Always on)';
        const triggersRun = triggersArg.kind === ts.SyntaxKind.TrueKeyword;

        const entry = { id, permission, triggersRun };
        if (triggersRun) {
          immediate.push(entry);
        } else {
          queued.push(entry);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);

  return { immediate, queued };
}

/**
 * Generates a concise capability summary table for fast intent analysis.
 */
export function generateCompactCapabilitySummary(rootDir = process.cwd()) {
  const tools = scanTools(rootDir);
  const events = scanEvents(rootDir);

  let doc = '# Available Extension Tools & Events Summary\n\n';
  doc += '### Granted Tools by Chrome Permission:\n';
  doc += '| Tool Name | Required Permission | Description |\n';
  doc += '|---|---|---|\n';
  for (const t of tools) {
    const aliasNote = t.aliases.length > 0 ? ` (alias: ${t.aliases.join(', ')})` : '';
    doc += `| \`${t.name}\` | \`${t.permission}\` | ${t.description}${aliasNote} |\n`;
  }

  doc += '\n### Immediate Events (wakes run immediately):\n';
  for (const ev of events.immediate) {
    doc += `- \`${ev.id}\` (permission: \`${ev.permission}\`)\n`;
  }

  doc += '\n### Queued Events (delivered on alarm ticks):\n';
  for (const ev of events.queued) {
    doc += `- \`${ev.id}\` (permission: \`${ev.permission}\`)\n`;
  }

  return doc;
}

/**
 * Generates an authoritative Markdown reference of the extension capabilities.
 */
export function generateCapabilityReference(rootDir = process.cwd(), relevantPermissions = null) {
  const tools = scanTools(rootDir);
  const events = scanEvents(rootDir);

  const permFilter = relevantPermissions
    ? new Set([...relevantPermissions, 'None (Always available)', '__always__'])
    : null;

  let doc = '# Prompt in a Box — Project Capabilities Reference\n\n';
  doc +=
    'Every tool below is mapped to its gating Chrome permission and parameter schema. When writing `prompt.md` and `manifest.json`, you **must only reference these exact tools, events, and parameters**.\n\n';

  doc += '## 1. Tool Registry (Available Tools)\n\n';
  doc += '| Tool Name | Required Chrome Permission | Description |\n';
  doc += '|---|---|---|\n';

  for (const t of tools) {
    const aliasNote = t.aliases.length > 0 ? ` *(aliases: ${t.aliases.map((a) => `\`${a}\``).join(', ')})*` : '';
    doc += `| \`${t.name}\` | \`${t.permission}\` | ${t.description}${aliasNote} |\n`;
  }

  doc += '\n### Detailed Tool Parameter Schemas\n\n';
  for (const t of tools) {
    if (permFilter && !permFilter.has(t.permission)) {
      continue;
    }
    doc += `#### \`${t.name}\`\n`;
    doc += `- **Required Permission**: \`${t.permission}\`\n`;
    doc += `- **Description**: ${t.description}\n`;
    if (t.aliases.length > 0) {
      doc += `- **Supported Aliases**: ${t.aliases.map((a) => `\`${a}\``).join(', ')}\n`;
    }
    doc += `- **Schema**:\n\`\`\`typescript\n${t.parameters}\n\`\`\`\n\n`;
  }

  doc += '## 2. Event Sources Registry\n\n';
  doc += 'The background service worker can subscribe to Chrome events and dispatch them to the agent prompt.\n\n';
  doc += '### Immediate Trigger Events (Wakes the agent run NOW)\n';
  doc += '| Event ID | Required Permission | Description |\n';
  doc += '|---|---|---|\n';
  for (const ev of events.immediate) {
    doc += `| \`${ev.id}\` | \`${ev.permission}\` | Fires immediately when user acts (context menu, notification click, command, omnibox, idle state) |\n`;
  }

  doc += '\n### Queued Ambient Events (Accumulate in queue and deliver on next tick/alarm)\n';
  doc += '| Event ID | Required Permission | Description |\n';
  doc += '|---|---|---|\n';
  for (const ev of events.queued) {
    doc += `| \`${ev.id}\` | \`${ev.permission}\` | Queues and is passed into the prompt as "Events since last run" |\n`;
  }

  doc += `
## 3. Declarative UI Specification (\`\`\`ui\`\`\`)

The extension's popup and sidepanel render dynamic UI views either declaratively from a fenced JSON block in \`prompt.md\` or dynamically via the \`ui_update\` tool.

\`\`\`json
\`\`\`ui
{
  "title": "Clean Extension Title",
  "theme": "glassmorphic", // "default" | "glassmorphic" | "compact"
  "components": [
    { "type": "header", "text": "Section Title" },
    { "type": "text", "text": "Descriptive subtitle or instruction" },
    {
      "type": "metrics",
      "metrics": [
        { "label": "Active Items", "value": "12", "subvalue": "across 2 windows" }
      ]
    },
    { "type": "alert", "intent": "info", "text": "Status notification" }, // "info" | "success" | "warning" | "danger"
    { "type": "input", "id": "search_filter", "text": "Filter query", "placeholder": "Search..." },
    {
      "type": "button",
      "id": "btn_action_now",
      "text": "⚡ Run Action Now",
      "intent": "info",
      "action": "trigger-run", // "trigger-run" | "chrome-api" | "undo-last" | "undo-action"
      "payload": { "command": "execute_task" }
    },
    { "type": "divider" },
    {
      "type": "action-history",
      "id": "recent_actions",
      "text": "Recent Actions",
      "limit": 15,
      "showUndoAll": true,
      "undoAllLabel": "Undo Last Action",
      "emptyText": "No actions recorded yet."
    }
  ]
}
\`\`\`
\`\`\`

## 4. Sandboxed Code Mode (\`code_mode\`) Best Practices

When dealing with batches of items (e.g. checking 20 tabs, filtering bookmarks, grouping multiple tabs), **do not make separate round-trip LLM tool calls**. Instead, call \`code_mode\` with an async script:
1. Use \`Promise.all(tabs.map(async tab => ...))\` for parallel execution.
2. Check \`tab.canScript\` before calling \`tab_read\`. Skip non-scriptable tabs (\`discarded\`, \`chrome://\`, blocked origins) and classify by domain/title.
3. Skip \`tab_read\` for unambiguous domains (YouTube, GitHub, Google Drive/Mail, Figma, Slack, Jira) to save latency.
4. Call \`tab_read({ tabId: tab.id, maxLength: 500 })\` with \`try/catch\` only on ambiguous pages.
5. Return a distilled summary array/object at the end of the script.
6. Reusable routines can be saved via \`saveAs: "routine_name"\` and re-executed via \`scriptName: "routine_name"\`.

## 5. Multi-Window, Etiquette & Reversible Undo Rules

- **Multi-Window Isolation**: Always preserve \`windowId\`. Never group or move tabs across different windows.
- **Respect User Focus**: Never move or disrupt the currently \`active\` tab.
- **Ignore Pinned Tabs**: Never unpin or rearrange tabs where \`pinned === true\`.
- **Preserve Group State**: When adding tabs to an existing group, maintain \`collapsed\` state. Never expand collapsed groups unless they contain the active tab.
- **Action Toast & Undo**: Call \`action_toast({ message, undoLabel: "Undo Action", badgeText: "UNDO", openPopup: true })\` after major operations.
`.trim();

  return doc;
}
