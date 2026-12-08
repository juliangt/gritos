import { useMemo, type ReactNode } from 'react'
import { parseMarkdown, type InlineToken, type MarkdownBlock } from './parse'
import { useT } from '../../i18n/index'
import { showToast } from '../../components/common/toastStore'
import { CopyIcon } from '../../components/common/icons'
import { buttonStyle } from '../../components/common/buttonStyles'

/**
 * Safe Markdown-subset renderer — RF-03 (plan §6.1 XSS suite). Consumes the
 * parser output from parse.ts and returns React nodes only: there is no
 * dangerouslySetInnerHTML anywhere, so raw HTML can never execute. See
 * tests/markdown.test.tsx for the attack suite (<script>, onerror=,
 * javascript: links, attribute/entity escaping).
 */

export interface MarkdownRendererProps {
  text: string
  /** Nicknames (own + present peers) whose @mentions get highlighted. */
  mentions?: readonly string[]
}

/**
 * Audit D14 — the A5 inline hit-area expansion (MessageItem's local
 * precedent): the small glyph button's absolutely-positioned `before`
 * pseudo-element grows the clickable box to ≥40×40 px (12 px on every
 * side) with zero layout impact — the same small-overlap allowance the
 * audit grants the sidebar leave ✕. NO leading `relative` on purpose:
 * this button is itself `absolute` (a positioned element is already the
 * containing block for its pseudo), and Tailwind emits `.relative` after
 * `.absolute`, so the MessageItem twin's leading `relative` would defeat
 * the top-right anchoring.
 */
const CODE_COPY_HIT_AREA = 'before:absolute before:-inset-3 before:content-[""]'

/**
 * Audit D14 — one fenced code block with its copy affordance: a small
 * persistent ghost icon button (the shared CopyIcon, D13's glyph) in the
 * block's top-right corner. The clipboard receives the block's RAW source
 * (`block.code` — the exact string the wire carried), never rendered text,
 * and the shared H2 toast confirms («Copied») or honestly reports a denied
 * clipboard (`common.copyFailed`) — the D13 copy-message /
 * Sidebar/DmHeader pattern. Persistent rather than hover-revealed on
 * purpose: code blocks are rare in a feed (no chrome-noise argument) and
 * touch — where text selection is hardest and hover does not exist — is
 * exactly where copying pays off. The button rides a wrapper around the
 * (horizontally scrolling) `pre` instead of inside it, so a wide block
 * scrolled right cannot carry the button out of view and the `pre`'s
 * content stays pure code (no affordance nested in the reading flow);
 * copying moves no focus, so reading is never disturbed.
 */
function CodeBlock({ code }: { code: string }) {
  // Issue #119 — locale subscription: the accessible name/tooltip and the
  // toast copy resolve through `t` (live snapshot).
  const t = useT()
  const copy = () => {
    void navigator.clipboard
      ?.writeText(code)
      .then(() => {
        showToast({ kind: 'success', message: t('common.copied') })
      })
      .catch(() => {
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }
  return (
    <div className="relative my-1">
      {/* Issue #311: translucent text fill + subtle border stays distinct on
       * both neutral (other) and warm-tinted (own) bubbles across both themes;
       * pr-8 keeps code clear of the top-right copy button. */}
      <pre className="overflow-x-auto rounded-lg border border-text/[0.10] bg-text/[0.06] p-2 pr-8 font-mono text-xs dark:border-text/[0.14] dark:bg-text/[0.09]">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        aria-label={t('chat.copyCode')}
        title={t('chat.copyCode')}
        onClick={copy}
        className={
          buttonStyle('ghost', 'absolute right-1 top-1 px-0.5 text-muted hover:text-text') +
          ` ${CODE_COPY_HIT_AREA}`
        }
      >
        <CopyIcon size={14} />
      </button>
    </div>
  )
}

function renderInlineToken(token: InlineToken, keyPrefix: string): ReactNode {
  switch (token.type) {
    case 'text': {
      // '\n' inside text tokens becomes an explicit line break (RF-03).
      const parts = token.value.split('\n')
      return parts.map((part, index) =>
        index === 0 ? (
          part
        ) : (
          <span key={`${keyPrefix}-br-${index}`}>
            <br />
            {part}
          </span>
        ),
      )
    }
    case 'bold':
      return <strong key={keyPrefix}>{token.value}</strong>
    case 'italic':
      return <em key={keyPrefix}>{token.value}</em>
    case 'code':
      // Issue #311: bubble-adaptive translucent fill + hairline border stays
      // distinct on all four bubble surfaces (light/dark, own/other).
      // Audit C3 — a tiny inline chip is a pill (rounded-full).
      return (
        <code
          key={keyPrefix}
          className="rounded-full border border-text/[0.08] bg-text/[0.06] px-1.5 font-mono text-[0.9em] dark:border-text/[0.12] dark:bg-text/[0.10]"
        >
          {token.value}
        </code>
      )
    case 'link':
      return (
        <a
          key={keyPrefix}
          href={token.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline underline-offset-2"
        >
          {token.text}
        </a>
      )
    case 'mention':
      // Issue #311: accent-bordered pill with light surface fill and dark
      // translucent accent fill preserves >= 4.5:1 --gritos-accent contrast on
      // both own and other bubbles in both themes. Audit C3 — pill, like code.
      return (
        <span
          key={keyPrefix}
          data-mention=""
          className="rounded-full border border-accent/30 bg-surface px-1 font-medium text-accent dark:border-accent/35 dark:bg-accent/[0.15]"
        >
          {token.value}
        </span>
      )
  }
}

function renderBlock(block: MarkdownBlock, blockIndex: number): ReactNode {
  if (block.type === 'codeBlock') {
    // Audit D14 — the copy affordance lives in the CodeBlock component
    // (hooks for the locale + the toast seam); the visual classes and the
    // `my-1` rhythm are unchanged, only relocated onto the wrapper.
    return <CodeBlock key={`block-${blockIndex}`} code={block.code} />
  }
  return (
    <span key={`block-${blockIndex}`}>
      {block.tokens.map((token, tokenIndex) =>
        renderInlineToken(token, `block-${blockIndex}-${tokenIndex}`),
      )}
    </span>
  )
}

export function MarkdownRenderer({ text, mentions = [] }: MarkdownRendererProps) {
  const blocks = useMemo(() => parseMarkdown(text, mentions), [text, mentions])
  return <>{blocks.map((block, index) => renderBlock(block, index))}</>
}
