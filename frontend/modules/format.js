// Presentation helpers with no knowledge of the workspace.

/**
 * A day as YYYY-MM-DD where the person is.
 *
 * toISOString() gives the UTC date, which is yesterday or tomorrow for part of
 * every day in most of the world: the calendar marked the wrong "today", and a
 * sprint could read as finished in the evening before it had.
 */
/**
 * The two ways a date is shown anywhere in Arc: "Wed, 9 Dec" for a day and
 * "Wed, 9 Dec, 18:49" for a moment. The year appears only when it is not this
 * one. Raw 2026-12-09 and seconds-precision stamps read as system output.
 */
const sameYear = (date) => date.getFullYear() === new Date().getFullYear();
export const dayLabel = (value) => {
  if (!value) return '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(sameYear(date) ? {} : { year: 'numeric' }),
  });
};
export const momentLabel = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${dayLabel(value)}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
};

export const localDay = (at = new Date(), timeZone = '') => {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(at);
      const value = (type) => parts.find((part) => part.type === type).value;
      return `${value('year')}-${value('month')}-${value('day')}`;
    } catch {
      /* A legacy workspace may have an invalid timezone. */
    }
  }
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
};
export const uid = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
export const initials = (name) =>
  name
    .split(' ')
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
// A select is as wide as its longest option in some engines (Linux WebKit),
// whatever its CSS says, so long names are shortened inside options.
export const optionLabel = (name, max = 28) =>
  name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name;
export const html = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character],
  );

/** Absolute external destinations only; HTML escaping does not make a URL safe. */
export const safeExternalUrl = (value) => {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
};

/** Authenticator handoff may use otpauth, but ordinary URL escaping is not a scheme check. */
export const safeAuthenticatorUrl = (value) => {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    const secret = url.searchParams.get('secret') || '';
    const algorithms = ['SHA1', 'SHA256', 'SHA512'];
    const allowed = ['secret', 'issuer', 'algorithm', 'digits', 'period'];
    if (
      url.protocol !== 'otpauth:' ||
      url.hostname !== 'totp' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !/^\/Arc%3A/i.test(url.pathname) ||
      url.searchParams.getAll('secret').length !== 1 ||
      url.searchParams.getAll('issuer').length !== 1 ||
      url.searchParams.get('issuer') !== 'Arc' ||
      !/^[A-Z2-7]{16,128}$/i.test(secret) ||
      [...url.searchParams.keys()].some(
        (key, index, keys) => !allowed.includes(key) || keys.indexOf(key) !== index,
      ) ||
      (url.searchParams.has('algorithm') &&
        !algorithms.includes(url.searchParams.get('algorithm'))) ||
      (url.searchParams.has('digits') && !['6', '8'].includes(url.searchParams.get('digits'))) ||
      (url.searchParams.has('period') && !/^[1-9]\d{0,2}$/.test(url.searchParams.get('period')))
    )
      return '';
    return url.href;
  } catch {
    return '';
  }
};

/** Avatar values are server-owned raster data URLs, never arbitrary image URLs. */
export const safeAvatarDataUrl = (value) =>
  typeof value === 'string' &&
  value.length <= 60_000 &&
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value
    : '';

const decodeHtmlText = (value) =>
  value.replace(
    /&amp;|&quot;|&#039;|&lt;|&gt;/g,
    (entity) => ({ '&amp;': '&', '&quot;': '"', '&#039;': "'", '&lt;': '<', '&gt;': '>' })[entity],
  );
/**
 * Toasts, held in a list rather than loose in the document.
 *
 * render() replaces the whole body, so a toast appended directly to it was
 * destroyed by the next repaint -- which the sync after every save triggers a
 * moment later. Every confirmation in the product was flashing and vanishing.
 */
const toasts = [];

export const paintToasts = () => {
  // A notification may outlive a replaced page (notably during test teardown
  // or a native window close). Its timer may still clean the in-memory queue,
  // but there is no document left to repaint.
  if (typeof document === 'undefined' || !document.body) return;
  let host = document.querySelector('#toasts');
  if (!toasts.length) {
    host?.remove();
    return;
  }
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  host.innerHTML = toasts
    .map(
      (toast) =>
        `<div class="toast">${html(toast.message)}${toast.undo ? `<button type="button" class="toast-undo" data-undo="${toast.id}">Undo</button>` : ''}</div>`,
    )
    .join('');
};

