const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

const debounce = (f, wait, immediate) => {
    let timeout
    return (...args) => {
        const later = () => {
            timeout = null
            if (!immediate) f(...args)
        }
        const callNow = immediate && !timeout
        if (timeout) clearTimeout(timeout)
        timeout = setTimeout(later, wait)
        if (callNow) f(...args)
    }
}

const lerp = (min, max, x) => x * (max - min) + min
const easeOutQuad = x => 1 - (1 - x) * (1 - x)
const animate = (a, b, duration, ease, render) => new Promise(resolve => {
    let start
    const step = now => {
        if (document.hidden) {
            render(lerp(a, b, 1))
            return resolve()
        }
        start ??= now
        const fraction = Math.min(1, (now - start) / duration)
        render(lerp(a, b, ease(fraction)))
        if (fraction < 1) requestAnimationFrame(step)
        else resolve()
    }
    if (document.hidden) {
        render(lerp(a, b, 1))
        return resolve()
    }
    requestAnimationFrame(step)
})

// collapsed range doesn't return client rects sometimes (or always?)
// try make get a non-collapsed range or element
const uncollapse = range => {
    if (!range?.collapsed) return range
    const { endOffset, endContainer } = range
    if (endContainer.nodeType === 1) {
        const node = endContainer.childNodes[endOffset]
        if (node?.nodeType === 1) return node
        return endContainer
    }
    if (endOffset + 1 < endContainer.length) range.setEnd(endContainer, endOffset + 1)
    else if (endOffset > 1) range.setStart(endContainer, endOffset - 1)
    else return endContainer.parentNode
    return range
}

const makeRange = (doc, node, start, end = start) => {
    const range = doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    return range
}

// use binary search to find an offset value in a text node
const bisectNode = (doc, node, cb, start = 0, end = node.nodeValue.length) => {
    if (end - start === 1) {
        const result = cb(makeRange(doc, node, start), makeRange(doc, node, end))
        return result < 0 ? start : end
    }
    const mid = Math.floor(start + (end - start) / 2)
    const result = cb(makeRange(doc, node, start, mid), makeRange(doc, node, mid, end))
    return result < 0 ? bisectNode(doc, node, cb, start, mid)
        : result > 0 ? bisectNode(doc, node, cb, mid, end) : mid
}

