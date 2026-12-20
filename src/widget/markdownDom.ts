/**
 * Issue #438 — the widget's DOM builder and its safe Markdown renderer.
 *
 * SAFETY CONTRACT (RF-03, the SPA renderer's guarantees, DOM flavor): the
 * renderer consumes the PURE parser from `src/lib/markdown/parse.ts` (the
 * exact module the SPA's React renderer rides — same subset, same
 * isSafeLinkUrl gate: http/https absolute URLs only) and emits DOM nodes
 * built exclusively with `createElement`/`createTextNode`. There is no
 * `innerHTML` anywhere in the widget: raw HTML can never become markup,
 * and an unsafe URL can never become an `href` (the belt-and-braces
 * `isSafeLinkUrl` re-check before every anchor — the parser already
 * downgraded those tokens to text).
 */

import { isSafeLinkUrl, parseMarkdown, type InlineToken } from '../lib/markdown/parse'

/**
 * The tiny element builder the widget templates ride. `attrs` values that
 * are plain strings become attributes; `true` sets the attribute to ''
 * (presence); `false`/`null`/`undefined` skip it. Children are appended in
 * order; strings become text nodes (NEVER markup).
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string | number | boolean | null | undefined>> = {},
  children: ReadonlyArray<Node | string> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue
    node.setAttribute(name, value === true ? '' : String(value))
  }
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

/** Renders inline tokens into the given parent (shared by paragraph runs). */
function renderInlineTokens(parent: HTMLElement, tokens: readonly InlineToken[]): void {
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        // '\n' inside text tokens becomes an explicit line break (RF-03).
        token.value.split('\n').forEach((part, index) => {
          if (index > 0) parent.append(document.createElement('br'))
          if (part !== '') parent.append(document.createTextNode(part))
        })
        break
      case 'bold':
        parent.append(el('strong', {}, [token.value]))
        break
      case 'italic':
        parent.append(el('em', {}, [token.value]))
        break
      case 'code':
        parent.append(el('code', {}, [token.value]))
        break
      case 'link': {
        // The parser only emits http/https links; the re-check is the
        // defense-in-depth pass (a future parser regression must degrade
        // to literal text, never to an anchor with a scheme we do not own).
        if (!isSafeLinkUrl(token.url)) {
          parent.append(document.createTextNode(`[${token.text}](${token.url})`))
          break
        }
        parent.append(
          el('a', { href: token.url, target: '_blank', rel: 'noopener noreferrer' }, [token.text]),
        )
        break
      }
      case 'mention':
        parent.append(el('span', { class: 'mention', 'data-mention': '' }, [token.value]))
        break
    }
  }
}

/**
 * Renders one message's text into a `.bubble` div: fenced blocks become
 * `pre > code`, everything else paragraph spans of inline tokens. The
 * returned element is styled by the widget stylesheet; the caller owns
 * where it mounts.
 */
export function renderMarkdownBubble(text: string): HTMLElement {
  const bubble = el('div', { class: 'bubble' })
  for (const block of parseMarkdown(text)) {
    if (block.type === 'codeBlock') {
      bubble.append(el('pre', {}, [el('code', {}, [block.code])]))
      continue
    }
    const paragraph = el('span')
    renderInlineTokens(paragraph, block.tokens)
    bubble.append(paragraph)
  }
  return bubble
}
