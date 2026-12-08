// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, type RenderResult } from '@testing-library/react'
import { MarkdownRenderer } from '../src/lib/markdown/render'
import { isSafeLinkUrl, parseInline, parseMarkdown } from '../src/lib/markdown/parse'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'

function renderText(text: string, mentions: readonly string[] = []): RenderResult {
  return render(<MarkdownRenderer text={text} mentions={mentions} />)
}

afterEach(cleanup)

describe('markdown subset (RF-03)', () => {
  it('renders the full subset: bold, italic, code, links', () => {
    renderText('**bold** and *italic* and `code` and [link](https://example.org)')
    expect(screen.getByText('bold').closest('strong')).toBeInTheDocument()
    expect(screen.getByText('italic').closest('em')).toBeInTheDocument()
    const code = screen.getByText('code').closest('code')
    expect(code).toBeInTheDocument()
    // Issue #311: inline code uses a bubble-adaptive translucent fill and
    // subtle border so it stays distinct on own and other bubbles in both themes.
    expect(code).toHaveClass(
      'rounded-full',
      'border',
      'border-text/[0.08]',
      'bg-text/[0.06]',
      'px-1.5',
      'dark:border-text/[0.12]',
      'dark:bg-text/[0.10]',
    )
    const link = screen.getByText('link').closest('a')
    expect(link).toHaveAttribute('href', 'https://example.org')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('renders fenced code blocks verbatim, without inline markup', () => {
    renderText('before\n```\n**not bold** and <b>html</b>\n```\nafter')
    const pre = screen.getByText('**not bold** and <b>html</b>').closest('pre')
    expect(pre).toBeInTheDocument()
    // Issue #311: fenced code uses a bubble-adaptive fill + border across both
    // themes and reserves right padding for the top-right copy button.
    expect(pre).toHaveClass(
      'overflow-x-auto',
      'rounded-lg',
      'border',
      'border-text/[0.10]',
      'bg-text/[0.06]',
      'pr-8',
      'dark:border-text/[0.14]',
      'dark:bg-text/[0.09]',
    )
    expect(screen.queryByText('not bold', { selector: 'strong' })).not.toBeInTheDocument()
    expect(screen.getByText('before')).toBeInTheDocument()
    expect(screen.getByText('after')).toBeInTheDocument()
  })

  it('handles an unterminated fence as a code block', () => {
    renderText('```\nnot closed')
    expect(screen.getByText('not closed').closest('pre')).toBeInTheDocument()
  })

  it('keeps line breaks inside a paragraph', () => {
    const { container } = render(<MarkdownRenderer text={'line 1\nline 2'} />)
    expect(container.querySelector('br')).toBeInTheDocument()
    expect(container.textContent).toContain('line 1')
    expect(container.textContent).toContain('line 2')
  })

  it('renders long messages completely (4 KB, the protocol cap)', () => {
    const text = 'word '.repeat(810) // 4050 chars → capped upstream at 4000
    const { container } = render(<MarkdownRenderer text={text.slice(0, 4000)} />)
    expect(container.textContent?.length).toBeGreaterThanOrEqual(3990)
  })
})

describe('markdown XSS suite (plan §6.1, R5)', () => {
  it('renders <script> inert: no element, escaped as literal text', () => {
    const { container } = renderText('<script>alert(1)</script>')
    expect(container.querySelector('script')).toBeNull()
    expect(container.textContent).toBe('<script>alert(1)</script>')
  })

  it('renders <img onerror=…> escaped: no img element', () => {
    const { container } = renderText('<img src=x onerror="alert(1)">')
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">')
  })

  it('never produces a link for javascript: schemes', () => {
    const { container } = renderText('[x](javascript:alert(1))')
    expect(container.querySelector('a')).toBeNull()
    // The whole construct stays visible, inert text.
    expect(container.textContent).toBe('[x](javascript:alert(1))')
  })

  it('restricts link protocols to http/https', () => {
    expect(isSafeLinkUrl('https://ejemplo.org/a?b=1')).toBe(true)
    expect(isSafeLinkUrl('http://ejemplo.org')).toBe(true)
    expect(isSafeLinkUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeLinkUrl('JAVASCRIPT:alert(1)')).toBe(false)
    expect(isSafeLinkUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeLinkUrl('vbscript:msgbox')).toBe(false)
    expect(isSafeLinkUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeLinkUrl('/relative/path')).toBe(false)
    expect(isSafeLinkUrl('')).toBe(false)
    // Rendered result: unsafe links become plain text, safe ones anchors.
    const { container: unsafe } = renderText('[a](data:text/html,hi)')
    expect(unsafe.querySelector('a')).toBeNull()
  })

  it('keeps HTML attributes and entities as literal text', () => {
    const { container } = renderText('usa &lt;b&gt; y <b class="x">negrita html</b>')
    expect(container.querySelector('b')).toBeNull()
    expect(container.textContent).toContain('&lt;b&gt;')
    expect(container.textContent).toContain('<b class="x">negrita html</b>')
  })

  it('does not interpret nested markdown-ish HTML injections', () => {
    const { container } = renderText('**[clica](javascript:alert(1))**')
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('strong')).toBeInTheDocument()
    expect(container.textContent).toContain('[clica](javascript:alert(1))')
  })
})

describe('mentions (RF-03)', () => {
  it('highlights own/peer nicknames case-insensitively', () => {
    const { container } = renderText('hola @Luna-Cauta y @ZORRO-BRAVO', [
      'luna-cauta',
      'zorro-bravo',
    ])
    const highlights = container.querySelectorAll('span[data-mention]')
    expect(highlights).toHaveLength(2)
    expect(highlights[0]?.textContent).toBe('@Luna-Cauta')
    expect(highlights[1]?.textContent).toBe('@ZORRO-BRAVO')
    for (const chip of highlights) {
      expect(chip).toHaveClass(
        'rounded-full',
        'border',
        'border-accent/30',
        'bg-surface',
        'px-1',
        'font-medium',
        'text-accent',
        'dark:border-accent/35',
        'dark:bg-accent/[0.15]',
      )
    }
  })

  it('respects word boundaries: a word char before @ blocks the mention', () => {
    const tokens = parseInline('escribe x@luna-cauta hoy', ['luna-cauta'])
    expect(tokens.every((token) => token.type !== 'mention')).toBe(true)

    const ok = parseInline('write @luna-cauta today', ['luna-cauta'])
    expect(ok.some((token) => token.type === 'mention')).toBe(true)
  })

  it('leaves non-mention @ alone (emails, unknown nicks)', () => {
    const { container } = renderText('write to a@b.com and @nobody', ['b'])
    // a@b.com: 'a' before @ is a word char → never a mention.
    // @nobody: not in the candidates → plain text.
    expect(container.querySelectorAll('span[data-mention]')).toHaveLength(0)
    expect(container.textContent).toContain('a@b.com')
    expect(container.textContent).toContain('@nobody')
  })

  it('parses the mention token only when a candidate matches', () => {
    expect(parseInline('@luna jumps', ['luna'])).toEqual([
      { type: 'mention', value: '@luna' },
      { type: 'text', value: ' jumps' },
    ])
    // Without candidates the same characters stay plain text (split on the
    // same token boundaries).
    expect(parseInline('@luna jumps', [])).toEqual([
      { type: 'text', value: '@luna' },
      { type: 'text', value: ' jumps' },
    ])
  })
})

describe('autolinking bare URLs (audit D8)', () => {
  it('renders a bare http(s) URL in prose as a gated link', () => {
    const { container } = renderText('look at https://example.org/docs now')
    const link = container.querySelector('a')
    expect(link).toBeInTheDocument()
    // Same renderer path as explicit links: styling, rel/target, gated URL.
    expect(link).toHaveAttribute('href', 'https://example.org/docs')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveClass('text-accent')
    expect(link).toHaveTextContent('https://example.org/docs')
    expect(container.textContent).toBe('look at https://example.org/docs now')
  })

  it('keeps sentence punctuation out of the autolinked URL', () => {
    const { container } = renderText('see https://example.org/a?b=1, then rest.')
    const link = container.querySelector('a')
    expect(link).toHaveAttribute('href', 'https://example.org/a?b=1')
    expect(container.textContent).toBe('see https://example.org/a?b=1, then rest.')
    // The trailing comma stays visible as literal text after the anchor.
    expect(container.textContent).toContain(', then rest.')
  })

  it('autolinks a URL adjacent to parens without swallowing them', () => {
    const { container } = renderText('(mirror: https://example.org/x)')
    const link = container.querySelector('a')
    expect(link).toHaveAttribute('href', 'https://example.org/x')
    expect(container.textContent).toBe('(mirror: https://example.org/x)')
  })

  it('keeps a URL inside an inline code span literal', () => {
    const { container } = renderText('config: `https://example.org/api` done')
    expect(container.querySelector('a')).toBeNull()
    const code = screen.getByText('https://example.org/api').closest('code')
    expect(code).toBeInTheDocument()
  })

  it('never autolinks unsafe schemes (javascript:, data:) or gate rejects', () => {
    const { container } = renderText('try javascript:alert(1) or data:text/html,x now')
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toBe('try javascript:alert(1) or data:text/html,x now')
    // Gate rejection path: the pattern matches but isSafeLinkUrl says no
    // (no host) → stays literal text, never an anchor.
    const malformed = renderText('visit https://. or so')
    expect(malformed.container.querySelector('a')).toBeNull()
    expect(malformed.container.textContent).toBe('visit https://. or so')
  })

  it('does not double-process URLs inside explicit [text](url) constructs', () => {
    const { container } = renderText('[label](https://example.org) and https://other.org')
    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAttribute('href', 'https://example.org')
    expect(links[0]).toHaveTextContent('label')
    expect(links[1]).toHaveAttribute('href', 'https://other.org')
  })

  it('splits a text run into text and link tokens', () => {
    expect(parseInline('go https://example.org.')).toEqual([
      { type: 'text', value: 'go ' },
      { type: 'link', text: 'https://example.org', url: 'https://example.org' },
      { type: 'text', value: '.' },
    ])
  })

  it('handles mixed content without cross-contamination', () => {
    const { container } = renderText(
      '**bold** `code` [text](https://a.org) bare https://b.org/x. @luna',
      ['luna'],
    )
    expect(container.querySelector('strong')).toHaveTextContent('bold')
    expect(container.querySelector('code')).toHaveTextContent('code')
    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAttribute('href', 'https://a.org')
    expect(links[1]).toHaveAttribute('href', 'https://b.org/x')
    const highlights = container.querySelectorAll('span[data-mention]')
    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.textContent).toBe('@luna')
    // textContent keeps only rendered content: the explicit link contributes
    // its label, the bare URL its own text (punctuation stays outside).
    expect(container.textContent).toBe('bold code text bare https://b.org/x. @luna')
  })
})