const { SHOW_ELEMENT, SHOW_TEXT, SHOW_CDATA_SECTION,
    FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter

const filter = SHOW_ELEMENT | SHOW_TEXT | SHOW_CDATA_SECTION

// needed cause there seems to be a bug in `getBoundingClientRect()` in Firefox
// where it fails to include rects that have zero width and non-zero height
// (CSSOM spec says "rectangles [...] of which the height or width is not zero")
// which makes the visible range include an extra space at column boundaries
const getBoundingClientRect = target => {
    let top = Infinity, right = -Infinity, left = Infinity, bottom = -Infinity
    for (const rect of target.getClientRects()) {
        left = Math.min(left, rect.left)
        top = Math.min(top, rect.top)
        right = Math.max(right, rect.right)
        bottom = Math.max(bottom, rect.bottom)
    }
    return new DOMRect(left, top, right - left, bottom - top)
}

const getVisibleRange = (doc, start, end, mapRect) => {
    // first get all visible nodes
    const acceptNode = node => {
        const name = node.localName?.toLowerCase()
        // ignore all scripts, styles, and their children
        if (name === 'script' || name === 'style') return FILTER_REJECT
        if (node.nodeType === 1) {
            const { left, right } = mapRect(node.getBoundingClientRect())
            // no need to check child nodes if it's completely out of view
            if (right < start || left > end) return FILTER_REJECT
            // elements must be completely in view to be considered visible
            // because you can't specify offsets for elements
            if (left >= start && right <= end) return FILTER_ACCEPT
            // TODO: it should probably allow elements that do not contain text
            // because they can exceed the whole viewport in both directions
            // especially in scrolled mode
        } else {
            // ignore empty text nodes
            if (!node.nodeValue?.trim()) return FILTER_SKIP
            // create range to get rect
            const range = doc.createRange()
            range.selectNodeContents(node)
            const { left, right } = mapRect(range.getBoundingClientRect())
            // it's visible if any part of it is in view
            if (right >= start && left <= end) return FILTER_ACCEPT
        }
        return FILTER_SKIP
    }
    const walker = doc.createTreeWalker(doc.body, filter, { acceptNode })
    const nodes = []
    for (let node = walker.nextNode(); node; node = walker.nextNode())
        nodes.push(node)

    // we're only interested in the first and last visible nodes
    const from = nodes[0] ?? doc.body
    const to = nodes[nodes.length - 1] ?? from

    // find the offset at which visibility changes
    const startOffset = from.nodeType === 1 ? 0
        : bisectNode(doc, from, (a, b) => {
            const p = mapRect(getBoundingClientRect(a))
            const q = mapRect(getBoundingClientRect(b))
            if (p.right < start && q.left > start) return 0
            return q.left > start ? -1 : 1
        })
    const endOffset = to.nodeType === 1 ? 0
        : bisectNode(doc, to, (a, b) => {
            const p = mapRect(getBoundingClientRect(a))
            const q = mapRect(getBoundingClientRect(b))
            if (p.right < end && q.left > end) return 0
            return q.left > end ? -1 : 1
        })

    const range = doc.createRange()
    range.setStart(from, startOffset)
    range.setEnd(to, endOffset)
    return range
}

const selectionIsBackward = sel => {
    const range = document.createRange()
    range.setStart(sel.anchorNode, sel.anchorOffset)
    range.setEnd(sel.focusNode, sel.focusOffset)
    return range.collapsed
}

const setSelectionTo = (target, collapse) => {
    let range
    if (target.startContainer) range = target.cloneRange()
    else if (target.nodeType) {
        range = document.createRange()
        range.selectNode(target)
    }
    if (range) {
        const sel = range.startContainer.ownerDocument.defaultView.getSelection()
        if (sel) {
            sel.removeAllRanges()
            if (collapse === -1) range.collapse(true)
            else if (collapse === 1) range.collapse()
            sel.addRange(range)
        }
    }
}

const getDirection = doc => {
    const { defaultView } = doc
    const { writingMode, direction } = defaultView.getComputedStyle(doc.body)
    const vertical = writingMode === 'vertical-rl'
        || writingMode === 'vertical-lr'
    const rtl = doc.body.dir === 'rtl'
        || direction === 'rtl'
        || doc.documentElement.dir === 'rtl'
    return { vertical, rtl }
}

const getBackground = doc => {
    const bodyStyle = doc.defaultView.getComputedStyle(doc.body)
    return bodyStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
        && bodyStyle.backgroundImage === 'none'
        ? doc.defaultView.getComputedStyle(doc.documentElement).background
        : bodyStyle.background
}

const makeMarginals = (length, part) => Array.from({ length }, () => {
    const div = document.createElement('div')
    const child = document.createElement('div')
    div.append(child)
    child.setAttribute('part', part)
    return div
})

const setStylesImportant = (el, styles) => {
    const { style } = el
    for (const [k, v] of Object.entries(styles)) style.setProperty(k, v, 'important')
}

class View {
    #observer = new ResizeObserver(() => this.expand())
    #element = document.createElement('div')
    #iframe = document.createElement('iframe')
    #contentRange = document.createRange()
    #overlayer
    #overlayerLayout = null
    #vertical = false
    #rtl = false
    #column = true
    #size
    #layout = {}
    #destroyed = false
    constructor({ container, onExpand }) {
        this.container = container
        this.onExpand = onExpand
        this.#iframe.setAttribute('part', 'filter')
        this.#element.append(this.#iframe)
        Object.assign(this.#element.style, {
            boxSizing: 'content-box',
            position: 'relative',
            overflow: 'hidden',
            flex: '0 0 auto',
            width: '100%', height: '100%',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
        })
        Object.assign(this.#iframe.style, {
            overflow: 'hidden',
            border: '0',
            display: 'none',
            flex: '0 0 auto',
            width: '100%', height: '100%',
        })
        // `allow-scripts` is needed for events because of WebKit bug
        // https://bugs.webkit.org/show_bug.cgi?id=218086
        this.#iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts')
        this.#iframe.setAttribute('scrolling', 'no')
    }
    get element() {
        return this.#element
    }
    get size() {
        return this.#size ?? 0
    }
    get document() {
        return this.#iframe.contentDocument
    }
    async load(src, afterLoad, beforeRender) {
        if (typeof src !== 'string') throw new Error(`${src} is not string`)
        return new Promise(resolve => {
            this.#iframe.addEventListener('load', () => {
                if (this.#destroyed) return resolve()
                const doc = this.document
                if (!doc) return resolve()
                afterLoad?.(doc)

                // it needs to be visible for Firefox to get computed style
                this.#iframe.style.display = 'block'
                const { vertical, rtl } = getDirection(doc)
                const background = getBackground(doc)
                this.#iframe.style.display = 'none'

                this.#vertical = vertical
                this.#rtl = rtl

                this.#contentRange.selectNodeContents(doc.body)
                const layout = beforeRender?.({ vertical, rtl, background })
                this.#iframe.style.display = 'block'
                this.render(layout)
                this.#observer.observe(doc.body)

                // the resize observer above doesn't work in Firefox
                // (see https://bugzilla.mozilla.org/show_bug.cgi?id=1832939)
                // until the bug is fixed we can at least account for font load
                doc.fonts.ready.then(() => {
                    if (!this.#destroyed) this.expand()
                })

                resolve()
            }, { once: true })
            this.#iframe.src = src
        })
    }
    render(layout) {
        if (!layout) return
        this.#column = layout.flow !== 'scrolled'
        this.#layout = layout
        if (this.#column) this.columnize(layout)
        else this.scrolled(layout)
    }
    scrolled({ gap, columnWidth }) {
        const vertical = this.#vertical
        const doc = this.document
        setStylesImportant(doc.documentElement, {
            'box-sizing': 'border-box',
            'padding': vertical ? `${gap}px 0` : `0 ${gap}px`,
            'column-width': 'auto',
            'height': 'auto',
            'width': 'auto',
        })
        setStylesImportant(doc.body, {
            [vertical ? 'max-height' : 'max-width']: `${columnWidth}px`,
            'margin': 'auto',
        })
        this.setImageSize()
        this.expand()
    }
    columnize({ width, height, gap, columnWidth }) {
        const vertical = this.#vertical
        this.#size = vertical ? height : width

        const doc = this.document
        setStylesImportant(doc.documentElement, {
            'box-sizing': 'border-box',
            'column-width': `${Math.trunc(columnWidth)}px`,
            'column-gap': `${gap}px`,
            'column-fill': 'auto',
            'width': `${width}px`,
            'height': `${height}px`,
            'padding': vertical ? `${gap / 2}px 0` : `0 ${gap / 2}px`,
            'overflow': 'hidden',
            // force wrap long words
            'overflow-wrap': 'break-word',
            // reset some potentially problematic props
            'position': 'static', 'border': '0', 'margin': '0',
            'max-height': 'none', 'max-width': 'none',
            'min-height': 'none', 'min-width': 'none',
            // fix glyph clipping in WebKit
            '-webkit-line-box-contain': 'block glyphs replaced',
        })
        setStylesImportant(doc.body, {
            'max-height': 'none',
            'max-width': 'none',
            'margin': '0',
        })
        this.setImageSize()
        this.expand()
    }
    setImageSize() {
        const { width, height, margin } = this.#layout
        const vertical = this.#vertical
        const doc = this.document
        for (const el of doc.body.querySelectorAll('img, svg, video')) {
            // preserve max size if they are already set
            const { maxHeight, maxWidth } = doc.defaultView.getComputedStyle(el)
            setStylesImportant(el, {
                'max-height': vertical
                    ? (maxHeight !== 'none' && maxHeight !== '0px' ? maxHeight : '100%')
                    : `${height - margin * 2}px`,
                'max-width': vertical
                    ? `${width - margin * 2}px`
                    : (maxWidth !== 'none' && maxWidth !== '0px' ? maxWidth : '100%'),
                'object-fit': 'contain',
                'page-break-inside': 'avoid',
                'break-inside': 'avoid',
                'box-sizing': 'border-box',
            })
        }
    }
    expand() {
        if (this.#destroyed) return
        const { documentElement } = this.document ?? {}
        if (!documentElement) return
        if (this.#column) {
            const side = this.#vertical ? 'height' : 'width'
            const otherSide = this.#vertical ? 'width' : 'height'
            const contentRect = this.#contentRange.getBoundingClientRect()
            const rootRect = documentElement.getBoundingClientRect()
            // offset caused by column break at the start of the page
            // which seem to be supported only by WebKit and only for horizontal writing
            const contentStart = this.#vertical ? 0
                : this.#rtl ? rootRect.right - contentRect.right : contentRect.left - rootRect.left
            const contentSize = contentStart + contentRect[side]
            const pageCount = Math.max(1, Math.ceil(contentSize / this.#size))
            const expandedSize = pageCount * this.#size
            this.#element.style.padding = '0'
            this.#iframe.style[side] = `${expandedSize}px`
            this.#element.style[side] = `${expandedSize + this.#size * 2}px`
            this.#iframe.style[otherSide] = '100%'
            this.#element.style[otherSide] = '100%'
            documentElement.style.setProperty(side, `${this.#size}px`, 'important')
            const win = this.#iframe.contentWindow
            if (win && (win.scrollX !== 0 || win.scrollY !== 0)) win.scrollTo(0, 0)
            this.#overlayerLayout = {
                margin: '0',
                left: this.#vertical ? '0' : `${this.#size}px`,
                top: this.#vertical ? `${this.#size}px` : '0',
                width: this.#vertical ? '100%' : `${expandedSize}px`,
                height: this.#vertical ? `${expandedSize}px` : '100%',
            }
            if (this.#overlayer) {
                this.#applyOverlayerLayout()
                this.#overlayer.redraw()
            }
        } else {
            const side = this.#vertical ? 'width' : 'height'
            const otherSide = this.#vertical ? 'height' : 'width'
            const contentSize = documentElement.getBoundingClientRect()[side]
            const expandedSize = contentSize
            const { margin } = this.#layout
            const padding = this.#vertical ? `0 ${margin}px` : `${margin}px 0`
            this.#element.style.padding = padding
            this.#iframe.style[side] = `${expandedSize}px`
            this.#element.style[side] = `${expandedSize}px`
            this.#iframe.style[otherSide] = '100%'
            this.#element.style[otherSide] = '100%'
            this.#overlayerLayout = {
                margin: padding,
                left: '0',
                top: '0',
                width: this.#vertical ? `${expandedSize}px` : '100%',
                height: this.#vertical ? '100%' : `${expandedSize}px`,
            }
            if (this.#overlayer) {
                this.#applyOverlayerLayout()
                this.#overlayer.redraw()
            }
        }
        this.onExpand()
    }
    #applyOverlayerLayout() {
        if (!this.#overlayer || !this.#overlayerLayout) return
        const { margin, left, top, width, height } = this.#overlayerLayout
        const { style } = this.#overlayer.element
        style.margin = margin
        style.left = left
        style.top = top
        style.width = width
        style.height = height
    }
    set overlayer(overlayer) {
        this.#overlayer = overlayer
        this.#element.append(overlayer.element)
        this.#applyOverlayerLayout()
    }
    get overlayer() {
        return this.#overlayer
    }
    destroy() {
        this.#destroyed = true
        this.#observer.disconnect()
    }
}

// NOTE: everything here assumes the so-called "negative scroll type" for RTL
export class Paginator extends HTMLElement {
    static observedAttributes = [
        'flow', 'gap', 'margin',
        'max-inline-size', 'max-block-size', 'max-column-count', 'max-column-count-portrait',
    ]
    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => this.render())
    #top
    #background
    #container
    #header
    #footer
    #view
    #views = [] // ordered [{ index, view, size, ready }] for continuous scrolled flow
    #scrolledEpoch = 0
    #scrolledBuffering = false
    #scrolledBufferDirty = false
    #shouldReanchorScrolled = false
    #isBatchRendering = false
    #displayDepth = 0
    #lastProgrammaticScroll = null
    #lastPaginatedScroll = null
    #paginatedAnimating = false
    #scrollRelocateTimer = 0
    #scrollRaf = 0
    #prevContainerStart = 0
    #vertical = false
    #rtl = false
    #margin = 0
    #index = -1
    #anchor = 0 // anchor view to a fraction (0-1), Range, or Element
    #justAnchored = false
    #locked = false // while true, prevent any further navigation
    #styles
    #styleMap = new WeakMap()
    #mediaQuery = matchMedia('(prefers-color-scheme: dark)')
    #mediaQueryListener
    #scrollBounds
    #touchState
    #touchScrolled
    #lastVisibleRange
    #appleTurnNodes = []
    #appleTurnToken = 0
    #swipe = null
    #swipeToken = 0
    #suppressRelocate = false
    #parkedViews = []
    #windowBlurListener
    #visibilityChangeListener
    constructor() {
        super()
        this.#root.innerHTML = `<style>
        :host {
            display: block;
            container-type: size;
        }
        :host, #top {
            box-sizing: border-box;
            position: relative;
            overflow: hidden;
            width: 100%;
            height: 100%;
        }
        #top {
            --_gap: 7%;
            --_margin: 48px;
            --_max-inline-size: 720px;
            --_max-block-size: 1440px;
            --_max-column-count: 2;
            --_max-column-count-portrait: 1;
            --_max-column-count-spread: var(--_max-column-count);
            --_half-gap: calc(var(--_gap) / 2);
            --_max-width: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
            --_max-height: var(--_max-block-size);
            display: grid;
            grid-template-columns:
                minmax(var(--_half-gap), 1fr)
                var(--_half-gap)
                minmax(0, calc(var(--_max-width) - var(--_gap)))
                var(--_half-gap)
                minmax(var(--_half-gap), 1fr);
            grid-template-rows:
                minmax(var(--_margin), 1fr)
                minmax(0, var(--_max-height))
                minmax(var(--_margin), 1fr);
            &.vertical {
                --_max-column-count-spread: var(--_max-column-count-portrait);
                --_max-width: var(--_max-block-size);
                --_max-height: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
            }
            @container (orientation: portrait) {
                & {
                    --_max-column-count-spread: var(--_max-column-count-portrait);
                }
                &.vertical {
                    --_max-column-count-spread: var(--_max-column-count);
                }
            }
        }
        #background {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
        }
        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            overflow: hidden;
            position: relative;
        }
        :host([flow="scrolled"]) #container {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
            overflow: auto;
            overflow-anchor: none;
        }
        :host([flow="scrolled"]) #top.vertical #container {
            display: flex;
            flex-direction: row;
        }
        #header {
            grid-column: 3 / 4;
            grid-row: 1;
        }
        #footer {
            grid-column: 3 / 4;
            grid-row: 3;
            align-self: end;
        }
        #header, #footer {
            display: grid;
            height: var(--_margin);
        }
        :is(#header, #footer) > * {
            display: flex;
            align-items: center;
            min-width: 0;
        }
        :is(#header, #footer) > * > * {
            width: 100%;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
            text-align: center;
            font-size: .75em;
            opacity: .6;
        }
        </style>
        <div id="top">
            <div id="background" part="filter"></div>
            <div id="header"></div>
            <div id="container"></div>
            <div id="footer"></div>
        </div>
        `

        this.#top = this.#root.getElementById('top')
        this.#background = this.#root.getElementById('background')
        this.#container = this.#root.getElementById('container')
        this.#header = this.#root.getElementById('header')
        this.#footer = this.#root.getElementById('footer')

        this.#observer.observe(this.#container)
        const onScrolledSettle = debounce(() => {
            if (!this.scrolled) return
            if (this.#justAnchored) this.#justAnchored = false
            else {
                this.#syncActiveScrolledEntry()
                this.#afterScroll('scroll')
            }
            this.#pruneScrolledViews()
            this.#ensureScrolledBuffer()
        }, 280)
        this.#container.addEventListener('scroll', () => {
            this.dispatchEvent(new Event('scroll'))
            if (!this.scrolled) {
                this.#snapPaginatedScroll()
                return
            }
            if (!this.#views.length) return

            const raw = this.#container[this.scrollProp]
            const isProgrammatic = this.#lastProgrammaticScroll != null
                && Math.abs(raw - this.#lastProgrammaticScroll) < 1.5
            if (isProgrammatic) {
                this.#lastProgrammaticScroll = null
                return
            }
            this.#lastProgrammaticScroll = null
            this.#shouldReanchorScrolled = false
            this.#justAnchored = false

            const prevIdx = this.#index
            this.#syncActiveScrolledEntry()
            const curStart = this.#containerStart
            this.#prevContainerStart = curStart

            if (!this.#scrollRaf) {
                this.#scrollRaf = requestAnimationFrame(() => {
                    this.#scrollRaf = 0
                    if (this.scrolled) this.#ensureScrolledBuffer()
                })
            }

            if (this.#index !== prevIdx) {
                if (this.#scrollRelocateTimer) {
                    clearTimeout(this.#scrollRelocateTimer)
                    this.#scrollRelocateTimer = 0
                }
                this.#afterScroll('scroll')
            } else if (!this.#scrollRelocateTimer) {
                this.#scrollRelocateTimer = setTimeout(() => {
                    this.#scrollRelocateTimer = 0
                    if (this.scrolled && this.#views.length) {
                        this.#syncActiveScrolledEntry()
                        this.#afterScroll('scroll')
                    }
                }, 140)
            }
            onScrolledSettle()
        })

        const touchMoveOpts = { passive: false }
        const touchStartOpts = { passive: true }
        this.addEventListener('touchstart', this.#onTouchStart.bind(this), touchStartOpts)
        this.addEventListener('touchmove', this.#onTouchMove.bind(this), touchMoveOpts)
        this.addEventListener('touchend', this.#onTouchEnd.bind(this))
        this.addEventListener('touchcancel', this.#onTouchCancel.bind(this))
        this.addEventListener('load', ({ detail: { doc } }) => {
            doc.addEventListener('touchstart', this.#onTouchStart.bind(this), touchStartOpts)
            doc.addEventListener('touchmove', this.#onTouchMove.bind(this), touchMoveOpts)
            doc.addEventListener('touchend', this.#onTouchEnd.bind(this))
            doc.addEventListener('touchcancel', this.#onTouchCancel.bind(this))
        })

        this.addEventListener('relocate', ({ detail }) => {
            if (detail.reason === 'selection') setSelectionTo(this.#anchor, 0)
            else if (detail.reason === 'navigation') {
                if (this.#anchor === 1) setSelectionTo(detail.range, 1)
                else if (typeof this.#anchor === 'number')
                    setSelectionTo(detail.range, -1)
                else setSelectionTo(this.#anchor, -1)
            }
        })
        const checkPointerSelection = debounce((range, sel) => {
            if (!sel.rangeCount) return
            const selRange = sel.getRangeAt(0)
            const backward = selectionIsBackward(sel)
            if (backward && selRange.compareBoundaryPoints(Range.START_TO_START, range) < 0)
                this.prev()
            else if (!backward && selRange.compareBoundaryPoints(Range.END_TO_END, range) > 0)
                this.next()
        }, 700)
        this.addEventListener('load', ({ detail: { doc } }) => {
            this.#syncDocFontsToHost(doc)
            let isPointerSelecting = false
            doc.addEventListener('pointerdown', () => isPointerSelecting = true)
            doc.addEventListener('pointerup', () => isPointerSelecting = false)
            let isKeyboardSelecting = false
            doc.addEventListener('keydown', () => isKeyboardSelecting = true)
            doc.addEventListener('keyup', () => isKeyboardSelecting = false)
            doc.addEventListener('selectionchange', () => {
                if (this.scrolled || doc !== this.#view?.document) return
                const range = this.#lastVisibleRange
                if (!range) return
                const sel = doc.getSelection()
                if (!sel.rangeCount) return
                if (isPointerSelecting && sel.type === 'Range')
                    checkPointerSelection(range, sel)
                else if (isKeyboardSelecting) {
                    const selRange = sel.getRangeAt(0).cloneRange()
                    const backward = selectionIsBackward(sel)
                    if (!backward) selRange.collapse()
                    this.#scrollToAnchor(selRange)
                }
            })
            doc.addEventListener('focus', () => {
                if (this.scrolled || doc !== this.#view?.document) return
                this.#snapPaginatedScroll()
                requestAnimationFrame(() => {
                    if (!this.scrolled && doc === this.#view?.document) this.#snapPaginatedScroll()
                })
            }, true)
            doc.addEventListener('focusin', e => {
                if (this.scrolled) return
                // Clicking a link focuses the <a>; never scroll back to it or a detached doc
                if (e.target?.closest?.('a[href]')) return
                // NOTE: `requestAnimationFrame` is needed in WebKit
                requestAnimationFrame(() => {
                    if (this.scrolled || doc !== this.#view?.document || this.#justAnchored) return
                    if (doc.activeElement !== e.target) return
                    this.#scrollToAnchor(e.target)
                })
            })
        })

        this.#mediaQueryListener = () => {
            if (!this.#view) return
            this.#background.style.background = getBackground(this.#view.document)
        }
        this.#mediaQuery.addEventListener('change', this.#mediaQueryListener)

        this.#windowBlurListener = () => {
            if (this.#touchState?.active || (this.#swipe && !this.#swipe.settled))
                this.#onTouchCancel()
        }
        this.#visibilityChangeListener = () => {
            if (document.hidden && (this.#touchState?.active || (this.#swipe && !this.#swipe.settled)))
                this.#onTouchCancel()
        }
        window.addEventListener('blur', this.#windowBlurListener)
        document.addEventListener('visibilitychange', this.#visibilityChangeListener)
    }
    attributeChangedCallback(name, oldValue, value) {
        if (oldValue === value) return
        switch (name) {
            case 'flow':
                this.render()
                break
            case 'gap':
            case 'margin':
            case 'max-block-size':
                this.#top.style.setProperty('--_' + name, value)
                this.render()
                break
            case 'max-column-count':
            case 'max-column-count-portrait':
            case 'max-inline-size':
                // needs explicit `render()` as it doesn't necessarily resize
                this.#top.style.setProperty('--_' + name, value)
                this.render()
                break
        }
    }
    open(book) {
        this.bookDir = book.dir
        this.sections = book.sections
        book.transformTarget?.addEventListener('data', ({ detail }) => {
            if (detail.type !== 'text/css') return
            const w = innerWidth
            const h = innerHeight
            detail.data = Promise.resolve(detail.data).then(data => data
                // unprefix as most of the props are (only) supported unprefixed
                .replace(/(?<=[{\s;])-epub-/gi, '')
                // replace vw and vh as they cause problems with layout
                .replace(/(\d*\.?\d+)vw/gi, (_, d) => parseFloat(d) * w / 100 + 'px')
                .replace(/(\d*\.?\d+)vh/gi, (_, d) => parseFloat(d) * h / 100 + 'px')
                // `page-break-*` unsupported in columns; replace with `column-break-*`
                .replace(/page-break-(after|before|inside)\s*:/gi, (_, x) =>
                    `-webkit-column-break-${x}:`)
                .replace(/break-(after|before|inside)\s*:\s*(avoid-)?page/gi, (_, x, y) =>
                    `break-${x}: ${y ?? ''}column`)
                // `background-attachment: fixed` resolves against the full multi-column iframe viewport
                // instead of the element box, blowing up decorative heading icons and breaking page turns
                .replace(/background-attachment\s*:\s*fixed\b/gi, 'background-attachment: scroll'))
        })
    }
    #onViewExpand(view) {
        if (this.#displayDepth > 0) return
        if (this.scrolled && this.#views.length) {
            const entry = this.#views.find(e => e.view === view)
            if (entry) this.#onScrolledViewExpand(entry)
            return
        }
        if (this.#swipe && !this.#swipe.loadingCrossChapter) return
        this.#scrollToAnchor(this.#anchor)
    }
    #shouldParkViewForTouch(doc) {
        return Boolean(
            doc &&
            this.#touchState?.active &&
            this.#touchState.sourceDoc === doc
        )
    }
    #parkView(view, doc) {
        const rect = this.#container.getBoundingClientRect()
        Object.assign(view.element.style, {
            position: 'fixed',
            left: '0',
            top: '0',
            width: `${Math.max(1, Math.round(rect.width))}px`,
            height: `${Math.max(1, Math.round(rect.height))}px`,
            padding: '0',
            margin: '0',
            opacity: '0',
            pointerEvents: 'none',
            overflow: 'hidden',
            zIndex: '-1',
        })
        this.#parkedViews.push({ view, doc })
    }
    #flushParkedViews() {
        if (!this.#parkedViews.length) return
        const parked = this.#parkedViews
        this.#parkedViews = []
        for (const { view, doc } of parked) {
            view.destroy()
            view.element.remove()
            if (doc) this.#styleMap.delete(doc)
        }
    }
    #createView() {
        if (this.#view) {
            const oldView = this.#view
            const oldDoc = oldView.document
            oldView.destroy()
            if (this.#shouldParkViewForTouch(oldDoc)) {
                this.#parkView(oldView, oldDoc)
            } else {
                oldView.element.remove()
                if (oldDoc) this.#styleMap.delete(oldDoc)
            }
        }
        const view = new View({
            container: this,
            onExpand: () => this.#onViewExpand(view),
        })
        this.#view = view
        this.#container.append(this.#view.element)
        return this.#view
    }
    #getEntryStart(entry) {
        if (!entry?.view?.element) return 0
        const cRect = this.#container.getBoundingClientRect()
        const eRect = entry.view.element.getBoundingClientRect()
        return this.#vertical
            ? (cRect.right - eRect.right) + this.#containerStart
            : (eRect.top - cRect.top) + this.#containerStart
    }
    #getEntrySize(entry) {
        if (!entry?.view?.element) return 0
        return entry.view.element.getBoundingClientRect()[this.sideProp]
    }
    #getActiveScrolledEntry() {
        if (!this.#views.length) return null
        return this.#views.find(e => e.index === this.#index) ?? this.#views[0]
    }
    #setContainerScroll(offset) {
        const raw = this.scrolled && this.#vertical ? -offset : offset
        this.#lastProgrammaticScroll = raw
        this.#container[this.scrollProp] = raw
        this.#lastProgrammaticScroll = this.#container[this.scrollProp]
    }
    #adjustContainerScroll(delta) {
        if (!delta) return
        const nextRaw = this.#container[this.scrollProp] + (this.#vertical ? -delta : delta)
        this.#lastProgrammaticScroll = nextRaw
        this.#container[this.scrollProp] = nextRaw
        this.#lastProgrammaticScroll = this.#container[this.scrollProp]
    }
    #syncActiveScrolledEntry() {
        if (!this.scrolled || !this.#views.length) return null
        const readyViews = this.#views.filter(e => e.ready && e.view.document)
        if (!readyViews.length) return null

        const curStart = this.#containerStart
        const curEnd = curStart + this.size
        const totalScrollSize = this.#containerScrollSize

        let active = readyViews[0]
        if (curEnd >= totalScrollSize - 2 && this.#adjacentIndexFrom(readyViews[readyViews.length - 1].index, 1) == null) {
            active = readyViews[readyViews.length - 1]
        } else {
            const probe = curStart + Math.min(this.#margin + 32, this.size * 0.28)
            for (const entry of readyViews) {
                const start = this.#getEntryStart(entry)
                const end = start + this.#getEntrySize(entry)
                if (probe >= start && probe < end) {
                    active = entry
                    break
                }
                if (start <= probe) active = entry
            }
        }

        if (active) {
            this.#index = active.index
            this.#view = active.view
        }
        return active
    }
    #onScrolledViewExpand(entry) {
        if (entry.view.element.style.visibility === 'hidden') {
            entry.view.element.style.visibility = ''
        }
        const newSize = this.#getEntrySize(entry)
        const oldSize = entry.size
        const delta = newSize - oldSize
        entry.size = newSize

        if (this.#isBatchRendering) return

        if (delta !== 0 && entry.index < this.#index) {
            this.#adjustContainerScroll(delta)
        } else if (entry.index === this.#index && this.#shouldReanchorScrolled) {
            this.#scrollToAnchor(this.#anchor)
        }
    }
    #adjacentIndexFrom(fromIndex, dir) {
        if (!this.sections) return undefined
        for (let index = fromIndex + dir; this.#canGoToIndex(index); index += dir)
            if (this.sections[index]?.linear !== 'no') return index
    }
    #destroyEntry(entry, unloadSection = true) {
        const doc = entry.view?.document
        const index = entry.index
        entry.view?.destroy()
        entry.view?.element?.remove()
        if (doc) {
            this.#styleMap.delete(doc)
            this.dispatchEvent(new CustomEvent('unload', { detail: { doc, index } }))
        }
        if (unloadSection) this.sections?.[index]?.unload?.()
    }
    #clearScrolledViews(exceptIndex = -1) {
        this.#scrolledEpoch++
        this.#scrolledBufferDirty = false
        for (const entry of this.#views) {
            if (entry.index === exceptIndex) continue
            this.#destroyEntry(entry, true)
        }
        this.#views = this.#views.filter(e => e.index === exceptIndex)
    }
    async #mountScrolledSection(index, position, epoch) {
        if (!this.#canGoToIndex(index)) return null
        if (this.#views.some(e => e.index === index)) return this.#views.find(e => e.index === index)

        let src
        try {
            src = await this.sections[index].load()
        } catch (e) {
            console.warn(e)
            console.warn(new Error(`Failed to load section ${index}`))
            return null
        }
        if (!src || epoch !== this.#scrolledEpoch || !this.scrolled) {
            this.sections[index]?.unload?.()
            return null
        }
        if (this.#views.some(e => e.index === index)) return this.#views.find(e => e.index === index)

        const view = new View({
            container: this,
            onExpand: () => this.#onViewExpand(view),
        })
        const entry = { index, view, size: 0, ready: false }

        if (position === 'primary') {
            view.element.style.visibility = 'hidden'
        } else if (position === 'prepend' || position === 'append') {
            view.element.style.visibility = 'hidden'
            view.element.style.padding = '0'
            view.element.style[this.sideProp] = '0px'
        }

        if (position === 'prepend') {
            this.#container.prepend(view.element)
            this.#views.unshift(entry)
        } else {
            this.#container.append(view.element)
            this.#views.push(entry)
        }

        const isPrimary = position === 'primary'
        const afterLoad = doc => {
            if (doc.head) {
                const $styleBefore = doc.createElement('style')
                doc.head.prepend($styleBefore)
                const $style = doc.createElement('style')
                doc.head.append($style)
                this.#styleMap.set(doc, [$styleBefore, $style])
                this.#applyStylesToDoc(doc)
            }
            this.dispatchEvent(new CustomEvent('load', { detail: { doc, index } }))
        }
        const beforeRender = info => this.#beforeRender({
            ...info,
            background: isPrimary ? info.background : undefined,
        })

        await view.load(src, afterLoad, beforeRender)

        if (epoch !== this.#scrolledEpoch || !this.scrolled || !this.#views.includes(entry)) {
            this.#destroyEntry(entry, true)
            this.#views = this.#views.filter(e => e !== entry)
            return null
        }

        entry.ready = true
        if (!isPrimary) entry.view.element.style.visibility = ''
        const measured = this.#getEntrySize(entry)
        const delta = measured - entry.size
        entry.size = measured
        if (delta !== 0 && !isPrimary && entry.index < this.#index) {
            this.#adjustContainerScroll(delta)
        }

        this.dispatchEvent(new CustomEvent('create-overlayer', {
            detail: {
                doc: view.document, index,
                attach: overlayer => view.overlayer = overlayer,
            },
        }))
        return entry
    }
    async #ensureScrolledBuffer() {
        if (!this.scrolled || !this.#views.length) return
        if (this.#scrolledBuffering) {
            this.#scrolledBufferDirty = true
            return
        }
        this.#scrolledBuffering = true
        const epoch = this.#scrolledEpoch
        const HARD_CAP = 14
        try {
            let safety = 0
            while (safety++ < 8 && epoch === this.#scrolledEpoch && this.scrolled && this.#views.length) {
                this.#scrolledBufferDirty = false
                const viewportSize = Math.max(400, this.size || 800)
                const preloadMargin = Math.max(1400, viewportSize * 2)
                const curStart = this.#containerStart
                const curEnd = curStart + viewportSize
                const totalSize = this.#containerScrollSize

                const first = this.#views[0]
                const last = this.#views[this.#views.length - 1]
                const topGap = curStart
                const bottomGap = totalSize - curEnd

                const nextIdx = this.#adjacentIndexFrom(last.index, 1)
                const prevIdx = this.#adjacentIndexFrom(first.index, -1)

                let loadedAny = false

                if (bottomGap < preloadMargin && nextIdx != null) {
                    if (this.#views.length >= HARD_CAP) {
                        this.#pruneScrolledViews(true)
                    }
                    if (this.#views.length < HARD_CAP) {
                        const mounted = await this.#mountScrolledSection(nextIdx, 'append', epoch)
                        if (mounted) loadedAny = true
                    }
                } else if (topGap < preloadMargin && prevIdx != null) {
                    if (this.#views.length >= HARD_CAP) {
                        this.#pruneScrolledViews(true)
                    }
                    if (this.#views.length < HARD_CAP) {
                        const mounted = await this.#mountScrolledSection(prevIdx, 'prepend', epoch)
                        if (mounted) loadedAny = true
                    }
                }

                if (!loadedAny && !this.#scrolledBufferDirty) break
            }
        } finally {
            this.#scrolledBuffering = false
        }
    }
    #pruneScrolledViews(aggressive = false) {
        if (!this.scrolled || this.#views.length <= 5) return
        const maxViews = aggressive ? 7 : 9
        if (this.#views.length <= maxViews) return

        const viewportSize = Math.max(400, this.size || 800)
        const pruneMargin = aggressive
            ? Math.max(2000, viewportSize * 2.5)
            : Math.max(3600, viewportSize * 4.5)

        // Prune far-off bottom views first (zero scrollTop impact)
        while (this.#views.length > maxViews) {
            const last = this.#views[this.#views.length - 1]
            if (!last || Math.abs(last.index - this.#index) < 2) break
            const start = this.#getEntryStart(last)
            if (start - (this.#containerStart + viewportSize) <= pruneMargin) break
            this.#views.pop()
            this.#destroyEntry(last, true)
        }

        // Prune far-off top views with exact scroll compensation
        while (this.#views.length > maxViews) {
            const first = this.#views[0]
            if (!first || Math.abs(first.index - this.#index) < 2) break
            const size = this.#getEntrySize(first)
            if (this.#containerStart - size <= pruneMargin) break
            this.#views.shift()
            this.#destroyEntry(first, true)
            this.#adjustContainerScroll(-size)
        }
    }
    #beforeRender({ vertical, rtl, background }) {
        this.#vertical = vertical
        this.#rtl = rtl
        this.#top.classList.toggle('vertical', vertical)

        // set background to `doc` background
        // this is needed because the iframe does not fill the whole element
        if (background != null) this.#background.style.background = background

        const { width, height } = this.#getElementBoxSize(this.#container)
        const size = vertical ? height : width

        const style = getComputedStyle(this.#top)
        const maxInlineSize = parseFloat(style.getPropertyValue('--_max-inline-size'))
        const maxColumnCount = parseInt(style.getPropertyValue('--_max-column-count-spread'))
        const margin = parseFloat(style.getPropertyValue('--_margin'))
        this.#margin = margin

        const g = parseFloat(style.getPropertyValue('--_gap')) / 100
        // The gap will be a percentage of the #container, not the whole view.
        // This means the outer padding will be bigger than the column gap. Let
        // `a` be the gap percentage. The actual percentage for the column gap
        // will be (1 - a) * a. Let us call this `b`.
        //
        // To make them the same, we start by shrinking the outer padding
        // setting to `b`, but keep the column gap setting the same at `a`. Then
        // the actual size for the column gap will be (1 - b) * a. Repeating the
        // process again and again, we get the sequence
        //     x₁ = (1 - b) * a
        //     x₂ = (1 - x₁) * a
        //     ...
        // which converges to x = (1 - x) * a. Solving for x, x = a / (1 + a).
        // So to make the spacing even, we must shrink the outer padding with
        //     f(x) = x / (1 + x).
        // But we want to keep the outer padding, and make the inner gap bigger.
        // So we apply the inverse, f⁻¹ = -x / (x - 1) to the column gap.
        const gap = -g / (g - 1) * size

        const flow = this.getAttribute('flow')
        if (flow === 'scrolled') {
            // FIXME: vertical-rl only, not -lr
            this.setAttribute('dir', vertical ? 'rtl' : 'ltr')
            this.#top.style.padding = '0'
            const columnWidth = maxInlineSize

            this.heads = null
            this.feet = null
            this.#header.replaceChildren()
            this.#footer.replaceChildren()

            return { flow, width, height, margin, gap, columnWidth }
        }

        const divisor = Math.min(maxColumnCount, Math.ceil(size / maxInlineSize))
        const columnWidth = (size / divisor) - gap
        this.setAttribute('dir', rtl ? 'rtl' : 'ltr')

        const marginalDivisor = vertical
            ? Math.min(2, Math.ceil(width / maxInlineSize))
            : divisor
        const marginalStyle = {
            gridTemplateColumns: `repeat(${marginalDivisor}, 1fr)`,
            gap: `${gap}px`,
            direction: this.bookDir === 'rtl' ? 'rtl' : 'ltr',
        }
        Object.assign(this.#header.style, marginalStyle)
        Object.assign(this.#footer.style, marginalStyle)
        const heads = makeMarginals(marginalDivisor, 'head')
        const feet = makeMarginals(marginalDivisor, 'foot')
        this.heads = heads.map(el => el.children[0])
        this.feet = feet.map(el => el.children[0])
        this.#header.replaceChildren(...heads)
        this.#footer.replaceChildren(...feet)

        return { height, width, margin, gap, columnWidth }
    }
    render() {
        if (!this.#view) return
        if (this.#swipe) this.#abortSwipe()

        if (this.scrolled) {
            if (!this.#views.length) {
                this.#views = [{ index: this.#index, view: this.#view, size: 0, ready: true }]
            }
            const layout = this.#beforeRender({
                vertical: this.#vertical,
                rtl: this.#rtl,
            })
            this.#isBatchRendering = true
            for (const entry of this.#views) {
                if (entry.view.document) {
                    entry.view.render(layout)
                    entry.size = this.#getEntrySize(entry)
                }
            }
            this.#isBatchRendering = false
            this.#shouldReanchorScrolled = true
            this.#scrollToAnchor(this.#anchor)
            this.#ensureScrolledBuffer()
            return
        }

        // Switching from scrolled -> paginated: keep only active view
        if (this.#views.length) {
            const active = this.#getActiveScrolledEntry()
            this.#clearScrolledViews(active?.index ?? -1)
            if (active) {
                this.#view = active.view
                this.#index = active.index
                this.#view.element.style.visibility = ''
            }
            this.#views = []
        }

        this.#view.render(this.#beforeRender({
            vertical: this.#vertical,
            rtl: this.#rtl,
        }))
        if (this.#displayDepth === 0) this.#scrollToAnchor(this.#anchor)
    }
    get scrolled() {
        return this.getAttribute('flow') === 'scrolled'
    }
    get scrollProp() {
        const { scrolled } = this
        return this.#vertical ? (scrolled ? 'scrollLeft' : 'scrollTop')
            : scrolled ? 'scrollTop' : 'scrollLeft'
    }
    get sideProp() {
        const { scrolled } = this
        return this.#vertical ? (scrolled ? 'width' : 'height')
            : scrolled ? 'height' : 'width'
    }
    #getElementBoxSize(el) {
        const rect = el.getBoundingClientRect()
        const cw = el.clientWidth
        const ch = el.clientHeight
        return {
            width: cw > 0 && Math.abs(rect.width - cw) > 1.5 ? cw : rect.width,
            height: ch > 0 && Math.abs(rect.height - ch) > 1.5 ? ch : rect.height,
        }
    }
    #snapPaginatedScroll() {
        if (this.scrolled || this.#paginatedAnimating || this.#swipe || this.#displayDepth > 0 || !this.#view?.document) return
        const raw = this.#container[this.scrollProp]
        if (this.#lastPaginatedScroll != null && Math.abs(raw - this.#lastPaginatedScroll) <= 1.5) return
        const size = this.size
        const pages = this.pages
        if (!(size > 0) || !(pages >= 3)) return
        const rawPage = (this.#rtl ? -raw : raw) / size
        const nearestInt = Math.round(rawPage)
        const exactPage = size * (this.#rtl ? -nearestInt : nearestInt)
        if (Math.abs(raw - exactPage) > 1.5) {
            const clamped = Math.max(1, Math.min(Math.max(1, pages - 2), nearestInt))
            const target = size * (this.#rtl ? -clamped : clamped)
            this.#lastPaginatedScroll = target
            this.#container[this.scrollProp] = target
        }
    }
    #syncPaginatedSize(realign = false) {
        if (this.scrolled || !this.#view?.document || this.#displayDepth > 0) return false
        const viewSize = this.#view.size
        const currentSize = this.size
        if (viewSize > 0 && currentSize > 0 && Math.abs(viewSize - currentSize) > 0.5) {
            const currentPage = Math.max(1, this.page)
            this.#view.render(this.#beforeRender({
                vertical: this.#vertical,
                rtl: this.#rtl,
            }))
            if (realign) {
                const maxPage = Math.max(1, this.pages - 2)
                const targetPage = Math.min(maxPage, currentPage)
                const target = this.size * (this.#rtl ? -targetPage : targetPage)
                this.#lastPaginatedScroll = target
                this.#container[this.scrollProp] = target
            }
            return true
        }
        return false
    }
    get size() {
        return this.#getElementBoxSize(this.#container)[this.sideProp]
    }
    get #containerStart() {
        return Math.abs(this.#container[this.scrollProp])
    }
    get #containerScrollSize() {
        return this.#vertical ? this.#container.scrollWidth : this.#container.scrollHeight
    }
    get viewSize() {
        if (!this.#view) return 0
        return this.#getElementBoxSize(this.#view.element)[this.sideProp]
    }
    get start() {
        if (this.scrolled && this.#views.length) {
            const entry = this.#getActiveScrolledEntry()
            if (entry) return Math.max(0, this.#containerStart - this.#getEntryStart(entry))
        }
        return Math.abs(this.#container[this.scrollProp])
    }
    get end() {
        return this.start + this.size
    }
    get page() {
        return Math.floor(((this.start + this.end) / 2) / this.size)
    }
    get pages() {
        return Math.round(this.viewSize / this.size)
    }
    scrollBy(dx, dy) {
        const delta = this.#vertical ? dy : dx
        const element = this.#container
        const { scrollProp } = this
        const [offset, a, b] = this.#scrollBounds
        const rtl = this.#rtl
        const min = rtl ? offset - b : offset - a
        const max = rtl ? offset + a : offset + b
        const next = Math.max(min, Math.min(max, element[scrollProp] + delta))
        if (!this.scrolled) this.#lastPaginatedScroll = next
        element[scrollProp] = next
    }
    snap(vx, vy) {
        const velocity = this.#vertical ? vy : vx
        const [offset, a, b] = this.#scrollBounds
        const { start, end, pages, size } = this
        const min = Math.abs(offset) - a
        const max = Math.abs(offset) + b
        const d = velocity * (this.#rtl ? -size : size)
        const page = Math.floor(
            Math.max(min, Math.min(max, (start + end) / 2
                + (isNaN(d) ? 0 : d))) / size)

        this.#scrollToPage(page, 'snap').then(() => {
            const dir = page <= 0 ? -1 : page >= pages - 1 ? 1 : null
            if (dir) return this.#goTo({
                index: this.#adjacentIndex(dir),
                anchor: dir < 0 ? () => 1 : () => 0,
            })
        })
    }
    #findTouchById(touchList, id) {
        if (!touchList?.length) return null
        if (id == null) return touchList[0]
        for (let i = 0; i < touchList.length; i++) {
            if (touchList[i].identifier === id) return touchList[i]
        }
        return null
    }
    #onTouchStart(e) {
        const touch = e.changedTouches[0]
        if (!touch) return
        const multi = e.touches.length > 1 || (globalThis.visualViewport?.scale ?? 1) > 1
        if (multi) {
            const prev = this.#touchState
            if (prev?.mode === 'apple-swipe') {
                prev.mode = 'ignore'
                prev.active = false
                this.#touchScrolled = false
                this.swipeEnd(0, 1)
                this.#flushParkedViews()
            } else if (prev) {
                prev.pinched = true
                prev.mode = 'ignore'
            }
            if (!prev) {
                this.#touchState = {
                    touchId: touch.identifier,
                    sourceDoc: e.currentTarget,
                    active: false,
                    startX: touch.screenX,
                    startY: touch.screenY,
                    x: touch.screenX,
                    y: touch.screenY,
                    t: e.timeStamp,
                    vx: 0,
                    vy: 0,
                    pinched: true,
                    mode: 'ignore',
                    samples: [],
                }
            }
            return
        }
        if (this.#touchState?.mode === 'apple-swipe' && this.#swipe && !this.#swipe.settled) {
            this.#touchState.mode = 'ignore'
            this.#touchState.active = false
            this.#touchScrolled = false
            this.swipeEnd(0, 1)
        }
        this.#flushParkedViews()
        this.#touchState = {
            touchId: touch.identifier,
            sourceDoc: e.currentTarget,
            active: true,
            startX: touch.screenX,
            startY: touch.screenY,
            x: touch.screenX,
            y: touch.screenY,
            t: e.timeStamp,
            vx: 0,
            vy: 0,
            pinched: false,
            mode: 'pending',
            samples: [],
        }
    }
    #onTouchMove(e) {
        const state = this.#touchState
        if (!state || state.pinched || state.mode === 'ignore') return
        const zoomed = (globalThis.visualViewport?.scale ?? 1) > 1
        if (this.scrolled || zoomed) {
            state.pinched = zoomed
            if (state.mode === 'apple-swipe') {
                state.mode = 'ignore'
                state.active = false
                this.#touchScrolled = false
                this.swipeEnd(0, 1)
                this.#flushParkedViews()
            }
            return
        }
        if (e.touches.length > 1) {
            state.pinched = true
            if (state.mode === 'apple-swipe') {
                state.mode = 'ignore'
                state.active = false
                this.#touchScrolled = false
                this.swipeEnd(0, 1)
                this.#flushParkedViews()
            }
            if (this.#touchScrolled) e.preventDefault()
            return
        }
        const touch = this.#findTouchById(e.changedTouches, state.touchId)
        if (!touch) return
        const x = touch.screenX, y = touch.screenY
        const dx = state.x - x, dy = state.y - y
        const dt = Math.max(1, e.timeStamp - state.t)
        state.x = x
        state.y = y
        state.t = e.timeStamp
        state.vx = dx / dt
        state.vy = dy / dt

        if (state.mode === 'pending') {
            const totalDx = state.startX - x
            const totalDy = state.startY - y
            if (Math.hypot(totalDx, totalDy) < 6) return
            const useAppleSheet =
                !this.scrolled &&
                !this.#vertical &&
                !this.#rtl &&
                this.hasAttribute('apple-sheet-turn')
            if (useAppleSheet) {
                if (Math.abs(totalDx) < Math.abs(totalDy) * 1.05) {
                    state.mode = 'ignore'
                    return
                }
                if (this.swipeStart()) {
                    state.mode = 'apple-swipe'
                    this.#touchScrolled = true
                    if (e.cancelable) e.preventDefault()
                    state.samples.push({ dx: totalDx, t: e.timeStamp })
                    this.swipeMove(totalDx, 1)
                    return
                }
                state.mode = 'ignore'
                if (e.cancelable) e.preventDefault()
                return
            }
            state.mode = 'legacy'
        }

        if (state.mode === 'apple-swipe') {
            if (e.cancelable) e.preventDefault()
            if (dx !== 0) {
                state.samples.push({ dx, t: e.timeStamp })
                const cutoff = e.timeStamp - 85
                while (state.samples.length > 0 && state.samples[0].t < cutoff) {
                    state.samples.shift()
                }
            }
            this.swipeMove(dx, 1)
            return
        }

        if (e.cancelable) e.preventDefault()
        this.#touchScrolled = true
        this.scrollBy(dx, dy)
    }
    #onTouchEnd(e) {
        const state = this.#touchState
        if (state && e) {
            const endedPrimary = this.#findTouchById(e.changedTouches, state.touchId) != null
            if (!endedPrimary && e.touches?.length > 0) return
        }
        const wasScrolled = this.#touchScrolled
        this.#touchScrolled = false
        if (state) state.active = false
        if (!state || this.scrolled) {
            this.#flushParkedViews()
            return
        }

        if (state.mode === 'apple-swipe') {
            state.mode = 'ignore'
            const now = e?.timeStamp || performance.now()
            const cutoff = now - 85
            const recent = state.samples.filter(s => s.t >= cutoff)
            let vx = 0
            if (recent.length > 0 && now - recent[recent.length - 1].t <= 70) {
                const sumDx = recent.reduce((acc, s) => acc + s.dx, 0)
                const span = Math.max(16, recent[recent.length - 1].t - recent[0].t)
                vx = sumDx / span
            }
            this.swipeEnd(vx, 1)
            this.#flushParkedViews()
            return
        }

        this.#flushParkedViews()
        if (state.mode !== 'legacy' || !wasScrolled) return

        // XXX: Firefox seems to report scale as 1... sometimes...?
        // at this point I'm basically throwing `requestAnimationFrame` at
        // anything that doesn't work
        requestAnimationFrame(() => {
            if ((globalThis.visualViewport?.scale ?? 1) === 1)
                this.snap(state.vx, state.vy)
        })
    }
    #onTouchCancel(e) {
        const state = this.#touchState
        if (state && e) {
            const cancelledPrimary = this.#findTouchById(e.changedTouches, state.touchId) != null
            if (!cancelledPrimary && e.touches?.length > 0) return
        }
        this.#touchScrolled = false
        if (state) state.active = false
        if (state?.mode === 'apple-swipe') {
            state.mode = 'ignore'
            this.swipeEnd(0, 1)
        } else if (!e && this.#swipe && !this.#swipe.settled) {
            this.swipeEnd(0, 1)
        }
        this.#flushParkedViews()
    }
    // allows one to process rects as if they were LTR and horizontal
    #getRectMapper(viewSizeOverride) {
        if (this.scrolled) {
            const size = viewSizeOverride ?? this.viewSize
            const margin = this.#margin
            return this.#vertical
                ? ({ left, right }) =>
                    ({ left: size - right - margin, right: size - left - margin })
                : ({ top, bottom }) => ({ left: top + margin, right: bottom + margin })
        }
        const pxSize = this.pages * this.size
        return this.#rtl
            ? ({ left, right }) =>
                ({ left: pxSize - right, right: pxSize - left })
            : this.#vertical
                ? ({ top, bottom }) => ({ left: top, right: bottom })
                : f => f
    }
    async #scrollToRect(rect, reason, entryOverride) {
        if (this.scrolled) {
            const entry = entryOverride ?? this.#getActiveScrolledEntry()
            const entryStart = entry ? this.#getEntryStart(entry) : 0
            const entrySize = entry ? this.#getEntrySize(entry) : this.viewSize
            const localOffset = Math.max(0, this.#getRectMapper(entrySize)(rect).left - this.#margin)
            return this.#scrollTo(entryStart + localOffset, reason)
        }
        const offset = this.#getRectMapper()(rect).left
        return this.#scrollToPage(Math.floor(offset / this.size) + (this.#rtl ? -1 : 1), reason)
    }
    async #scrollTo(offset, reason, smooth) {
        const element = this.#container
        const { scrollProp, size } = this
        // FIXME: vertical-rl only, not -lr
        const target = this.scrolled && this.#vertical ? -offset : offset
        if (!this.scrolled) {
            const win = this.#view?.document?.defaultView
            if (win && (win.scrollX !== 0 || win.scrollY !== 0)) win.scrollTo(0, 0)
        }
        if (Math.abs(element[scrollProp] - target) < 0.5) {
            if (!this.scrolled) this.#lastPaginatedScroll = target
            this.#scrollBounds = [target, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            if (this.scrolled) this.#syncActiveScrolledEntry()
            this.#afterScroll(reason)
            return
        }
        const shouldAnimate = (reason === 'snap' || smooth) && (this.scrolled || this.hasAttribute('animated'))
        if (shouldAnimate) {
            if (!this.scrolled) this.#paginatedAnimating = true
            return animate(
                element[scrollProp], target, this.scrolled ? 160 : 300, easeOutQuad,
                x => {
                    if (this.scrolled) this.#lastProgrammaticScroll = x
                    else this.#lastPaginatedScroll = x
                    element[scrollProp] = x
                    if (this.scrolled) this.#lastProgrammaticScroll = element[scrollProp]
                },
            ).finally(() => {
                if (!this.scrolled) this.#paginatedAnimating = false
            }).then(() => {
                if (!this.scrolled) this.#lastPaginatedScroll = target
                this.#scrollBounds = [target, this.atStart ? 0 : size, this.atEnd ? 0 : size]
                if (this.scrolled) this.#syncActiveScrolledEntry()
                this.#afterScroll(reason)
            })
        } else {
            if (this.scrolled) this.#lastProgrammaticScroll = target
            else this.#lastPaginatedScroll = target
            element[scrollProp] = target
            if (this.scrolled) this.#lastProgrammaticScroll = element[scrollProp]
            this.#scrollBounds = [target, this.atStart ? 0 : size, this.atEnd ? 0 : size]
            if (this.scrolled) this.#syncActiveScrolledEntry()
            this.#afterScroll(reason)
        }
    }
    async #scrollToPage(page, reason, smooth) {
        this.#syncPaginatedSize(false)
        const offset = this.size * (this.#rtl ? -page : page)
        return this.#scrollTo(offset, reason, smooth)
    }
    async scrollToAnchor(anchor, select) {
        return this.#scrollToAnchor(anchor, select ? 'selection' : 'navigation')
    }
    async #scrollToAnchor(anchor, reason = 'anchor') {
        this.#syncPaginatedSize(false)
        this.#anchor = anchor
        const uncollapsed = uncollapse(anchor)
        const rects = uncollapsed?.getClientRects?.()
        // if anchor is an element or a range
        if (rects) {
            // when the start of the range is immediately after a hyphen in the
            // previous column, there is an extra zero width rect in that column
            let rect = Array.from(rects)
                .find(r => r.width > 0 && r.height > 0) || rects[0]
            // Empty inline anchors like <a id="m001"></a> may yield no/zero rects
            if ((!rect || (rect.width === 0 && rect.height === 0)) && uncollapsed?.nodeType === 1) {
                const fallbackEl = uncollapsed.nextElementSibling ?? uncollapsed.parentElement
                const fallbackRects = fallbackEl?.getClientRects?.()
                rect = (fallbackRects && Array.from(fallbackRects).find(r => r.width > 0 && r.height > 0))
                    || fallbackEl?.getBoundingClientRect?.()
                    || rect
            }
            if (!rect) return
            let entryOverride
            if (this.scrolled && this.#views.length) {
                const ownerDoc = anchor?.startContainer?.ownerDocument ?? anchor?.ownerDocument
                entryOverride = ownerDoc
                    ? this.#views.find(e => e.view.document === ownerDoc)
                    : this.#getActiveScrolledEntry()
                if (!entryOverride) {
                    const active = this.#getActiveScrolledEntry()
                    const entryStart = active ? this.#getEntryStart(active) : 0
                    await this.#scrollTo(entryStart, reason)
                    return
                }
            }
            await this.#scrollToRect(rect, reason, entryOverride)
            return
        }
        // if anchor is a fraction
        if (this.scrolled) {
            const entry = this.#getActiveScrolledEntry()
            const entryStart = entry ? this.#getEntryStart(entry) : 0
            const entrySize = entry ? this.#getEntrySize(entry) : this.viewSize
            const localOffset = anchor >= 0.999
                ? Math.max(0, entrySize - this.size)
                : Math.max(0, anchor * entrySize)
            await this.#scrollTo(entryStart + localOffset, reason)
            return
        }
        const { pages } = this
        if (!pages) return
        const textPages = pages - 2
        const newPage = Math.round(anchor * (textPages - 1))
        await this.#scrollToPage(newPage + 1, reason)
    }
    #getVisibleRange() {
        if (this.scrolled) {
            const entry = this.#getActiveScrolledEntry()
            const doc = entry?.view?.document ?? this.#view?.document
            if (!doc) return null
            const entrySize = entry ? this.#getEntrySize(entry) : this.viewSize
            const localStart = entry ? Math.max(0, this.#containerStart - this.#getEntryStart(entry)) : this.start
            const localEnd = localStart + this.size
            const visStart = Math.max(0, Math.min(entrySize, localStart + this.#margin))
            const visEnd = Math.max(visStart + 1, Math.min(entrySize, localEnd - this.#margin))
            return getVisibleRange(doc, visStart, visEnd, this.#getRectMapper(entrySize))
        }
        const size = this.#rtl ? -this.size : this.size
        return getVisibleRange(this.#view.document,
            this.start - size, this.end - size, this.#getRectMapper())
    }
    #emitPageSync(index = this.#index, page = this.page, pages = this.pages) {
        if (this.scrolled || typeof pages !== 'number' || pages <= 0) return
        const total = Math.max(1, pages - 2)
        const current = Math.max(1, Math.min(total, page))
        this.dispatchEvent(new CustomEvent('page-sync', {
            detail: { index, page: current, totalPages: total },
        }))
    }
    #afterScroll(reason) {
        if (this.#suppressRelocate || !this.#view?.document) return
        const range = this.#getVisibleRange()
        if (!range) return
        this.#lastVisibleRange = range
        // don't set new anchor if relocation was to scroll to anchor
        if (reason !== 'selection' && reason !== 'navigation' && reason !== 'anchor') {
            this.#anchor = range
            this.#justAnchored = false
        } else this.#justAnchored = true

        const index = this.#index
        const detail = { reason, range, index }
        if (this.scrolled) {
            const entry = this.#getActiveScrolledEntry()
            const entrySize = entry ? this.#getEntrySize(entry) : this.viewSize
            const localStart = entry ? Math.max(0, this.#containerStart - this.#getEntryStart(entry)) : this.start
            const atBookEnd = this.#adjacentIndexFrom(index, 1) == null
                && (localStart + this.size >= entrySize - 2)
            detail.fraction = atBookEnd
                ? 1
                : (entrySize > 0 ? Math.max(0, Math.min(1, localStart / entrySize)) : 0)
        } else if (this.pages > 0) {
            const { page, pages } = this
            this.#header.style.visibility = page > 1 ? 'visible' : 'hidden'
            detail.fraction = (page - 1) / (pages - 2)
            detail.size = 1 / (pages - 2)
        }
        this.dispatchEvent(new CustomEvent('relocate', { detail }))
        this.#emitPageSync()
    }
    async #display(promise) {
        const { index, src, anchor, onLoad, select } = await promise
        this.#index = index
        const hasFocus = this.#view?.document?.hasFocus()
        if (src) {
            const view = this.#createView()
            view.element.style.visibility = 'hidden'
            this.#displayDepth++
            try {
                const afterLoad = doc => {
                    if (doc.head) {
                        const $styleBefore = doc.createElement('style')
                        doc.head.prepend($styleBefore)
                        const $style = doc.createElement('style')
                        doc.head.append($style)
                        this.#styleMap.set(doc, [$styleBefore, $style])
                    }
                    onLoad?.({ doc, index })
                }
                const beforeRender = this.#beforeRender.bind(this)
                await view.load(src, afterLoad, beforeRender)
                this.dispatchEvent(new CustomEvent('create-overlayer', {
                    detail: {
                        doc: view.document, index,
                        attach: overlayer => view.overlayer = overlayer,
                    },
                }))
                this.#view = view
                const targetAnchor = (typeof anchor === 'function'
                    ? anchor(this.#view.document) : anchor) ?? 0
                this.#anchor = targetAnchor
                await this.scrollToAnchor(targetAnchor, select)
            } finally {
                this.#displayDepth = Math.max(0, this.#displayDepth - 1)
                if (this.#view === view) view.element.style.visibility = ''
            }
        } else {
            await this.scrollToAnchor((typeof anchor === 'function'
                ? anchor(this.#view.document) : anchor) ?? 0, select)
        }
        if (hasFocus && !this.#swipe?.loadingCrossChapter) this.focusView()
    }
    #canGoToIndex(index) {
        return index >= 0 && index <= this.sections.length - 1
    }
    async #goToScrolled({ index, anchor, select }) {
        const hasFocus = this.#view?.document?.hasFocus()
        const existing = this.#views.find(e => e.index === index && e.ready && e.view.document)
        if (existing) {
            this.#index = index
            this.#view = existing.view
            this.#shouldReanchorScrolled = true
            await this.scrollToAnchor((typeof anchor === 'function'
                ? anchor(existing.view.document) : anchor) ?? 0, select)
            if (hasFocus) this.focusView()
            this.#ensureScrolledBuffer()
            return
        }

        this.#flushParkedViews()
        this.#clearScrolledViews(-1)
        if (this.#view) {
            this.#view.destroy()
            this.#view.element.remove()
            this.#view = null
        }
        const epoch = this.#scrolledEpoch
        this.#index = index
        this.#displayDepth++
        let entry = null
        try {
            entry = await this.#mountScrolledSection(index, 'primary', epoch)
            if (!entry || epoch !== this.#scrolledEpoch || !this.scrolled) return

            this.#view = entry.view
            this.#shouldReanchorScrolled = true
            const targetAnchor = (typeof anchor === 'function'
                ? anchor(entry.view.document) : anchor) ?? 0
            this.#anchor = targetAnchor
            await this.scrollToAnchor(targetAnchor, select)
        } finally {
            this.#displayDepth = Math.max(0, this.#displayDepth - 1)
            if (entry?.view?.element) entry.view.element.style.visibility = ''
        }
        if (hasFocus) this.focusView()
        this.#ensureScrolledBuffer()
    }
    async #goTo({ index, anchor, select}) {
        if (this.scrolled) {
            await this.#goToScrolled({ index, anchor, select })
            return
        }
        if (index === this.#index) await this.#display({ index, anchor, select })
        else {
            const oldIndex = this.#index
            const onLoad = detail => {
                this.sections[oldIndex]?.unload?.()
                this.setStyles(this.#styles)
                this.dispatchEvent(new CustomEvent('load', { detail }))
            }
            await this.#display(Promise.resolve(this.sections[index].load())
                .then(src => ({ index, src, anchor, onLoad, select }))
                .catch(e => {
                    console.warn(e)
                    console.warn(new Error(`Failed to load section ${index}`))
                    return {}
                }))
        }
    }
    async goTo(target) {
        if (this.#locked) return
        if (this.#swipe) this.#abortSwipe()
        const resolved = await target
        if (this.#canGoToIndex(resolved.index)) return this.#goTo(resolved)
    }
    #scrollPrev(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            const step = distance ?? Math.max(120, this.size - 48)
            const cur = this.#containerStart
            if (cur > 1) {
                this.#shouldReanchorScrolled = false
                return this.#scrollTo(Math.max(0, cur - step), 'scroll', true).then(() => {
                    this.#ensureScrolledBuffer()
                    return false
                })
            }
            const first = this.#views[0]
            return first && this.#adjacentIndexFrom(first.index, -1) != null
        }
        if (this.atStart) return
        const page = this.page - 1
        return this.#scrollToPage(page, 'page', true).then(() => page <= 0)
    }
    #scrollNext(distance) {
        if (!this.#view) return true
        if (this.scrolled) {
            const step = distance ?? Math.max(120, this.size - 48)
            const cur = this.#containerStart
            const maxScroll = Math.max(0, this.#containerScrollSize - this.size)
            if (maxScroll - cur > 1) {
                this.#shouldReanchorScrolled = false
                return this.#scrollTo(Math.min(maxScroll, cur + step), 'scroll', true).then(() => {
                    this.#ensureScrolledBuffer()
                    return false
                })
            }
            const last = this.#views[this.#views.length - 1]
            return last && this.#adjacentIndexFrom(last.index, 1) != null
        }
        if (this.atEnd) return
        const page = this.page + 1
        const pages = this.pages
        return this.#scrollToPage(page, 'page', true).then(() => page >= pages - 1)
    }
    get atStart() {
        return this.#adjacentIndex(-1) == null && this.page <= 1
    }
    get atEnd() {
        return this.#adjacentIndex(1) == null && this.page >= this.pages - 2
    }
    #adjacentIndex(dir) {
        for (let index = this.#index + dir; this.#canGoToIndex(index); index += dir)
            if (this.sections[index]?.linear !== 'no') return index
    }
    #clearAppleTurn() {
        this.#appleTurnToken++
        for (const node of this.#appleTurnNodes) node.remove()
        this.#appleTurnNodes = []
    }
    #syncedFontRules = new Set()
    #syncDocFontsToHost(doc) {
        if (!doc?.styleSheets) return
        let addedCss = ''
        for (const ss of doc.styleSheets) {
            try {
                for (const rule of ss.cssRules) {
                    if (rule.type === 5 /* CSSRule.FONT_FACE_RULE */) {
                        const txt = rule.cssText
                        if (!this.#syncedFontRules.has(txt)) {
                            this.#syncedFontRules.add(txt)
                            addedCss += txt + '\n'
                        }
                    }
                }
            } catch {}
        }
        if (addedCss) {
            let hostStyle = document.getElementById('foliate-host-font-cache')
            if (!hostStyle) {
                hostStyle = document.createElement('style')
                hostStyle.id = 'foliate-host-font-cache'
                document.head.appendChild(hostStyle)
            }
            hostStyle.append(document.createTextNode(addedCss))
        }
    }
    #createAppleSheetSnapshot(pageOverride) {
        const doc = this.#view?.document
        if (!doc || this.scrolled || this.#vertical) return null
        this.#syncDocFontsToHost(doc)
        const topRect = this.#top.getBoundingClientRect()
        const cRect = this.#container.getBoundingClientRect()
        if (cRect.width <= 0 || cRect.height <= 0) return null

        const docEl = doc.documentElement
        const cs = doc.defaultView?.getComputedStyle(docEl)
        if (!cs) return null

        const bg = this.#background.style.background || cs.backgroundColor || '#E8E8E8'
        const sheet = document.createElement('div')
        Object.assign(sheet.style, {
            position: 'absolute',
            inset: '0',
            background: bg,
            overflow: 'hidden',
            pointerEvents: 'none',
            willChange: 'transform',
        })

        const clip = document.createElement('div')
        Object.assign(clip.style, {
            position: 'absolute',
            left: `${cRect.left - topRect.left}px`,
            top: `${cRect.top - topRect.top}px`,
            width: `${cRect.width}px`,
            height: `${cRect.height}px`,
            overflow: 'hidden',
        })

        const shadow = clip.attachShadow({ mode: 'open' })
        const rootFontSize = parseFloat(cs.fontSize) || 16
        const convertRem = css => css.replace(
            /(?<![a-zA-Z0-9_-])(-?(?:\d+\.?\d*|\.\d+))rem\b/gi,
            (_, n) => `${parseFloat(n) * rootFontSize}px`,
        )
        const rewriteSelector = sel => sel
            .replace(/:root\b/g, '.ab-snap-html')
            .replace(/(^|[\s,>+~(])html(?=$|[\s,>+~:.#\[)])/gi, '$1div:where(.ab-snap-html)')
            .replace(/(^|[\s,>+~(])body(?=$|[\s,>+~:.#\[)])/gi, '$1div:where(.ab-snap-body)')
        const serializeRules = ruleList => {
            let out = ''
            for (const rule of ruleList) {
                if (rule.type === 5 /* FONT_FACE_RULE */) continue
                if (rule.type === 3 /* IMPORT_RULE */) {
                    if (rule.styleSheet?.cssRules) out += serializeRules(rule.styleSheet.cssRules)
                    continue
                }
                if (rule.type === 1 /* STYLE_RULE */) {
                    out += `${rewriteSelector(rule.selectorText)} { ${convertRem(rule.style.cssText)} }\n`
                } else if (rule.type === 4 /* MEDIA_RULE */) {
                    out += `@media ${rule.conditionText} {\n${serializeRules(rule.cssRules)}}\n`
                } else if (rule.type === 12 /* SUPPORTS_RULE */) {
                    out += `@supports ${rule.conditionText} {\n${serializeRules(rule.cssRules)}}\n`
                } else if (rule.cssRules?.length) {
                    const header = rule.cssText.slice(0, rule.cssText.indexOf('{') + 1)
                    out += `${header}\n${serializeRules(rule.cssRules)}}\n`
                } else {
                    out += convertRem(rule.cssText) + '\n'
                }
            }
            return out
        }

        // Synchronously serialize all active stylesheets in exact DOM cascade order (zero FOUC, zero duplication)
        let docCss = ''
        for (const ss of doc.styleSheets) {
            try {
                docCss += serializeRules(ss.cssRules)
            } catch {
                // Fallback for any restricted stylesheet
                if (ss.ownerNode?.textContent) {
                    docCss += convertRem(ss.ownerNode.textContent)
                        .replace(/:root\b/g, '.ab-snap-html')
                        .replace(/(^|[,\s}>+~(])html(?=$|[\s,{:.\[>+~)])/gm, '$1div:where(.ab-snap-html)')
                        .replace(/(^|[,\s}>+~(])body(?=$|[\s,{:.\[>+~)])/gm, '$1div:where(.ab-snap-body)') + '\n'
                }
            }
        }
        if (!docCss) {
            const rawStyles = Array.isArray(this.#styles) ? this.#styles.join('\n') : (this.#styles ?? '')
            let fallbackCss = ''
            for (const node of doc.head.querySelectorAll('style')) {
                fallbackCss += (node.textContent ?? '') + '\n'
            }
            if (!fallbackCss) fallbackCss = rawStyles
            docCss = convertRem(fallbackCss)
                .replace(/:root\b/g, '.ab-snap-html')
                .replace(/(^|[,\s}>+~(])html(?=$|[\s,{:.\[>+~)])/gm, '$1div:where(.ab-snap-html)')
                .replace(/(^|[,\s}>+~(])body(?=$|[\s,{:.\[>+~)])/gm, '$1div:where(.ab-snap-body)')
        }

        const styleEl = document.createElement('style')
        styleEl.textContent = `
            div:where(.ab-snap-html) {
                font: initial;
                line-height: normal;
                letter-spacing: normal;
                word-spacing: normal;
                text-align: initial;
                text-indent: 0;
                color: initial;
                white-space: normal;
                word-break: normal;
            }
            ${docCss}
        `
        shadow.append(styleEl)

        const targetPage = pageOverride ?? this.page
        const offset = Math.max(0, (targetPage - 1) * this.size)
        const snapHtml = document.createElement('div')
        if (docEl.id) snapHtml.id = docEl.id
        if (docEl.lang) snapHtml.lang = docEl.lang
        if (docEl.dir) snapHtml.dir = docEl.dir
        snapHtml.className = docEl.className ? `ab-snap-html ${docEl.className}` : 'ab-snap-html'
        // Copy exact columnize/expand geometry from docEl.style (NOT resolved computed line-height/letter-spacing!)
        snapHtml.style.cssText = convertRem(docEl.style.cssText)
        snapHtml.style.setProperty('width', docEl.style.width || `${cRect.width}px`, 'important')
        snapHtml.style.setProperty('height', docEl.style.height || `${cRect.height}px`, 'important')
        snapHtml.style.setProperty('overflow', 'visible', 'important')
        snapHtml.style.setProperty('transform', `translateX(${-offset}px)`, 'important')

        const snapBody = document.createElement('div')
        if (doc.body.id) snapBody.id = doc.body.id
        if (doc.body.lang) snapBody.lang = doc.body.lang
        if (doc.body.dir) snapBody.dir = doc.body.dir
        snapBody.className = doc.body.className ? `ab-snap-body ${doc.body.className}` : 'ab-snap-body'
        snapBody.style.cssText = convertRem(doc.body.style.cssText)
        snapBody.innerHTML = doc.body.innerHTML
        for (const el of snapBody.querySelectorAll('style')) el.remove()
        for (const el of snapBody.querySelectorAll('[style*="rem"]')) {
            el.setAttribute('style', convertRem(el.getAttribute('style') ?? ''))
        }

        snapHtml.append(snapBody)
        shadow.append(snapHtml)
        sheet.append(clip)

        const overlayerEl = this.#view?.overlayer?.element
        if (overlayerEl && overlayerEl.childNodes.length > 0) {
            const overlayClip = document.createElement('div')
            Object.assign(overlayClip.style, {
                position: 'absolute',
                left: `${cRect.left - topRect.left}px`,
                top: `${cRect.top - topRect.top}px`,
                width: `${cRect.width}px`,
                height: `${cRect.height}px`,
                overflow: 'hidden',
                pointerEvents: 'none',
            })
            const svgClone = overlayerEl.cloneNode(true)
            svgClone.style.margin = '0'
            svgClone.style.left = '0'
            svgClone.style.top = '0'
            if (!svgClone.style.width || svgClone.style.width === '100%') {
                svgClone.style.overflow = 'visible'
            }
            svgClone.style.transform = `translateX(${-offset}px)`
            overlayClip.append(svgClone)
            sheet.append(overlayClip)
        }
        return sheet
    }
    #getSheetBg() {
        return this.#background.style.background || '#E8E8E8'
    }
    #detachSwipeNodes(s) {
        if (!s) return
        s.underBackdrop?.remove()
        s.currentUnderSheet?.remove()
        s.scrim?.remove()
        s.activeSheet?.remove()
        s.hitShield?.remove()
        s.underBackdrop = null
        s.currentUnderSheet = null
        s.scrim = null
        s.activeSheet = null
        s.hitShield = null
    }
    #abortSwipe() {
        const s = this.#swipe
        if (!s) return
        if (s.settleRaf) cancelAnimationFrame(s.settleRaf)
        if (s.settleFallback) clearTimeout(s.settleFallback)
        this.#swipeToken++
        this.#swipe = null
        this.#suppressRelocate = false
        if (this.#touchState?.mode === 'apple-swipe') this.#touchState.mode = 'ignore'
        if (s.mode === 'next' && !s.loadedSection) {
            const originOffset = this.size * (this.#rtl ? -s.originPage : s.originPage)
            this.#lastPaginatedScroll = originOffset
            this.#container[this.scrollProp] = originOffset
        }
        this.#detachSwipeNodes(s)
    }
    #finalizeCommittedSwipeSync(s) {
        if (s.settleRaf) cancelAnimationFrame(s.settleRaf)
        if (s.settleFallback) clearTimeout(s.settleFallback)
        this.#swipeToken++
        this.#swipe = null
        const target = s.commitTarget
        const offset =
            target === 'next' && !s.loadedSection
                ? this.size * (this.#rtl ? -(s.originPage + 1) : (s.originPage + 1))
                : target === 'prev' && !s.loadedSection
                    ? this.size * (this.#rtl ? -(s.originPage - 1) : (s.originPage - 1))
                    : this.#container[this.scrollProp]
        this.#lastPaginatedScroll = offset
        this.#container[this.scrollProp] = offset
        this.#scrollBounds = [offset, this.atStart ? 0 : this.size, this.atEnd ? 0 : this.size]
        this.#suppressRelocate = false
        this.#afterScroll('page')
        this.#detachSwipeNodes(s)
    }
    swipeStart() {
        if (this.scrolled || this.#vertical || this.#rtl || !this.#view) return false
        if (!this.hasAttribute('apple-sheet-turn')) return false
        this.#syncPaginatedSize(true)

        // If a discrete #turnPage animation is still finishing, clear its overlay and allow immediate swipe
        if (this.#appleTurnNodes.length > 0) {
            this.#clearAppleTurn()
            this.#locked = false
        }
        if (this.#locked) return false

        // If an interactive swipe is already settling...
        if (this.#swipe) {
            const s = this.#swipe
            if (!s.settled) return true
            if (s.commitTarget === 'cancel') {
                if (s.finishing) return false
                // Mid-air catch: cancel spring-back and re-attach sheet directly to fingers!
                if (s.settleRaf) cancelAnimationFrame(s.settleRaf)
                if (s.settleFallback) clearTimeout(s.settleFallback)
                s.settleRaf = 0
                s.settleFallback = 0
                s.settled = false
                s.commitTarget = null
                if (!s.hitShield) {
                    const shield = document.createElement('div')
                    Object.assign(shield.style, {
                        position: 'absolute',
                        inset: '0',
                        zIndex: '25',
                        pointerEvents: 'auto',
                        background: 'transparent',
                    })
                    this.#top.append(shield)
                    s.hitShield = shield
                }
                return true
            }
            // Currently settling a commit (rapid flick-flick): fast-forward if ready!
            if (s.loadedSection && !s.loadedSection.ready) return false
            this.#finalizeCommittedSwipeSync(s)
        }

        const topRect = this.#top.getBoundingClientRect()
        if (topRect.width <= 0) return false

        const token = ++this.#swipeToken
        const shield = document.createElement('div')
        Object.assign(shield.style, {
            position: 'absolute',
            inset: '0',
            zIndex: '25',
            pointerEvents: 'auto',
            background: 'transparent',
        })
        this.#top.append(shield)

        this.#swipe = {
            token,
            width: topRect.width,
            originIndex: this.#index,
            originPage: this.page,
            originPages: this.pages,
            originAtStart: this.atStart,
            originAtEnd: this.atEnd,
            dragX: 0,
            mode: null,
            settled: false,
            finishing: false,
            commitTarget: null,
            settleRaf: 0,
            settleFallback: 0,
            loadingCrossChapter: false,
            currentSnap: null,
            prevSameSnap: null,
            loadedSection: null,
            underBackdrop: null,
            currentUnderSheet: null,
            scrim: null,
            activeSheet: null,
            hitShield: shield,
        }
        return true
    }
    #switchSwipeMode(s, nextMode) {
        if (s.mode === nextMode) return

        // Restore container back to originPage when leaving a same-chapter 'next' peek
        if (s.mode === 'next' && !s.loadedSection) {
            const originOffset = this.size * (this.#rtl ? -s.originPage : s.originPage)
            this.#lastPaginatedScroll = originOffset
            this.#container[this.scrollProp] = originOffset
        }

        // Remove previous mode's visual nodes (keep cached snapshots & hitShield)
        s.underBackdrop?.remove()
        s.currentUnderSheet?.remove()
        s.scrim?.remove()
        s.activeSheet?.remove()
        s.underBackdrop = null
        s.currentUnderSheet = null
        s.scrim = null
        s.activeSheet = null

        s.mode = nextMode
        const sheetShadow = '14px 0 36px rgba(0, 0, 0, 0.22), 1px 0 0 rgba(0, 0, 0, 0.08)'
        const bg = this.#getSheetBg()

        if (nextMode === 'edge-start' || nextMode === 'edge-end') {
            if (!s.currentSnap) s.currentSnap = this.#createAppleSheetSnapshot(s.originPage)
            const under = document.createElement('div')
            Object.assign(under.style, {
                position: 'absolute',
                inset: '0',
                background: bg,
                zIndex: '18',
                pointerEvents: 'none',
            })
            const scrim = document.createElement('div')
            Object.assign(scrim.style, {
                position: 'absolute',
                inset: '0',
                background: '#000',
                opacity: '0.09',
                zIndex: '19',
                pointerEvents: 'none',
            })
            const sheet = s.currentSnap
            if (sheet) {
                Object.assign(sheet.style, {
                    zIndex: '20',
                    boxShadow: sheetShadow,
                    transform: 'translate3d(0, 0, 0)',
                })
                this.#top.append(under, scrim, sheet)
                s.underBackdrop = under
                s.scrim = scrim
                s.activeSheet = sheet
            }
            return
        }

        if (nextMode === 'next') {
            if (!s.currentSnap) s.currentSnap = this.#createAppleSheetSnapshot(s.originPage)
            const sheet = s.currentSnap
            if (!sheet) return

            const scrim = document.createElement('div')
            Object.assign(scrim.style, {
                position: 'absolute',
                inset: '0',
                background: '#000',
                opacity: '0.17',
                zIndex: '19',
                pointerEvents: 'none',
            })
            Object.assign(sheet.style, {
                zIndex: '20',
                boxShadow: sheetShadow,
                transform: 'translate3d(0, 0, 0)',
            })

            const targetPage = s.originPage + 1
            const needsNextSection = targetPage >= s.originPages - 1

            if (!needsNextSection) {
                // Same chapter: instant zero-latency reveal of real next page in #container!
                const nextOffset = targetPage * this.size
                this.#lastPaginatedScroll = nextOffset
                this.#container[this.scrollProp] = nextOffset
                this.#top.append(scrim, sheet)
                s.scrim = scrim
                s.activeSheet = sheet
            } else {
                // Cross-chapter forward peek: place paper backdrop while next chapter loads (~20ms)
                const nextIdx = this.#adjacentIndex(1)
                const under = document.createElement('div')
                Object.assign(under.style, {
                    position: 'absolute',
                    inset: '0',
                    background: bg,
                    zIndex: '18',
                    pointerEvents: 'none',
                })
                this.#top.append(under, scrim, sheet)
                s.underBackdrop = under
                s.scrim = scrim
                s.activeSheet = sheet

                if (nextIdx != null && !s.loadedSection) {
                    this.#suppressRelocate = true
                    s.loadingCrossChapter = true
                    const token = s.token
                    const promise = this.#goTo({ index: nextIdx, anchor: () => 0 }).catch(() => {}).then(() => {
                        if (this.#swipe?.token === token) {
                            s.loadingCrossChapter = false
                            if (s.loadedSection) s.loadedSection.ready = true
                            s.underBackdrop?.remove()
                            s.underBackdrop = null
                            if (s.settled && s.commitTarget === 'next') {
                                this.#emitPageSync(this.#index, this.page, this.pages)
                            }
                        }
                    })
                    s.loadedSection = { dir: 1, index: nextIdx, promise, ready: false }
                }
            }
            return
        }

        if (nextMode === 'prev') {
            const targetPage = s.originPage - 1
            const needsPrevSection = targetPage <= 0

            const scrim = document.createElement('div')
            Object.assign(scrim.style, {
                position: 'absolute',
                inset: '0',
                background: '#000',
                opacity: '0',
                zIndex: '19',
                pointerEvents: 'none',
            })

            if (!needsPrevSection) {
                // Same chapter: #container stays on current page; prevSheet slides in from left!
                if (!s.prevSameSnap) s.prevSameSnap = this.#createAppleSheetSnapshot(targetPage)
                const prevSheet = s.prevSameSnap
                if (!prevSheet) return
                Object.assign(prevSheet.style, {
                    zIndex: '20',
                    boxShadow: sheetShadow,
                    transform: `translate3d(${-s.width}px, 0, 0)`,
                })
                this.#top.append(scrim, prevSheet)
                s.scrim = scrim
                s.activeSheet = prevSheet
            } else {
                // Cross-chapter backward peek: hold current page steady while loading prev chapter's last page!
                if (!s.currentSnap) s.currentSnap = this.#createAppleSheetSnapshot(s.originPage)
                const curUnder = s.currentSnap
                if (curUnder) {
                    Object.assign(curUnder.style, {
                        zIndex: '18',
                        boxShadow: 'none',
                        transform: 'translate3d(0, 0, 0)',
                    })
                }
                const placeholder = document.createElement('div')
                Object.assign(placeholder.style, {
                    position: 'absolute',
                    inset: '0',
                    background: bg,
                    overflow: 'hidden',
                    pointerEvents: 'none',
                    willChange: 'transform',
                    zIndex: '20',
                    boxShadow: sheetShadow,
                    transform: `translate3d(${-s.width}px, 0, 0)`,
                })
                if (curUnder) this.#top.append(curUnder, scrim, placeholder)
                else this.#top.append(scrim, placeholder)
                s.currentUnderSheet = curUnder
                s.scrim = scrim
                s.activeSheet = placeholder

                const prevIdx = this.#adjacentIndex(-1)
                if (prevIdx != null && !s.loadedSection) {
                    this.#suppressRelocate = true
                    s.loadingCrossChapter = true
                    const token = s.token
                    const promise = this.#goTo({ index: prevIdx, anchor: () => 1 }).catch(() => {}).then(() => {
                        if (this.#swipe?.token === token) {
                            s.loadingCrossChapter = false
                            if (s.loadedSection) s.loadedSection.ready = true
                            const realPrev = this.#createAppleSheetSnapshot()
                            if (realPrev && s.activeSheet) {
                                Object.assign(realPrev.style, {
                                    zIndex: '20',
                                    boxShadow: sheetShadow,
                                    transform: s.activeSheet.style.transform,
                                })
                                s.activeSheet.replaceWith(realPrev)
                                s.activeSheet = realPrev
                            }
                            if (s.settled && s.commitTarget === 'prev') {
                                this.#emitPageSync(this.#index, this.page, this.pages)
                            }
                        }
                    })
                    s.loadedSection = { dir: -1, index: prevIdx, promise, ready: false }
                }
            }
        }
    }
    #applySwipeVisuals(s) {
        const W = s.width
        const MAX_SCRIM = 0.17

        if (s.mode === 'next') {
            const x = Math.max(0, Math.min(W, s.dragX))
            const progress = x / W
            if (s.activeSheet) s.activeSheet.style.transform = `translate3d(${-x}px, 0, 0)`
            if (s.scrim) s.scrim.style.opacity = (MAX_SCRIM * (1 - progress)).toFixed(4)
        } else if (s.mode === 'prev') {
            const reveal = Math.max(0, Math.min(W, -s.dragX))
            const progress = reveal / W
            if (s.activeSheet) s.activeSheet.style.transform = `translate3d(${reveal - W}px, 0, 0)`
            if (s.scrim) s.scrim.style.opacity = (MAX_SCRIM * progress).toFixed(4)
        } else if (s.mode === 'edge-start' || s.mode === 'edge-end') {
            const rb = Math.sign(s.dragX) * (1 - 1 / (1 + Math.abs(s.dragX) / 140)) * 56
            if (s.activeSheet) s.activeSheet.style.transform = `translate3d(${-rb}px, 0, 0)`
        }
    }
    swipeMove(deltaX, gain = 1.1) {
        const s = this.#swipe
        if (!s || s.settled) return
        const W = s.width
        let nextX = s.dragX + deltaX * gain

        // If a cross-chapter load already mutated #container for one direction, clamp opposite side at 0
        if (s.loadedSection) {
            if (s.loadedSection.dir === 1) nextX = Math.max(0, nextX)
            else if (s.loadedSection.dir === -1) nextX = Math.min(0, nextX)
        }

        s.dragX = Math.max(-W, Math.min(W, nextX))

        if (s.dragX > 0.5) {
            this.#switchSwipeMode(s, s.originAtEnd ? 'edge-end' : 'next')
        } else if (s.dragX < -0.5) {
            this.#switchSwipeMode(s, s.originAtStart ? 'edge-start' : 'prev')
        }

        if (s.mode) this.#applySwipeVisuals(s)
    }
    swipeEnd(velocityX = 0, gain = 1.1) {
        const s = this.#swipe
        if (!s || s.settled) return

        // Remove transparent hit shield immediately so clicks/selection aren't blocked during glide
        s.hitShield?.remove()
        s.hitShield = null

        const W = s.width
        const distThreshold = Math.min(W * 0.25, 280)
        const vx = velocityX * gain
        let targetX = 0
        let commitTarget = 'cancel'

        if (s.mode === 'next') {
            const flickBack = vx < -0.35
            const projected = s.dragX + vx * 220
            const shouldCommit = !flickBack && (
                s.dragX >= distThreshold ||
                (s.dragX >= 16 && projected >= distThreshold) ||
                (s.dragX >= 10 && vx >= 0.35)
            )
            if (shouldCommit) {
                targetX = W
                commitTarget = 'next'
            }
        } else if (s.mode === 'prev') {
            const reveal = -s.dragX
            const vRight = -vx
            const flickBack = vx > 0.35
            const projected = reveal + vRight * 220
            const shouldCommit = !flickBack && (
                reveal >= distThreshold ||
                (reveal >= 16 && projected >= distThreshold) ||
                (reveal >= 10 && vRight >= 0.35)
            )
            if (shouldCommit) {
                targetX = -W
                commitTarget = 'prev'
            }
        }

        s.settled = true
        s.commitTarget = commitTarget

        // Bind page counter immediately to the commit decision instead of waiting for the 110–320ms glide
        if (commitTarget === 'next' && !s.loadedSection) {
            this.#emitPageSync(s.originIndex, s.originPage + 1, s.originPages)
        } else if (commitTarget === 'prev' && !s.loadedSection) {
            this.#emitPageSync(s.originIndex, s.originPage - 1, s.originPages)
        } else if (commitTarget === 'cancel') {
            this.#emitPageSync(s.originIndex, s.originPage, s.originPages)
        } else if (s.loadedSection?.ready) {
            this.#emitPageSync(this.#index, this.page, this.pages)
        }

        const fromX = s.dragX
        const rem = Math.abs(targetX - fromX)
        const token = s.token

        const clearOnNextPaint = () => {
            const clearTok = this.#appleTurnToken
            const doClear = () => {
                if (clearTok === this.#appleTurnToken) this.#clearAppleTurn()
            }
            if (document.hidden) {
                doClear()
                return
            }
            let done = false
            const once = () => {
                if (done) return
                done = true
                doClear()
            }
            requestAnimationFrame(once)
            setTimeout(once, 50)
        }

        const finish = async () => {
            if (this.#swipe?.token !== token) return
            s.finishing = true
            if (s.settleFallback) {
                clearTimeout(s.settleFallback)
                s.settleFallback = 0
            }

            if (commitTarget === 'cancel') {
                if (s.loadedSection) {
                    // Cross-chapter cancel: restore origin section behind covering sheet before removing overlays
                    await s.loadedSection.promise
                    if (this.#swipe?.token !== token) return
                    await this.#goTo({
                        index: s.originIndex,
                        anchor: s.loadedSection.dir === 1 ? () => 1 : () => 0,
                    })
                    if (this.#swipe?.token !== token) return
                } else if (s.mode === 'next') {
                    const originOffset = this.size * (this.#rtl ? -s.originPage : s.originPage)
                    this.#lastPaginatedScroll = originOffset
                    this.#container[this.scrollProp] = originOffset
                }
                this.#swipe = null
                this.#suppressRelocate = false
                const nodes = [s.underBackdrop, s.currentUnderSheet, s.scrim, s.activeSheet, s.hitShield].filter(Boolean)
                this.#appleTurnNodes.push(...nodes)
                clearOnNextPaint()
                return
            }

            // Commit next or prev!
            if (s.loadedSection) {
                await s.loadedSection.promise
                if (this.#swipe?.token !== token) return
            } else {
                const newPage = commitTarget === 'next' ? s.originPage + 1 : s.originPage - 1
                const offset = this.size * (this.#rtl ? -newPage : newPage)
                this.#lastPaginatedScroll = offset
                this.#container[this.scrollProp] = offset
                this.#scrollBounds = [offset, this.atStart ? 0 : this.size, this.atEnd ? 0 : this.size]
            }

            this.#swipe = null
            this.#suppressRelocate = false
            this.#afterScroll('page')

            // Remove overlay on next animation frame so newly painted live page never flashes
            const nodes = [s.underBackdrop, s.currentUnderSheet, s.scrim, s.activeSheet, s.hitShield].filter(Boolean)
            this.#appleTurnNodes.push(...nodes)
            clearOnNextPaint()
        }

        if (rem < 1 || !s.mode || document.hidden) {
            s.dragX = targetX
            if (s.mode) this.#applySwipeVisuals(s)
            finish()
            return
        }

        const frac = Math.min(1, rem / Math.max(1, W))
        const baseDur = 180 + frac * 160
        const speedBoost = Math.max(0.72, 1 - Math.min(0.28, Math.abs(vx) * 0.16))
        const duration = Math.round(Math.max(160, Math.min(340, baseDur * speedBoost)))
        let startTs = 0

        const step = now => {
            if (this.#swipe?.token !== token || !s.settled) return
            if (document.hidden) {
                s.settleRaf = 0
                s.dragX = targetX
                this.#applySwipeVisuals(s)
                finish()
                return
            }
            if (!startTs) startTs = now
            const t = Math.min(1, (now - startTs) / duration)
            const eased = 1 - Math.pow(1 - t, 3.2)
            s.dragX = fromX + (targetX - fromX) * eased
            this.#applySwipeVisuals(s)
            if (t < 1) {
                s.settleRaf = requestAnimationFrame(step)
            } else {
                s.settleRaf = 0
                finish()
            }
        }
        s.settleRaf = requestAnimationFrame(step)
        s.settleFallback = setTimeout(() => {
            if (this.#swipe?.token !== token || !s.settled) return
            if (s.settleRaf) cancelAnimationFrame(s.settleRaf)
            s.settleRaf = 0
            s.settleFallback = 0
            s.dragX = targetX
            this.#applySwipeVisuals(s)
            finish()
        }, duration + 90)
    }
    async #turnPage(dir, distance) {
        if (this.#swipe) this.#abortSwipe()
        const prev = dir === -1
        if (this.scrolled) {
            const shouldGo = await (prev ? this.#scrollPrev(distance) : this.#scrollNext(distance))
            if (shouldGo) {
                await this.#ensureScrolledBuffer()
                await (prev ? this.#scrollPrev(distance) : this.#scrollNext(distance))
            }
            return
        }
        if (this.#locked) return
        this.#syncPaginatedSize(true)
        if (!this.#vertical && ((prev && this.atStart) || (!prev && this.atEnd))) return

        const useAppleSheet = !this.scrolled && !this.#vertical && this.hasAttribute('apple-sheet-turn')
        if (!useAppleSheet) {
            this.#locked = true
            const shouldGo = await (prev ? this.#scrollPrev(distance) : this.#scrollNext(distance))
            if (shouldGo) await this.#goTo({
                index: this.#adjacentIndex(dir),
                anchor: prev ? () => 1 : () => 0,
            })
            if (shouldGo || !this.hasAttribute('animated')) await wait(100)
            this.#locked = false
            return
        }

        this.#locked = true
        this.#clearAppleTurn()
        const token = this.#appleTurnToken
        const oldSheet = this.#createAppleSheetSnapshot()
        const easing = 'cubic-bezier(0.22, 1, 0.36, 1)'
        const duration = 340
        const sheetShadow = '14px 0 36px rgba(0, 0, 0, 0.22), 1px 0 0 rgba(0, 0, 0, 0.08)'

        if (!prev) {
            // Forward turn (exact Apple Books): old sheet slides left with shadow, revealing dimmed->bright new page
            let scrim = null
            if (oldSheet) {
                scrim = document.createElement('div')
                Object.assign(scrim.style, {
                    position: 'absolute',
                    inset: '0',
                    background: '#000',
                    opacity: '0.17',
                    zIndex: '19',
                    pointerEvents: 'none',
                })
                Object.assign(oldSheet.style, {
                    zIndex: '20',
                    boxShadow: sheetShadow,
                })
                this.#top.append(scrim, oldSheet)
                this.#appleTurnNodes.push(scrim, oldSheet)
            }

            const targetPage = this.page + 1
            const needsNextSection = targetPage >= this.pages - 1
            if (needsNextSection) {
                await this.#goTo({ index: this.#adjacentIndex(1), anchor: () => 0 })
            } else {
                await this.#scrollToPage(targetPage, 'page', false)
            }

            if (token === this.#appleTurnToken && oldSheet && scrim) {
                const anim1 = oldSheet.animate(
                    [{ transform: 'translate3d(0, 0, 0)' }, { transform: 'translate3d(-100%, 0, 0)' }],
                    { duration, easing, fill: 'forwards' }
                )
                scrim.animate(
                    [{ opacity: 0.17 }, { opacity: 0 }],
                    { duration, easing, fill: 'forwards' }
                )
                setTimeout(() => { this.#locked = false }, 110)
                anim1.finished.then(() => {
                    if (token === this.#appleTurnToken) this.#clearAppleTurn()
                }).catch(() => {})
            } else {
                this.#locked = false
            }
        } else {
            // Backward turn (exact Apple Books): new previous sheet slides in from left over dimming old page
            let scrim = null
            if (oldSheet) {
                scrim = document.createElement('div')
                Object.assign(scrim.style, {
                    position: 'absolute',
                    inset: '0',
                    background: '#000',
                    opacity: '0',
                    zIndex: '20',
                    pointerEvents: 'none',
                })
                oldSheet.style.zIndex = '19'
                this.#top.append(oldSheet, scrim)
                this.#appleTurnNodes.push(oldSheet, scrim)
            }

            const targetPage = this.page - 1
            const needsPrevSection = targetPage <= 0
            if (needsPrevSection) {
                await this.#goTo({ index: this.#adjacentIndex(-1), anchor: () => 1 })
            } else {
                await this.#scrollToPage(targetPage, 'page', false)
            }

            const newSheet = token === this.#appleTurnToken ? this.#createAppleSheetSnapshot() : null
            if (token === this.#appleTurnToken && newSheet && scrim) {
                Object.assign(newSheet.style, {
                    zIndex: '21',
                    transform: 'translate3d(-100%, 0, 0)',
                    boxShadow: sheetShadow,
                })
                this.#top.append(newSheet)
                this.#appleTurnNodes.push(newSheet)

                const anim1 = newSheet.animate(
                    [{ transform: 'translate3d(-100%, 0, 0)' }, { transform: 'translate3d(0, 0, 0)' }],
                    { duration, easing, fill: 'forwards' }
                )
                scrim.animate(
                    [{ opacity: 0 }, { opacity: 0.17 }],
                    { duration, easing, fill: 'forwards' }
                )
                setTimeout(() => { this.#locked = false }, 110)
                anim1.finished.then(() => {
                    if (token === this.#appleTurnToken) this.#clearAppleTurn()
                }).catch(() => {})
            } else {
                if (token === this.#appleTurnToken) this.#clearAppleTurn()
                this.#locked = false
            }
        }
    }
    prev(distance) {
        return this.#turnPage(-1, distance)
    }
    next(distance) {
        return this.#turnPage(1, distance)
    }
    prevSection() {
        return this.goTo({ index: this.#adjacentIndex(-1) })
    }
    nextSection() {
        return this.goTo({ index: this.#adjacentIndex(1) })
    }
    firstSection() {
        const index = this.sections.findIndex(section => section.linear !== 'no')
        return this.goTo({ index })
    }
    lastSection() {
        const index = this.sections.findLastIndex(section => section.linear !== 'no')
        return this.goTo({ index })
    }
    getContents() {
        if (this.scrolled && this.#views.length) {
            return this.#views
                .filter(e => e.view.document)
                .map(e => ({
                    index: e.index,
                    overlayer: e.view.overlayer,
                    doc: e.view.document,
                }))
        }
        if (this.#view) return [{
            index: this.#index,
            overlayer: this.#view.overlayer,
            doc: this.#view.document,
        }]
        return []
    }
    #applyStylesToDoc(doc) {
        if (!doc || this.#styles == null) return
        const $$styles = this.#styleMap.get(doc)
        if (!$$styles) return
        const [$beforeStyle, $style] = $$styles
        if (Array.isArray(this.#styles)) {
            const [beforeStyle, style] = this.#styles
            $beforeStyle.textContent = beforeStyle
            $style.textContent = style
        } else $style.textContent = this.#styles
    }
    setStyles(styles) {
        this.#styles = styles
        if (this.scrolled && this.#views.length) this.#shouldReanchorScrolled = true
        const views = this.scrolled && this.#views.length
            ? this.#views.map(e => e.view)
            : (this.#view ? [this.#view] : [])
        for (const view of views) {
            if (!view?.document) continue
            this.#applyStylesToDoc(view.document)
            // needed because the resize observer doesn't work in Firefox
            view.document.fonts?.ready?.then(() => view.expand())
        }

        if (this.#view?.document) {
            // NOTE: needs `requestAnimationFrame` in Chromium
            requestAnimationFrame(() => {
                if (this.#view?.document)
                    this.#background.style.background = getBackground(this.#view.document)
            })
        }
    }
    focusView() {
        this.#view?.document?.defaultView?.focus()
    }
    destroy() {
        this.#abortSwipe()
        this.#flushParkedViews()
        this.#clearAppleTurn()
        if (this.#scrollRaf) cancelAnimationFrame(this.#scrollRaf)
        if (this.#scrollRelocateTimer) clearTimeout(this.#scrollRelocateTimer)
        this.#observer.disconnect()
        if (this.#views.length) {
            this.#clearScrolledViews(-1)
            this.#view = null
        } else if (this.#view) {
            const doc = this.#view.document
            this.#view.destroy()
            this.#view = null
            if (doc) this.#styleMap.delete(doc)
            this.sections?.[this.#index]?.unload?.()
        }
        this.#mediaQuery.removeEventListener('change', this.#mediaQueryListener)
        window.removeEventListener('blur', this.#windowBlurListener)
        document.removeEventListener('visibilitychange', this.#visibilityChangeListener)
    }
}

customElements.define('foliate-paginator', Paginator)
