#!/usr/bin/env node
'use strict';

/**
 * F7 (#159): docs/changelog.html is generated from CHANGELOG.md so the
 * published page can never drift from the release notes in the repo.
 *
 *   node scripts/generate-changelog.mjs           # (re)write docs/changelog.html
 *   node scripts/generate-changelog.mjs --check   # exit 1 if the page is stale
 *
 * The converter deliberately covers only the Markdown subset CHANGELOG.md
 * uses: `#`/`##`/`###` headings, `-` lists (indentation flattened), `---`
 * rules, paragraphs, and inline **bold**, `code` and [links](url).
 * Monorepo releases use `### API`, `### CLI` and `### Skill` subsections,
 * rendered with an artifact class for consistent presentation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'CHANGELOG.md');
const TARGET = path.join(ROOT, 'docs', 'changelog.html');

function escapeHtml (text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function inline (text) {
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/** Render the CHANGELOG.md subset to an HTML fragment (no page chrome). */
export function changelogBody (markdown) {
  const out = [];
  let list = null;
  let paragraph = [];

  const flushList = () => {
    if (list) {
      out.push('    <ul>', ...list.map((item) => `      <li>${inline(item)}</li>`), '    </ul>');
      list = null;
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`    <p>${inline(paragraph.join(' '))}</p>`);
      paragraph = [];
    }
  };

  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trimEnd();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (heading && heading[1].length === 1) {
      // The `# Changelog` title is supplied by the page template.
      continue;
    } else if (heading) {
      flushList();
      flushParagraph();
      const level = heading[1].length;
      const headingText = heading[2].trim();
      const artifact = level === 3 && ['API', 'CLI', 'Skill'].includes(headingText);
      if (artifact) {
        out.push(`    <h3 class="artifact artifact-${headingText.toLowerCase()}">${inline(headingText)}</h3>`);
      } else {
        out.push(`    <h${level}>${inline(heading[2])}</h${level}>`);
      }
    } else if (item) {
      flushParagraph();
      if (!list) list = [];
      list.push(item[1]);
    } else if (line.trim() === '---') {
      flushList();
      flushParagraph();
      out.push('    <hr />');
    } else if (line.trim() === '') {
      flushList();
      flushParagraph();
    } else if (list) {
      // Wrapped list item continuation line.
      list[list.length - 1] += ` ${line.trim()}`;
    } else {
      paragraph.push(line.trim());
    }
  }
  flushList();
  flushParagraph();
  return out.join('\n');
}

const PAGE_HEAD = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Changelog — PlayPulse</title>
  <meta name="description" content="PlayPulse release notes: what changed in each version, from the AGPL reset back through the MIT releases." />
  <link rel="stylesheet" href="/docs/css/style.css" />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230b3530'/%3E%3Cpolyline points='8,36 22,36 28,20 36,48 42,36 56,36' fill='none' stroke='%2335b08f' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
  <link rel="alternate" type="text/plain" href="/llms.txt" title="PlayPulse agent guide" />
  <link rel="service-desc" type="application/json" href="/openapi.json" title="PlayPulse OpenAPI 3.1 specification" />
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/" aria-label="PlayPulse home"><span class="brand-name">Play<span class="accent">Pulse</span></span><span class="brand-sub">Pulse of apps</span></a>
      <nav aria-label="Primary">
      <a data-nav="product" href="/">Product</a>
      <a data-nav="business" href="/docs/business.html">Business</a>
      <a data-nav="developers" href="/docs/developers.html">Developers</a>
      <a data-nav="pricing" href="/docs/pricing.html">Pricing</a>
      <a data-nav="docs" href="/docs/" class="is-active" aria-current="page">Docs</a>
      </nav>
      <div class="topbar-actions">
        <a href="/api-docs">API reference</a>
        <a class="btn btn-primary btn-small" href="/auth/login">Sign up free</a>
      </div>
    </div>
    <div class="subnav"><div class="subnav-inner" role="navigation" aria-label="Section">
        <a href="/docs/">All documentation</a>
        <a href="/docs/deployment.html">Deployment</a>
        <a href="/docs/roadmap.html">Roadmap</a>
        <a href="/docs/changelog.html" class="is-active" aria-current="page">Changelog</a>
        <a href="/docs/privacy.html">Privacy</a>
        <a href="/docs/terms.html">Terms</a>
      </div></div>
  </header>

  <main>
    <h1>Changelog</h1>
    <p class="lead">
      What changed in each PlayPulse release. This page is generated from
      <a href="https://github.com/srikanthlogic/PlayPulse/blob/main/CHANGELOG.md"><code>CHANGELOG.md</code></a>
      in the repository — edit that file, not this page.
    </p>
    <h2>Versioning &amp; deprecation policy</h2>
    <p>
      The <code>/v2/</code> API follows SemVer: additive changes ship in minor
      releases; only breaking changes bump the major version.
      The frozen <code>/api/</code> v1 surface serves legacy shapes with
      <code>Deprecation: true</code> and a <code>Sunset</code> header
      (currently <strong>16 Aug 2027</strong>) until its announced removal —
      no new features land there. New integrations should use <code>/v2/</code>.
    </p>