describe('parseMarkdown blocks', () => {
  it('splits fenced blocks from paragraphs', () => {
    const blocks = parseMarkdown('hello\n```\ncode\nlines\n```\nbye')
    expect(blocks).toEqual([
      { type: 'paragraph', tokens: [{ type: 'text', value: 'hello' }] },
      { type: 'codeBlock', code: 'code\nlines' },
      { type: 'paragraph', tokens: [{ type: 'text', value: 'bye' }] },
    ])
  })

  it('keeps unknown syntax as text tokens', () => {
    const tokens = parseInline('1 < 2 && 3 > 2 ~ approx')
    expect(tokens).toEqual([{ type: 'text', value: '1 < 2 && 3 > 2 ~ approx' }])
  })
})

// ---------------------------------------------------------------------------
// Audit D14 — the code block's copy affordance: a persistent ghost icon
// button (the shared CopyIcon, D13's glyph) in the block's top-right corner
// writes the block's RAW source to the clipboard and confirms on the shared
// H2 toast (success «Copied», honest warning on a denied clipboard) — the
// D13 copy-message pattern. Paragraph blocks render no affordance.
// ---------------------------------------------------------------------------

function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
}

describe('code block copy button (audit D14)', () => {
  // The toast store is module-level and keeps the latest payload even with
  // no renderer mounted: clear it so no stale toast leaks between tests.
  beforeEach(() => {
    useToastStore.getState().dismiss()
  })

  afterEach(() => {
    useToastStore.getState().dismiss()
  })

  it('renders one persistent copy button per code block and none for plain prose', () => {
    renderText('```\nfirst block\n```\nmid prose\n```\nsecond block\n```')
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(2)

    // Paragraph-only content: no affordance anywhere.
    const prose = render(<MarkdownRenderer text="just words" />)
    expect(prose.container.querySelectorAll('button')).toHaveLength(0)
  })

  it('copies the block RAW source — not the surrounding prose — and toasts «Copied»', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    render(
      <>
        <MarkdownRenderer text={'before\n```\nconst x = 1\nline two\n```\nafter'} />
        <FeedbackToast />
      </>,
    )

    // A5 inline hit area: the glyph stays small, the clickable box grows
    // (≥40×40 px via the absolutely-positioned before pseudo-element).
    // The button itself is `absolute` (top-right anchor) and must NOT carry
    // the MessageItem twin's leading `relative` — Tailwind emits `.relative`
    // after `.absolute`, so it would defeat the anchoring (computed position
    // would fall back to in-flow).
    const copy = screen.getByRole('button', { name: 'Copy code' })
    expect(copy).toHaveClass('before:-inset-3', 'before:absolute', 'absolute', 'right-1', 'top-1')
    expect(copy).not.toHaveClass('relative')
    fireEvent.click(copy)

    // The RAW block source — never the rendered text, never the prose.
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('const x = 1\nline two')
    const toast = await screen.findByText('Copied')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
  })

  it('a denied clipboard shows the honest warning toast', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubClipboard(writeText)
    render(
      <>
        <MarkdownRenderer text={'```\ncode\n```'} />
        <FeedbackToast />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))

    const toast = await screen.findByText('Copy failed — the browser blocked clipboard access.')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(screen.queryByText('Copied')).not.toBeInTheDocument()
  })

  it('the button rides beside the pre, never inside it (the reading flow stays pure)', () => {
    const { container } = renderText('```\ncode line\n```')

    const pre = screen.getByText('code line').closest('pre')
    expect(pre).toBeInTheDocument()
    // The affordance is a SIBLING of the horizontally scrolling pre — a
    // wide block scrolled right cannot carry it out of view — and the pre
    // nests no button: its content stays pure code, and clicking the copy
    // never selects or disturbs it (clipboard writes move no focus).
    expect(pre!.querySelector('button')).toBeNull()
    expect(container.querySelector('button')).toBe(pre!.nextElementSibling)
    // Layout rhythm and the block's bubble-adaptive visual vocabulary stay intact.
    expect(container.firstElementChild).toHaveClass('relative', 'my-1')
    expect(pre).toHaveClass(
      'border',
      'border-text/[0.10]',
      'bg-text/[0.06]',
      'dark:border-text/[0.14]',
      'dark:bg-text/[0.09]',
      'pr-8',
      'overflow-x-auto',
    )
    // The raw code stays the pre's whole text (the icon button adds none).
    expect(container.textContent).toBe('code line')
  })
})
