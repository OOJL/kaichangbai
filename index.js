// Greeting Browser for SillyTavern. Everything stays in the browser.
const NS = 'oojl-greeting-browser';
const STORAGE_KEY = NS + ':v1';
const LENGTHS = [150, 300, 600, 1200];
const PREF_DEFAULTS = { length: 300, clean: true, favorites: {}, recent: {} };
const EMPTY = Object.freeze([]);
const $doc = document;
let preferences = loadPreferences();
let panel = null;
let opener = null;
let busy = false;
let refreshFrame = 0;

function context() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function loadPreferences() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return {
            length: LENGTHS.includes(saved.length) ? saved.length : 300,
            clean: saved.clean !== false,
            favorites: saved.favorites && typeof saved.favorites === 'object' ? saved.favorites : {},
            recent: saved.recent && typeof saved.recent === 'object' ? saved.recent : {},
        };
    } catch {
        return { ...PREF_DEFAULTS, favorites: {}, recent: {} };
    }
}

function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch { /* Private storage can be disabled. */ }
}

function fingerprint(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    }
    return (hash >>> 0).toString(36) + ':' + value.length;
}

function characterKey(ctx) {
    const char = ctx.characters?.[ctx.characterId];
    return 'character:' + String(char?.avatar || char?.data?.name || char?.name || ctx.characterId);
}

// The active greeting swipes are the authoritative source: ST has already
// applied the card's output regex, and the indices match the native counter.
function getState() {
    const ctx = context();
    const message = ctx?.chat?.[0];
    if (!ctx || ctx.groupId || !message || message.is_user || message.is_system ||
        message.extra?.isSmallSys || message.extra?.swipeable === false) return null;
    const swipes = Array.isArray(message.swipes) ? message.swipes : EMPTY;
    if (swipes.length < 2 || !swipes.every(text => typeof text === 'string')) return null;
    const current = Number(message.swipe_id ?? 0);
    if (!Number.isInteger(current) || current < 0 || current >= swipes.length) return null;
    return {
        ctx, message, swipes: [...swipes], current,
        key: characterKey(ctx), name: ctx.characters?.[ctx.characterId]?.name || ctx.name2 || '当前角色',
        chatId: String(ctx.chatId ?? ''),
        writable: ctx.chat.length === 1 && !ctx.chatMetadata?.tainted,
    };
}

function sameChat(a, b) {
    return !!a && !!b && a.key === b.key && a.chatId === b.chatId && a.message === b.message;
}

