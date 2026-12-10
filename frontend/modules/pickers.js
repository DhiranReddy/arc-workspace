/**
 * Date, time, date-and-time and month fields in the app's own style.
 *
 * The native input stays in the form, visually hidden, and keeps the value:
 * forms, validation and code that reads or sets `.value` work unchanged. A
 * button shows the value and opens a calendar or a list of times; choosing
 * one writes the input and fires its input and change events.
 */

const KINDS = ['date', 'time', 'datetime-local', 'month'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (text) => (text ? new Date(`${text.slice(0, 10)}T12:00:00`) : null);

const label = (input) => {
  const { value, type } = input;
  if (!value) {
    return {
      date: 'Choose a date',
      time: input.required ? 'Choose a time' : 'Off',
      'datetime-local': 'Choose a date and time',
      month: 'Choose a month',
    }[type];
  }
  if (type === 'time') return value.slice(0, 5);
  if (type === 'month')
    return new Date(`${value}-01T12:00:00`).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });
  const day = parseDay(value).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return type === 'date' ? day : `${day}, ${value.slice(11, 16)}`;
};

const ICON = {
  time: '<path d="M10 5.5V10l3 2"/><circle cx="10" cy="10" r="7"/>',
  other:
    '<rect x="3.5" y="4.5" width="13" height="12" rx="2"/><path d="M3.5 8.5h13M7 3v3M13 3v3"/>',
};
const glyph = (type) =>
  `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">${type === 'time' ? ICON.time : ICON.other}</svg>`;

let open = null;
const close = (focus = true) => {
  if (!open) return;
  const { pop, button } = open;
  open = null;
  pop.remove();
  button.setAttribute('aria-expanded', 'false');
  if (focus) button.focus();
};

const write = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
};

/** A month of days, Monday first, honouring the input's min and max. */
const calendar = (input, shown, chosen, pick) => {
  const min = input.min?.slice(0, 10) || '';
  const max = input.max?.slice(0, 10) || '';
  const first = new Date(shown.getFullYear(), shown.getMonth(), 1, 12);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate();
  const today = iso(new Date());
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push('<span></span>');
  for (let day = 1; day <= days; day += 1) {
    const date = iso(new Date(shown.getFullYear(), shown.getMonth(), day, 12));
    const off = (min && date < min) || (max && date > max);
    cells.push(
      `<button type="button" data-day="${date}"${off ? ' disabled' : ''} class="${[date === chosen ? 'chosen' : '', date === today ? 'today' : ''].join(' ').trim()}" aria-label="${parseDay(date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}"${date === chosen ? ' aria-pressed="true"' : ''}>${day}</button>`,
    );
  }
  const title = shown.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const names = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' }),
  );
  const node = document.createElement('div');
  node.className = 'picker-calendar';
  node.innerHTML = `<div class="picker-head"><button type="button" data-step="-1" aria-label="Previous month">‹</button><b>${title}</b><button type="button" data-step="1" aria-label="Next month">›</button></div><div class="picker-grid">${names.map((n) => `<i>${n}</i>`).join('')}${cells.join('')}</div>`;
  node.addEventListener('click', (event) => {
    const step = event.target.closest('[data-step]');
    if (step) {
      event.stopPropagation();
      node.replaceWith(
        calendar(
          input,
          new Date(shown.getFullYear(), shown.getMonth() + Number(step.dataset.step), 1, 12),
          chosen,
          pick,
        ),
      );
      return;
    }
    const day = event.target.closest('[data-day]');
    if (day && !day.disabled) pick(day.dataset.day);
  });
  return node;
};

/** Every quarter hour, the chosen one scrolled into view. */
const times = (chosen, pick) => {
  const node = document.createElement('div');
  node.className = 'picker-times';
  node.setAttribute('role', 'listbox');
  node.innerHTML = Array.from({ length: 96 }, (_, i) => {
    const value = `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`;
    return `<button type="button" role="option" data-time="${value}"${value === chosen ? ' class="chosen" aria-selected="true"' : ''}>${value}</button>`;
  }).join('');
  node.addEventListener('click', (event) => {
    const time = event.target.closest('[data-time]');
    if (time) pick(time.dataset.time);
  });
  // Scroll the list only, never the page behind it.
  requestAnimationFrame(() => {
    const target = node.querySelector('.chosen') || node.querySelector('[data-time="09:00"]');
    if (target) node.scrollTop = target.offsetTop - node.offsetTop - node.clientHeight / 2;
  });
  return node;
};