const dismiss = (toast) => {
  const index = toasts.indexOf(toast);
  if (index > -1) toasts.splice(index, 1);
  paintToasts();
};

/** How long a toast offering Undo stays: long enough to notice and reach it. */
export const UNDO_MS = 7000;

/**
 * Say something briefly. With `undo`, the toast offers to take the change back
 * for a few seconds; pressing it runs `undo` and the toast goes.
 */
export const notify = (message, undo = null) => {
  const toast = { id: uid('toast'), message, undo };
  toasts.push(toast);
  paintToasts();
  setTimeout(() => dismiss(toast), undo ? UNDO_MS : 4000);
};

// One listener for every toast's Undo: the toasts are repainted, not rebound.
document.addEventListener('click', (event) => {
  const button = event.target.closest?.('[data-undo]');
  const toast = button && toasts.find((item) => item.id === button.dataset.undo);
  if (!toast) return;
  dismiss(toast);
  toast.undo();
});

/**
 * A little Markdown, safely. Everything is escaped first and a few marks are
 * turned back into formatting afterwards, so nothing anyone writes becomes
 * markup of their choosing. Links go only to web and mail addresses; images
 * only to this server's attachments, so a comment cannot load a tracker.
 *
 * Paragraphs, line breaks, - and 1. lists, # headings, > quotes, ``` blocks,
 * `code`, **bold**, *italic*, [links](https://…), bare https:// addresses and
 * pasted images.
 */
export const markdown = (text) => {
  const held = [];
  const hold = (markup) => `\u0000${held.push(markup) - 1}\u0000`;
  const inline = (line) =>
    html(line)
      .replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`))
      .replace(/!\[([^\]]*)\]\(\/attachments\/([0-9a-f-]{36})\)/g, (_, alt, id) =>
        hold(`<img data-private-attachment="${id}" alt="${alt}" loading="lazy" />`),
      )
      .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (_, label, href) => {
        const decoded = decodeHtmlText(href);
        const destination =
          safeExternalUrl(decoded) || (/^mailto:[^?#\s]+$/i.test(decoded) ? decoded : '');
        return destination
          ? hold(
              `<a href="${html(destination)}" target="_blank" rel="noopener noreferrer">${label}</a>`,
            )
          : hold(`[${label}](${href})`);
      })
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, before, href) => {
        const destination = safeExternalUrl(decodeHtmlText(href));
        return destination
          ? `${before}${hold(`<a href="${html(destination)}" target="_blank" rel="noopener noreferrer">${html(destination)}</a>`)}`
          : `${before}${href}`;
      })
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>');
  const blocks = [];
  const prose = (part) => {
    let list = null;
    let lines = [];
    const flush = () => {
      if (lines.length) blocks.push(`<p>${lines.map(inline).join('<br />')}</p>`);
      if (list) blocks.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`);
      lines = [];
      list = null;
    };
    for (const line of part.split('\n')) {
      const bullet = line.match(/^\s*(?:[-*]|(\d+)\.)\s+(.*)$/);
      const heading = line.match(/^(#{1,3})\s+(.*)$/);
      const quote = line.match(/^>\s?(.*)$/);
      if (bullet) {
        const tag = bullet[1] ? 'ol' : 'ul';
        if (!list || list.tag !== tag) {
          flush();
          list = { tag, items: [] };
        }
        list.items.push(`<li>${inline(bullet[2])}</li>`);
      } else if (heading) {
        flush();
        blocks.push(`<h${heading[1].length + 2}>${inline(heading[2])}</h${heading[1].length + 2}>`);
      } else if (quote) {
        flush();
        blocks.push(`<blockquote>${inline(quote[1])}</blockquote>`);
      } else if (!line.trim()) flush();
      else {
        if (list) flush();
        lines.push(line);
      }
    }
    flush();
  };
  String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split(/```[\w-]*\n?([\s\S]*?)```/)
    .forEach((part, index) => {
      if (index % 2) blocks.push(`<pre><code>${html(part.replace(/\n$/, ''))}</code></pre>`);
      else prose(part);
    });
  return blocks.join('').replace(/\u0000(\d+)\u0000/g, (_, index) => held[Number(index)]);
};

/** Text with its Markdown marks taken out, for a one-line preview. */
export const plainText = (text) =>
  String(text ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\w-]*|[*`]|^\s*(?:#{1,3}|>|[-*]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