// Inert template: no remote images, scripts, events, CSS or macros are executed.
// The preview is always inserted via textContent, never as live HTML.
function cleanText(raw) {
    let text = raw.replace(/\r\n?/g, '\n')
        .replace(/<!--[^]*?-->/g, '')
        .replace(/```[^]*?```/g, '\n')
        .replace(/~~~[^]*?~~~/g, '\n')
        .replace(/<(script|style|iframe|svg|object|video|audio|head|template|pre)(?:\s[^>]*)?>[^]*?<\/\1\s*>/gi, '\n')
        .replace(/<(status|statusbar|status_bar|statusblock|statusplaceholder|status_box|状态栏|状态|角色状态|UpdateVariable|thinking|think|CG|JG|图片|image|插图)(?:\s[^>]*)?>[^]*?<\/\1\s*>/gi, '\n')
        .replace(/<\s*(?:CG|JG|图片|image|插图)(?:\s+[^>]*?)?\s*\/?>/gi, '')
        .replace(/!\[[^\]]*\]\([^\n)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^\n)]*\)/g, '$1')
        .replace(/\{\{(?:setvar|addvar|incvar|decvar|setglobalvar|addglobalvar)::[^}]*\}\}/gi, '')
        .replace(/<\/?(?:p|div|section|article|br|blockquote|h[1-6]|li|tr|hr|pre)(?:\s[^>]*)?\s*\/?>/gi, '\n');

    const template = $doc.createElement('template');
    template.innerHTML = text;
    template.content.querySelectorAll('script,style,iframe,svg,object,video,audio,head,template,pre').forEach(node => node.remove());
    text = template.content.textContent || '';
    return text.replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/^\s*#{1,6}\s+/gm, '')
        .replace(/^[ \t]+|[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function excerpt(text, length) {
    const chars = Array.from(text);
    if (chars.length <= length) return text;
    return chars.slice(0, length).join('').trimEnd() + '…';
}

function titleOf(text, index) {
    const first = text.split('\n').find(line => line.trim())?.trim() || '';
    return first ? excerpt(first, 48) : (index === 0 ? '主开场白' : '备选开场白');
}

function el(tag, className = '', text = '') {
    const node = $doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(label, className = '') {
    const node = el('button', className, label);
    node.type = 'button';
    return node;
}

function isVisible(node) {
    if (!node || !node.isConnected || !node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.pointerEvents !== 'none';
}

function firstMessageNode() {
    return $doc.querySelector('#chat .mes[mesid="0"]');
}

function generationActive() {
    return !!$doc.querySelector('body[data-generating="true"], body[data-swiping="true"]') ||
        isVisible($doc.querySelector('#mes_stop'));
}

function canSelect(state) {
    if (!state?.writable || generationActive() || !firstMessageNode()) return false;
    if (typeof state.ctx.swipe?.isAllowed === 'function') return state.ctx.swipe.isAllowed();
    return isVisible(firstMessageNode()?.querySelector('.swipe_left')) ||
        isVisible(firstMessageNode()?.querySelector('.swipe_right'));
}

function notify(message, error = false) {
    const toast = globalThis.toastr;
    if (typeof toast?.[error ? 'warning' : 'success'] === 'function') {
        toast[error ? 'warning' : 'success'](message, '开场白浏览器');
    } else {
        console[error ? 'warn' : 'info']('[开场白浏览器] ' + message);
    }
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// Native direct jump when supported. Older ST builds get safe, sequential
// native clicks; each hop is checked, and never overswipes into generation.
async function selectGreeting(original, target, onProgress) {
    const verify = () => {
        const now = getState();
        if (!sameChat(original, now) || !now.writable ||
            now.swipes.length !== original.swipes.length ||
            now.swipes[target] !== original.swipes[target]) {
            throw new Error('聊天或开场白已经变化，请重新打开列表。');
        }
        return now;
    };
    let now = verify();
    if (!Number.isInteger(target) || target < 0 || target >= now.swipes.length) throw new Error('开场白编号无效。');
    if (now.current === target) return;
    if (!canSelect(now)) throw new Error('目前无法切换。请启用酒馆的 Swipe 功能并停止生成。');
    if (typeof now.ctx.swipe?.to === 'function') {
        await now.ctx.swipe.to(null, target > now.current ? 'right' : 'left', {
            message: now.message, forceMesId: 0, forceSwipeId: target, forceDuration: 0,
        });
        now = verify();
        if (now.current !== target) throw new Error('酒馆没有完成切换，请检查 Swipe 是否启用。');
        onProgress?.(now.current);
        return;
    }

    while (now.current !== target) {
        if (!canSelect(now)) throw new Error('酒馆的切换按钮目前不可用。');
        const direction = target > now.current ? 'right' : 'left';
        const next = now.current + (direction === 'right' ? 1 : -1);
        if (next < 0 || next >= now.swipes.length) throw new Error('无法安全切换到此编号。');
        const arrow = firstMessageNode()?.querySelector('.swipe_' + direction);
        if (!isVisible(arrow)) throw new Error('旧版酒馆的切换按钮未启用。');
        const source = now.ctx.eventSource;
        const event = now.ctx.eventTypes?.MESSAGE_SWIPED;
        const canListen = !!event && typeof source?.on === 'function' &&
            typeof source?.removeListener === 'function';
        let completed = false;
        const onSwipe = id => { if (Number(id) === 0) completed = true; };
        if (canListen) source.on(event, onSwipe);
        try {
            arrow.click();

            // Legacy core sets swipe_id before its animations and event
            // listeners have completed. Wait for its own completion event.
            const deadline = Date.now() + 8000;
            let settled = false;
            do {
                await sleep(60);
                now = verify();
                settled = now.current === next && now.message.mes === now.swipes[next] &&
                    !generationActive() && (!canListen || completed);
                if (settled) break;
            } while (Date.now() < deadline);
            if (!settled) throw new Error('酒馆未完成原生切换，已停止。');
            // Give the native handler time to complete its save scheduling.
            await sleep(canListen ? 80 : 450);
        } finally {
            if (canListen) source.removeListener(event, onSwipe);
        }
        now = verify();
        if (now.current !== next) throw new Error('切换过程被打断。');
        onProgress?.(now.current);
    }
}

function favoriteSet(key) {
    return new Set(Array.isArray(preferences.favorites[key]) ? preferences.favorites[key] : []);
}

function closePanel(force = false) {
    if (busy && !force) return;
    panel?.overlay.remove();
    panel = null;
    opener?.focus();
    opener = null;
}

function openPanel() {
    const initial = getState();
    if (!initial) return;
    if (panel) closePanel();
    if (panel || busy) return;

    opener = $doc.activeElement;
    const overlay = el('div', NS + '-overlay');
    const dialog = el('section', NS + '-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '开场白浏览器');
    const header = el('header', NS + '-header');
    const heading = el('div');
    heading.append(el('h2', '', '开场白浏览器'), el('div', NS + '-subtitle', initial.name + ' · 共 ' + initial.swipes.length + ' 个开场白'));
    const close = button('×', NS + '-close');
    close.setAttribute('aria-label', '关闭');
    close.addEventListener('click', () => closePanel());
    header.append(heading, close);

    const controls = el('div', NS + '-controls');
    const search = el('input', NS + '-search');
    search.type = 'search';
    search.placeholder = '搜索编号、人物、地点或正文…';
    search.setAttribute('aria-label', '搜索开场白');
    const tools = el('div', NS + '-tools');
    const favoritesToggle = button('☆ 收藏');
    favoritesToggle.setAttribute('aria-pressed', 'false');
    const length = el('select');
    length.setAttribute('aria-label', '预览长度');
    for (const n of LENGTHS) {
        const option = el('option', '', n + ' 字');
        option.value = String(n);
        length.append(option);
    }
    length.value = String(preferences.length);
    const cleanLabel = el('label', NS + '-checkbox');
    const clean = el('input'); clean.type = 'checkbox'; clean.checked = preferences.clean;
    cleanLabel.append(clean, el('span', '', '清理代码'));
    tools.append(favoritesToggle, length, cleanLabel);
    controls.append(search, tools);

    const status = el('div', NS + '-status');
    status.setAttribute('role', 'status');
    const list = el('div', NS + '-list');
    const footer = el('footer', NS + '-footer');
    footer.append(el('span', '', '预览不会执行脚本或加载图片。'), button('返回聊天', NS + '-back'));
    footer.lastElementChild.addEventListener('click', () => closePanel());
    dialog.append(header, controls, status, list, footer);
    overlay.append(dialog);
    overlay.addEventListener('click', e => { if (e.target === overlay) closePanel(); });
    $doc.body.append(overlay);

    const entries = initial.swipes.map((raw, i) => {
        const cleaned = cleanText(raw);
        return { index: i, raw, cleaned, title: titleOf(cleaned || raw, i), id: fingerprint(raw) };
    });
    let favoritesOnly = false;
    const expanded = new Set();
    let favs = favoriteSet(initial.key);
    panel = { overlay, dialog, initial, refresh: render, search };

    function render() {
        if (panel?.overlay !== overlay) return;
        if (busy) return;
        const current = getState();
        if (!sameChat(initial, current)) return closePanel();
        const query = search.value.trim().toLowerCase();
        const filtered = entries.filter(item => {
            if (favoritesOnly && !favs.has(item.id)) return false;
            if (!query) return true;
            const num = query.match(/^#?(\d+)$/);
            if (num) return Number(num[1]) === item.index + 1;
            return (item.title + '\n' + item.cleaned + '\n' + item.raw).toLowerCase().includes(query);
        });
        status.textContent = '显示 ' + filtered.length + ' / ' + entries.length +
            ' · 当前 #' + (current.current + 1) +
            (current.writable ? '' : ' · 已有对话，当前仅浏览');
        const selectable = canSelect(current);
        if (current.writable && !selectable) status.textContent += ' · 启用 Swipe 后可切换';
        const scrollTop = list.scrollTop;
        const fragment = $doc.createDocumentFragment();
        for (const item of filtered) {
            const card = el('article', NS + '-card');
            const active = item.index === current.current;
            if (active) card.classList.add('is-active');
            const top = el('div', NS + '-card-top');
            const labels = el('div', NS + '-labels');
            labels.append(el('span', NS + '-number', '#' + String(item.index + 1).padStart(2, '0')));
            if (item.index === 0) labels.append(el('span', NS + '-chip', '首项'));
            if (active) labels.append(el('span', NS + '-chip active', '当前'));
            if (preferences.recent[initial.key] === item.id) labels.append(el('span', NS + '-chip', '上次选择'));
            const star = button(favs.has(item.id) ? '★' : '☆', NS + '-star');
            star.title = favs.has(item.id) ? '取消收藏' : '收藏';
            star.setAttribute('aria-label', star.title);
            star.setAttribute('aria-pressed', String(favs.has(item.id)));
            star.addEventListener('click', () => {
                favs.has(item.id) ? favs.delete(item.id) : favs.add(item.id);
                preferences.favorites[initial.key] = [...favs];
                persist();
                render();
            });
            top.append(labels, star);
            const heading = el('h3', '', item.title);
            const body = el('div', NS + '-text');
            const text = (preferences.clean ? item.cleaned : item.raw) || '（预览为空，可关闭“清理代码”查看原文）';
            body.textContent = expanded.has(item.index) ? text : excerpt(text, preferences.length);
            const actions = el('div', NS + '-actions');
            const expand = button(expanded.has(item.index) ? '收起全文' : '展开全文');
            expand.hidden = Array.from(text).length <= preferences.length && !expanded.has(item.index);
            expand.setAttribute('aria-expanded', String(expanded.has(item.index)));
            expand.addEventListener('click', () => {
                if (expanded.has(item.index)) expanded.delete(item.index); else expanded.add(item.index);
                render();
            });
            const select = button(active ? '正在使用' : '选择此开场白', NS + '-primary');
            select.disabled = active || !selectable;
            select.addEventListener('click', () => choose(item));
            actions.append(expand, select);
            card.append(top, heading, body, actions);
            fragment.append(card);
        }
        if (!filtered.length) fragment.append(el('p', NS + '-empty', '没有匹配的开场白。'));
        list.replaceChildren(fragment);
        list.scrollTop = scrollTop;
    }

    async function choose(item) {
        if (busy) return;
        busy = true;
        overlay.classList.add('is-busy');
        for (const control of dialog.querySelectorAll('button, input, select')) control.disabled = true;
        status.textContent = '正在切换到 #' + (item.index + 1) + '…';
        try {
            await selectGreeting(initial, item.index, index => {
                status.textContent = '正在切换：#' + (index + 1) + ' / #' + (item.index + 1);
            });
            preferences.recent[initial.key] = item.id;
            persist();
            notify('已选择开场白 #' + (item.index + 1));
            closePanel(true);
        } catch (error) {
            notify(error?.message || '切换失败，请重试。', true);
            if (panel) {
                overlay.classList.remove('is-busy');
                for (const control of dialog.querySelectorAll('button, input, select')) control.disabled = false;
            }
        } finally {
            busy = false;
            panel?.refresh();
            scheduleRefresh();
        }
    }

    search.addEventListener('input', render);
    favoritesToggle.addEventListener('click', () => {
        favoritesOnly = !favoritesOnly;
        favoritesToggle.classList.toggle('is-on', favoritesOnly);
        favoritesToggle.setAttribute('aria-pressed', String(favoritesOnly));
        render();
    });
    length.addEventListener('change', () => { preferences.length = Number(length.value); persist(); render(); });
    clean.addEventListener('change', () => { preferences.clean = clean.checked; persist(); render(); });
    render();
    search.focus();
}

function refresh() {
    refreshFrame = 0;
    const state = getState();
    const message = firstMessageNode();
    let launch = message?.querySelector('.' + NS + '-launch');
    if (!state || !message) {
        launch?.remove();
        if (panel && !busy) closePanel();
        return;
    }
    if (!launch) {
        const anchor = message.querySelector('.mes_block .mes_text') || message.querySelector('.mes_text');
        if (!anchor) return;
        launch = button('', NS + '-launch');
        launch.addEventListener('click', openPanel);
        anchor.before(launch);
    }
    const label = '☰ 浏览开场白 (' + (state.current + 1) + '/' + state.swipes.length + ')';
    if (launch.textContent !== label) launch.textContent = label;
    if (panel && !sameChat(panel.initial, state) && !busy) closePanel();
}

function scheduleRefresh() {
    if (!refreshFrame) refreshFrame = requestAnimationFrame(refresh);
}

function start() {
    const chatRoot = $doc.querySelector('#chat');
    if (!chatRoot) return setTimeout(start, 500);
    new MutationObserver(scheduleRefresh).observe(chatRoot, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['mesid'],
    });
    const ctx = context();
    for (const event of ['CHAT_CHANGED', 'CHAT_CREATED', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED',
        'CHARACTER_MESSAGE_RENDERED', 'MESSAGE_DELETED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) {
        const name = ctx?.eventTypes?.[event];
        if (name) ctx.eventSource?.on(name, () => {
            scheduleRefresh();
            if (panel && !busy) panel.refresh();
        });
    }
    $doc.addEventListener('keydown', event => {
        if (!panel) return;
        if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            event.stopPropagation();
            closePanel();
        }
        if (event.key === 'Tab') {
            const focusable = Array.from(panel.dialog.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled])'));
            if (!focusable.length) { event.preventDefault(); return; }
            const first = focusable[0], last = focusable[focusable.length - 1];
            if (event.shiftKey && ($doc.activeElement === first || !panel.dialog.contains($doc.activeElement))) {
                event.preventDefault(); last.focus();
            } else if (!event.shiftKey && ($doc.activeElement === last || !panel.dialog.contains($doc.activeElement))) {
                event.preventDefault(); first.focus();
            }
        }
    }, true);
    scheduleRefresh();
    // Some extensions replace the chat DOM or restore it without emitting ST
    // events. Refresh is cheap and also recovers a temporarily missing button.
    setInterval(scheduleRefresh, 1200);
}

if ($doc.readyState === 'loading') $doc.addEventListener('DOMContentLoaded', start, { once: true });
else start();