const months = (input, year, pick) => {
  const node = document.createElement('div');
  node.className = 'picker-calendar';
  const chosen = input.value;
  node.innerHTML = `<div class="picker-head"><button type="button" data-year="-1" aria-label="Previous year">‹</button><b>${year}</b><button type="button" data-year="1" aria-label="Next year">›</button></div><div class="picker-months">${Array.from(
    { length: 12 },
    (_, i) => {
      const value = `${year}-${pad(i + 1)}`;
      const off = (input.min && value < input.min) || (input.max && value > input.max);
      return `<button type="button" data-month="${value}"${off ? ' disabled' : ''}${value === chosen ? ' class="chosen"' : ''}>${new Date(year, i, 1).toLocaleDateString(undefined, { month: 'short' })}</button>`;
    },
  ).join('')}</div>`;
  node.addEventListener('click', (event) => {
    const step = event.target.closest('[data-year]');
    if (step) {
      event.stopPropagation();
      node.replaceWith(months(input, year + Number(step.dataset.year), pick));
      return;
    }
    const month = event.target.closest('[data-month]');
    if (month && !month.disabled) pick(month.dataset.month);
  });
  return node;
};

const show = (input, button) => {
  if (open?.button === button) return close();
  close(false);
  const pop = document.createElement('div');
  pop.className = 'picker-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', button.getAttribute('aria-label') || 'Choose');
  const { type, value } = input;
  const done = (next) => {
    write(input, next);
    close();
  };
  if (type === 'date') {
    pop.append(calendar(input, parseDay(value) || new Date(), value, done));
  } else if (type === 'time') {
    pop.append(times(value.slice(0, 5), done));
  } else if (type === 'month') {
    pop.append(months(input, Number((value || iso(new Date())).slice(0, 4)), done));
  } else {
    // Date and time: the day first, then the time; either keeps the other.
    let day = value.slice(0, 10);
    let time = value.slice(11, 16) || '09:00';
    const set = () => day && write(input, `${day}T${time}`);
    const side = document.createElement('div');
    side.className = 'picker-split';
    const onDay = (next) => {
      day = next;
      set();
      side
        .querySelector('.picker-calendar')
        .replaceWith(calendar(input, parseDay(day), day, onDay));
    };
    const days = calendar(input, parseDay(day) || new Date(), day, onDay);
    side.append(
      days,
      times(time, (next) => {
        time = next;
        set();
        if (day) close();
      }),
    );
    pop.append(side);
  }
  if (!input.required && value) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'picker-clear';
    clear.textContent = type === 'time' ? 'Turn off' : 'Clear';
    clear.addEventListener('click', () => done(''));
    pop.append(clear);
  }
  // Clicks inside re-render parts of the popover: they never count as outside.
  pop.addEventListener('click', (event) => event.stopPropagation());
  document.body.append(pop);
  const box = button.getBoundingClientRect();
  const below = innerHeight - box.bottom > pop.offsetHeight + 12 || box.top < pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(box.left, innerWidth - pop.offsetWidth - 8)) + scrollX}px`;
  pop.style.top = `${(below ? box.bottom + 6 : box.top - pop.offsetHeight - 6) + scrollY}px`;
  button.setAttribute('aria-expanded', 'true');
  open = { pop, button };
  (pop.querySelector('.chosen') || pop.querySelector('button:not([disabled])'))?.focus({
    preventScroll: true,
  });
};

const enhance = (input) => {
  if (input.dataset.picker || !KINDS.includes(input.type)) return;
  input.dataset.picker = 'on';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'picker-field';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  const name =
    input.getAttribute('aria-label') ||
    input.closest('label')?.firstChild?.textContent?.trim() ||
    (input.id && document.querySelector(`label[for="${input.id}"]`)?.textContent.trim()) ||
    '';
  const sync = () => {
    button.innerHTML = `${glyph(input.type)}<span>${label(input)}</span>`;
    button.classList.toggle('empty', !input.value);
    button.disabled = input.disabled;
    button.setAttribute('aria-label', `${name ? `${name}: ` : ''}${label(input)}`);
  };
  sync();
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);
  input.tabIndex = -1;
  // A click on the field's label, or validation focusing it, lands on the button.
  input.addEventListener('focus', () => button.focus());
  input.classList.add('picker-native');
  button.addEventListener('click', () => {
    sync();
    show(input, button);
  });
  input.after(button);
};

export const enhancePickers = (root = document) => {
  const scan = (node) =>
    node
      .querySelectorAll?.(KINDS.map((kind) => `input[type="${kind}"]`).join(','))
      .forEach(enhance);
  scan(root);
  new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(scan);
  }).observe(root.body || root, { childList: true, subtree: true });
  document.addEventListener('click', (event) => {
    if (open && !open.pop.contains(event.target) && !open.button.contains(event.target))
      close(false);
  });
  // Escape closes the popover before any dialog under it hears the key.
  document.addEventListener(
    'keydown',
    (event) => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    },
    true,
  );
  addEventListener('resize', () => close(false));
};
