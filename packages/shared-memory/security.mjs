/**
 * security.mjs — Shared path-confinement (with symlink/junction realpath check) and frontmatter mutation primitives.
 */
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_RESOLVE_STATUS = new Set(['merged', 'rejected', 'pending-review']);

/**
 * Resolves a user-supplied relative path strictly inside rootDir.
 * Rejects empty values, null bytes, absolute paths, Windows drive prefixes, UNC paths,
 * `..` escapes, and symlink/junction escapes pointing outside realpath(rootDir).
 */
export function resolveWithinRoot(rootDir, userPath) {
  const raw = String(userPath || '').trim();
  if (!raw || raw.includes('\0') || path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || /^[/\\]{2}/.test(raw)) {
    return null;
  }
  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(rootAbs, raw);
  const rel = path.relative(rootAbs, targetAbs);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return null;
  }

  // Symlink / junction escape check against deepest existing ancestor
  if (fs.existsSync(rootAbs)) {
    const rootReal = fs.realpathSync(rootAbs);
    let cursor = targetAbs;
    while (!fs.existsSync(cursor)) {
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    if (fs.existsSync(cursor)) {
      const cursorReal = fs.realpathSync(cursor);
      const realRel = path.relative(rootReal, cursorReal);
      if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
        return null;
      }
    }
  }

  return { abs: targetAbs, rel: rel.replace(/\\/g, '/') };
}

/**
 * Updates or inserts `status: <status>` strictly inside leading YAML frontmatter.
 * Never touches `status:` lines in the markdown body.
 */
export function setFrontmatterStatus(txt, status) {
  const m = txt.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))([\s\S]*)$/);
  if (!m) {
    return `---\nstatus: ${status}\n---\n\n${txt}`;
  }
  const [, open, fm, close, body] = m;
  const nextFm = /^status:.*$/m.test(fm)
    ? fm.replace(/^status:.*$/m, `status: ${status}`)
    : `${fm}\nstatus: ${status}`;
  return `${open}${nextFm}${close}${body}`;
}
