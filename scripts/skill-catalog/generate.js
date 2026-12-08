#!/usr/bin/env node
/**
 * Generate a simple skill catalog from SKILL.md frontmatter.
 * Usage: node scripts/skill-catalog/generate.js
 * Output: docs/skill-catalog.md
 */
const fs = require('fs');
const path = require('path');

const skillsDir = path.join(__dirname, '..', '..', 'skills');
const outFile = path.join(__dirname, '..', '..', 'docs', 'skill-catalog.md');

function extractFrontmatter(content) {
  // A UTF-8 BOM (a Windows editor adds one) hides the opening "---" from ^, which silently produced an entry
  // with no name and no description. Strip it before matching.
  const match = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const fm = {};
  for (const line of match[1].split('\n')) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) {
      let val = m[2].trim();
      if (val.startsWith('>') || val === '') {
        // multi-line description handling is simplified
        continue;
      }
      fm[m[1]] = val.replace(/^['"]|['"]$/g, '');
    }
  }
  // crude multi-line description
  const descMatch = match[1].match(/description:\s*>?\s*([\s\S]*?)(?=\n\w+:|$)/);
  if (descMatch) {
    fm.description = descMatch[1].replace(/\n\s*/g, ' ').trim();
  }
  return fm;
}

if (require.main === module) {
  const entries = [];
  for (const dir of fs.readdirSync(skillsDir)) {
    const skillPath = path.join(skillsDir, dir, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;
    const content = fs.readFileSync(skillPath, 'utf8');
    const fm = extractFrontmatter(content);
    entries.push({
      name: fm.name || dir,
      description: (fm.description || '').slice(0, 200),
      path: `skills/${dir}/SKILL.md`
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  let md = `# Skill Catalog\n\nAuto-generated from SKILL.md frontmatter. Do not edit by hand.\n\n| Skill | Description | Path |\n|-------|-------------|------|\n`;
  for (const e of entries) {
    const desc = e.description.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    md += `| ${e.name} | ${desc} | \`${e.path}\` |\n`;
  }
  if (!process.argv.includes('--force') && fs.existsSync(outFile)) {
    const previous = fs.readFileSync(outFile, 'utf8').replace(/\r\n/g, '\n');
    if (previous.replace(/\nGenerated: \d{4}-\d{2}-\d{2}\n$/, '') === md) {
      console.log(`skill-catalog: up-to-date (${entries.length} skills)`);
      process.exit(0);
    }
  }
  md += `\nGenerated: ${new Date().toISOString().slice(0, 10)}\n`;

  fs.writeFileSync(outFile, md);
  console.log(`Wrote ${entries.length} skills to ${outFile}`);
}

// Exported for the regression test: importing the module must not write the catalog.
module.exports = { extractFrontmatter };
