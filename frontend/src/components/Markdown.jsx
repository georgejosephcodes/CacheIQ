// Safe Markdown renderer built purely with React elements (no dangerouslySetInnerHTML).
// Covers paragraphs, headings, lists, fenced code blocks, bold, italic, inline code, and safe http(s) links.

import { Fragment } from 'react';

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/;

function isSafeUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderInline(text, keyPrefix) {
  return text.split(INLINE_RE).filter(Boolean).map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={key}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (linkMatch && isSafeUrl(linkMatch[2])) {
      return (
        <a key={key} href={linkMatch[2]} target="_blank" rel="noopener noreferrer">
          {linkMatch[1]}
        </a>
      );
    }
    return <Fragment key={key}>{part}</Fragment>;
  });
}

export function Markdown({ text = '' }) {
  const blocks = [];
  let list = null;
  let paragraph = null;
  let codeLines = null;
  let codeLang = '';

  const flushCode = () => {
    if (codeLines === null) return;
    const key = `code-${blocks.length}`;
    blocks.push(
      <div className="code-block" key={key}>
        {codeLang ? <span className="code-lang">{codeLang}</span> : null}
        <pre><code>{codeLines.join('\n')}</code></pre>
      </div>
    );
    codeLines = null;
    codeLang = '';
  };

  const flushList = () => {
    if (!list) return;
    const Tag = list.tag;
    const key = `list-${blocks.length}`;
    blocks.push(
      <Tag key={key}>
        {list.items.map((item, i) => (
          <li key={`${key}-${i}`}>{renderInline(item, `${key}-${i}`)}</li>
        ))}
      </Tag>
    );
    list = null;
  };

  const flushParagraph = () => {
    if (!paragraph) return;
    const key = `p-${blocks.length}`;
    blocks.push(<p key={key}>{renderInline(paragraph.join(' '), key)}</p>);
    paragraph = null;
  };

  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      if (codeLines !== null) {
        flushCode();
      } else {
        flushParagraph();
        flushList();
        codeLines = [];
        codeLang = trimmed.slice(3).trim();
      }
      continue;
    }
    if (codeLines !== null) {
      codeLines.push(line);
      continue;
    }

    const itemMatch = line.match(/^\s*(?:([*+-])|\d+[.)])\s+(.*)/);
    const headingMatch = line.match(/^#{1,6}\s+(.*)/);

    if (itemMatch) {
      flushParagraph();
      const tag = itemMatch[1] ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push(itemMatch[2]);
    } else if (headingMatch) {
      flushParagraph();
      flushList();
      const key = `h-${blocks.length}`;
      blocks.push(<h3 key={key}>{renderInline(headingMatch[1], key)}</h3>);
    } else if (!trimmed) {
      flushParagraph();
      flushList();
    } else {
      flushList();
      if (!paragraph) paragraph = [];
      paragraph.push(line);
    }
  }

  flushCode();
  flushParagraph();
  flushList();

  return <div className="prose-answer">{blocks}</div>;
}

