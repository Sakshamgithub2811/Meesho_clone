import { createElement, useMemo } from 'react';

const elements = new Set([
  'a', 'abbr', 'article', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'div', 'dl',
  'dt', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p',
  'pre', 's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td',
  'th', 'thead', 'tfoot', 'tr', 'u', 'ul',
]);
const discard = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed', 'form', 'svg', 'math']);

function safeCmsUrl(value, protocols) {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value, 'https://example.invalid/');
    return protocols.includes(url.protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

function renderNode(node, key) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;

  const tag = node.localName;
  if (discard.has(tag)) return null;
  const children = Array.from(node.childNodes, (child, index) => renderNode(child, `${key}.${index}`));
  if (!elements.has(tag)) return children;

  const props = { key };
  if (tag === 'a') {
    props.href = safeCmsUrl(node.getAttribute('href'), ['https:', 'http:', 'mailto:', 'tel:']);
    if (node.getAttribute('target') === '_blank') {
      props.target = '_blank';
      props.rel = 'noopener noreferrer';
    }
  }
  if (tag === 'img') {
    props.src = safeCmsUrl(node.getAttribute('src'), ['https:', 'http:']);
    if (!props.src) return null;
    props.alt = node.getAttribute('alt') || '';
    props.loading = 'lazy';
    props.referrerPolicy = 'no-referrer';
  }
  return ['img', 'br', 'hr'].includes(tag) ? createElement(tag, props) : createElement(tag, props, children);
}

export default function CmsContent({ content }) {
  return useMemo(() => {
    if (!content || typeof document === 'undefined') return null;
    const template = document.createElement('template');
    template.innerHTML = content;
    return Array.from(template.content.childNodes, (node, index) => renderNode(node, String(index)));
  }, [content]);
}