`;

const PAGE_FOOT = `
  </main>

  <footer class="site-footer">
    <div class="footer-inner">
      <div class="footer-cols">
        <div>
          <h3>Product</h3>
          <ul>
            <li><a href="/">What it does</a></li>
            <li><a href="/docs/business.html">For business</a></li>
            <li><a href="/docs/pricing.html">Pricing</a></li>
            <li><a href="/docs/demo.html">Demo showcase</a></li>
            <li><a href="/auth/login">Sign up free</a></li>
          </ul>
        </div>
        <div>
          <h3>Developers</h3>
          <ul>
            <li><a href="/docs/developers.html">Developer guide</a></li>
            <li><a href="/docs/endpoints.html">Endpoints</a></li>
            <li><a href="/docs/graphql.html">GraphQL</a></li>
            <li><a href="/api-docs">API reference</a></li>
            <li><a href="/llms.txt">llms.txt</a></li>
          </ul>
        </div>
        <div>
          <h3>Documentation</h3>
          <ul>
            <li><a href="/docs/">All documentation</a></li>
            <li><a href="/docs/deployment.html">Deployment</a></li>
            <li><a href="/docs/roadmap.html">Roadmap</a></li>
            <li><a href="/docs/changelog.html" aria-current="page">Changelog</a></li>
            <li><a href="/dashboard">Dashboard</a></li>
          </ul>
        </div>
        <div>
          <h3>Legal</h3>
          <ul>
            <li><a href="/docs/terms.html">Terms of Service</a></li>
            <li><a href="/docs/privacy.html">Privacy Policy</a></li>
          </ul>
        </div>
      </div>
      <div class="footer-base">
        <p>PlayPulse &mdash; Pulse of apps. Google Play reviews, ratings, listings and change history as an API.</p>
        <p>Independent project; not affiliated with Google. <a href="https://github.com/srikanthlogic/PlayPulse">github.com/srikanthlogic/PlayPulse</a></p>
      </div>
    </div>
  </footer>
  <script src="/docs/js/main.js"></script>
</body>
</html>
`;

/** Full page HTML for the given CHANGELOG.md contents. */
export function buildChangelogPage (markdown) {
  return `${PAGE_HEAD}\n${changelogBody(markdown)}\n${PAGE_FOOT}`;
}

function main () {
  const html = buildChangelogPage(fs.readFileSync(SOURCE, 'utf8'));
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : '';
    if (current !== html) {
      console.error('docs/changelog.html is stale — run: node scripts/generate-changelog.mjs');
      process.exit(1);
    }
    console.log('docs/changelog.html is up to date');
    return;
  }
  fs.writeFileSync(TARGET, html);
  console.log(`wrote ${path.relative(ROOT, TARGET)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
