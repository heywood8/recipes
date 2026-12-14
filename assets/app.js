/* Книга рецептов: порции, список покупок, план на неделю, форма нового рецепта.
   Всё состояние живёт в localStorage этого браузера; между устройствами переносится ссылкой. */
(() => {
  'use strict';

  const SITE = window.SITE || { base: '', repo: '', branch: 'main' };
  const KEYS = { shop: 'recipes.shopping.v1', plan: 'recipes.plan.v1', draft: 'recipes.draft.v1', timers: 'recipes.timers.v1' };
  const MEALS = ['Завтрак', 'Обед', 'Ужин', 'Перекус'];
  const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const DAYS_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

  // ---------------------------------------------------------------- helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false || kid === '') continue;
      node.append(kid instanceof Node ? kid : String(kid));
    }
    return node;
  }

  function load(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
    updateBadge();
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/ё/g, 'е');
  const round2 = n => Math.round(n * 100) / 100;
  const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  async function share({ title, text, url }) {
    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    const payload = [text, url].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(payload);
      toast('Скопировано в буфер обмена');
    } catch (e) {
      window.prompt('Скопируй:', payload);
    }
  }

  // base64url(JSON) для переноса списка и плана ссылкой
  function enc(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function dec(str) {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  function takeImport() {
    const m = location.hash.match(/^#import=([A-Za-z0-9_-]+)$/);
    if (!m) return null;
    history.replaceState(null, '', location.pathname + location.search);
    try {
      return dec(m[1]);
    } catch (e) {
      toast('Не получилось прочитать ссылку');
      return null;
    }
  }

  // ---------------------------------------------------------------- числа и единицы
  const DECIMAL_UNITS = new Set(['кг', 'л']);
  const WHOLE_UNITS = new Set(['г', 'мл']);
  const FRACTIONS = [[0, ''], [1 / 4, '¼'], [1 / 3, '⅓'], [1 / 2, '½'], [2 / 3, '⅔'], [3 / 4, '¾'], [1, '']];

  function fmtQty(q, unit) {
    if (q == null || q === '' || !isFinite(q)) return '';
    q = Number(q);
    if (q <= 0) return '';
    if (q >= 50) return String(Math.round(q / 5) * 5);
    if (q >= 10) return String(Math.round(q));
    if (WHOLE_UNITS.has(unit) && q >= 1) return String(Math.round(q));
    if (DECIMAL_UNITS.has(unit) || WHOLE_UNITS.has(unit) || q < 0.2) {
      const r = q < 1 ? round2(q) : Math.round(q * 10) / 10;
      return String(r).replace('.', ',');
    }
    let whole = Math.floor(q);
    const frac = q - whole;
    let best = FRACTIONS[0];
    for (const f of FRACTIONS) if (Math.abs(f[0] - frac) < Math.abs(best[0] - frac)) best = f;
    if (best[0] === 1) whole += 1;
    return (whole ? String(whole) : '') + best[1];
  }
  const fmtAmount = (q, unit) => (q == null ? '' : [fmtQty(q, unit), unit].filter(Boolean).join(' '));
  const portionsAcc = n => `${n} ${plural(n, 'порцию', 'порции', 'порций')}`;

  // ---------------------------------------------------------------- даты
  const pad = n => String(n).padStart(2, '0');
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
  const weekday = d => (d.getDay() + 6) % 7;
  const weekStart = d => addDays(d, -weekday(d));
  const fmtDay = d => `${DAYS[weekday(d)]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;

  // ---------------------------------------------------------------- хранилище
  const Shop = {
    all: () => load(KEYS.shop, []),
    set: items => save(KEYS.shop, items),
    // list: [{name, qty, unit, from}] — одинаковые продукты с той же единицей суммируются
    add(list) {
      const items = Shop.all();
      let count = 0;
      for (const raw of list) {
        const name = String(raw.name || '').trim();
        if (!name) continue;
        const unit = String(raw.unit || '').trim();
        const qty = raw.qty == null || raw.qty === '' || !isFinite(raw.qty) ? null : Number(raw.qty);
        const from = [].concat(raw.from || []).map(String).filter(Boolean);
        const same = items.find(x => !x.done && norm(x.name) === norm(name) && (x.unit || '') === unit && (x.qty == null) === (qty == null));
        if (same) {
          if (qty != null) same.qty = round2(same.qty + qty);
          same.from = same.from || [];
          for (const f of from) if (!same.from.includes(f)) same.from.push(f);
        } else {
          items.push({ id: uid(), name: cap(name), qty: qty == null ? null : round2(qty), unit, from, done: false });
        }
        count++;
      }
      Shop.set(items);
      return count;
    },
  };

  const Plan = {
    all: () => load(KEYS.plan, {}),
    set: plan => save(KEYS.plan, plan),
    add(date, entry) {
      const plan = Plan.all();
      (plan[date] = plan[date] || []).push(Object.assign({ id: uid() }, entry));
      Plan.set(plan);
    },
    remove(date, id) {
      const plan = Plan.all();
      plan[date] = (plan[date] || []).filter(e => e.id !== id);
      if (!plan[date].length) delete plan[date];
      Plan.set(plan);
    },
  };
  const byMeal = (a, b) => MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal);

  let recipesPromise;
  function getRecipes() {
    if (!recipesPromise) {
      recipesPromise = fetch(`${SITE.base}/recipes.json`, { cache: 'no-cache' })
        .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .catch(e => { console.error(e); toast('Не загрузился список рецептов'); return []; });
    }
    return recipesPromise;
  }

  // продукты рецепта на нужное число порций; по умолчанию без того, что «обычно есть дома»
  function shopItemsFor(recipe, servings, skip) {
    const k = servings / (Number(recipe.servings) || 1);
    return (recipe.ingredients || [])
      .map((ing, i) => [ing, i])
      .filter(([ing, i]) => ing && ing.name && !(skip ? skip(ing, i) : ing.pantry))
      .map(([ing]) => ({ name: ing.name, unit: ing.unit, qty: ing.qty == null ? null : Number(ing.qty) * k, from: recipe.title }));
  }

  let badgeCount = null;
  function updateBadge() {
    const n = Shop.all().filter(x => !x.done).length;
    const grew = badgeCount != null && n > badgeCount;
    badgeCount = n;
    $$('[data-badge]').forEach(b => {
      b.textContent = n;
      b.hidden = !n;
      if (grew) {
        b.classList.remove('bump');
        void b.offsetWidth; // перезапуск анимации
        b.classList.add('bump');
      }
    });
  }

  // ---------------------------------------------------------------- диалог «в план»
  let dialog;
  function planDialog({ recipes, recipe, date, servings }) {
    if (!dialog) {
      dialog = el('dialog', { class: 'dlg' });
      dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
    }
    let recipeSel = null;
    let dateSel = null;
    if (recipes) {
      recipeSel = el('select', { name: 'slug' }, recipes.map(r => el('option', { value: r.slug }, r.title)));
    }
    if (!date) {
      const t = today();
      dateSel = el('select', { name: 'date' }, Array.from({ length: 21 }, (_, i) => {
        const d = addDays(t, i);
        const label = i === 0 ? `Сегодня, ${fmtDay(d)}` : i === 1 ? `Завтра, ${fmtDay(d)}` : fmtDay(d);
        return el('option', { value: isoDate(d) }, label);
      }));
    }
    const hour = new Date().getHours();
    const defMeal = hour < 11 ? 'Завтрак' : hour < 16 ? 'Обед' : 'Ужин';
    const mealSel = el('select', { name: 'meal' }, MEALS.map(m => el('option', { value: m, selected: m === defMeal }, m)));
    const first = recipe || (recipes && recipes[0]);
    const srv = el('input', { type: 'number', name: 'servings', min: 1, max: 99, required: true, inputmode: 'numeric', value: servings || (first && first.servings) || 2 });
    if (recipeSel) {
      recipeSel.addEventListener('change', () => {
        const r = recipes.find(x => x.slug === recipeSel.value);
        if (r) srv.value = r.servings || 2;
      });
    }
    const field = (label, control) => el('label', { class: 'field' }, label, control);
    const form = el('form', { method: 'dialog' },
      el('h3', { text: recipe ? `«${recipe.title}» в план` : `В план: ${fmtDay(date)}` }),
      recipeSel && field('Блюдо', recipeSel),
      dateSel && field('День', dateSel),
      field('Приём пищи', mealSel),
      field('Порций', srv),
      el('div', { class: 'dlg-actions' },
        el('button', { type: 'submit', value: 'cancel', formnovalidate: true, class: 'btn quiet' }, 'Отмена'),
        el('button', { type: 'submit', value: 'ok', class: 'btn primary' }, 'Добавить')));
    dialog.replaceChildren(form);
    dialog.returnValue = '';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        if (dialog.returnValue !== 'ok') return resolve(null);
        const r = recipe || recipes.find(x => x.slug === recipeSel.value);
        if (!r) return resolve(null);
        resolve({
          date: date ? isoDate(date) : dateSel.value,
          meal: mealSel.value,
          servings: Math.min(99, Math.max(1, parseInt(srv.value, 10) || 1)),
          slug: r.slug,
          title: r.title,
        });
      }, { once: true });
      dialog.showModal();
    });
  }

  // ---------------------------------------------------------------- главная
  function pageHome() {
    const cards = $$('[data-search]');
    const q = $('#q');
    const chips = $('#tags');
    const empty = $('#empty');
    let tag = new URLSearchParams(location.search).get('tag') || '';

    if (q) {
      const tags = Array.from(new Set(cards.flatMap(c => c.dataset.tags.split('|').filter(Boolean))))
        .sort((a, b) => a.localeCompare(b, 'ru'));
      const apply = () => {
        const s = norm(q.value);
        let shown = 0;
        for (const c of cards) {
          const ok = (!s || norm(c.dataset.search).includes(s)) && (!tag || c.dataset.tags.split('|').includes(tag));
          c.hidden = !ok;
          if (ok) shown++;
        }
        empty.hidden = shown > 0;
      };
      const drawChips = () => {
        if (!tags.length) return;
        chips.replaceChildren(...['', ...tags].map(t => el('button', {
          type: 'button',
          class: 'chip' + (t === tag ? ' on' : ''),
          onclick: () => {
            tag = t;
            const u = new URL(location.href);
            if (t) u.searchParams.set('tag', t); else u.searchParams.delete('tag');
            history.replaceState(null, '', u);
            drawChips();
            apply();
          },
        }, t || 'Все')));
      };
      q.addEventListener('input', apply);
      drawChips();
      apply();
    }

    const box = $('#today');
    const entries = (Plan.all()[isoDate(today())] || []).slice().sort(byMeal);
    if (box && entries.length) {
      getRecipes().then(recipes => {
        const bySlug = Object.fromEntries(recipes.map(r => [r.slug, r]));
        box.replaceChildren(
          el('h2', { text: 'Сегодня по плану' }),
          el('ul', {}, entries.map(e => {
            const r = bySlug[e.slug];
            return el('li', {},
              el('span', { class: 'meal', text: e.meal }),
              r ? el('a', { href: `${r.url}?s=${e.servings}`, text: r.title }) : el('span', { class: 'missing', text: e.title }),
              el('span', { class: 'label', text: `${e.servings} порц.` }));
          })));
        box.hidden = false;
      });
    }
  }

  // ---------------------------------------------------------------- рецепт
  function pageRecipe() {
    const dataEl = $('#recipe-data');
    if (!dataEl) return;
    const recipe = JSON.parse(dataEl.textContent);
    recipe.ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    const base = Number(recipe.servings) || 1;
    const fromUrl = parseInt(new URLSearchParams(location.search).get('s'), 10);
    let servings = fromUrl > 0 && fromUrl < 100 ? fromUrl : base;

    const rows = $$('.ing[data-i]');
    const out = $('[data-servings]');
    const label = $('[data-servings-label]');
    const reset = $('[data-servings-reset]');

    function render() {
      out.textContent = servings;
      label.textContent = `на ${portionsAcc(servings)}`;
      reset.hidden = servings === base;
      for (const row of rows) {
        const ing = recipe.ingredients[Number(row.dataset.i)] || {};
        const q = ing.qty == null ? null : Number(ing.qty) * servings / base;
        $('.ing-qty', row).textContent = fmtAmount(q, ing.unit);
      }
    }
    $('[data-servings-dec]').addEventListener('click', () => { if (servings > 1) { servings--; render(); } });
    $('[data-servings-inc]').addEventListener('click', () => { if (servings < 99) { servings++; render(); } });
    reset.addEventListener('click', () => { servings = base; render(); });

    const toggle = row => {
      const on = !row.classList.contains('have');
      row.classList.toggle('have', on);
      row.setAttribute('aria-checked', String(on));
    };
    for (const row of rows) {
      row.addEventListener('click', () => toggle(row));
      row.addEventListener('keydown', e => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(row); }
      });
    }

    $('[data-add-shop]').addEventListener('click', () => {
      const have = new Set(rows.filter(r => r.classList.contains('have')).map(r => Number(r.dataset.i)));
      const n = Shop.add(shopItemsFor(recipe, servings, (ing, i) => have.has(i)));
      toast(n ? `В покупки: ${n} ${plural(n, 'продукт', 'продукта', 'продуктов')} на ${portionsAcc(servings)}` : 'Всё отмечено как «есть дома»');
    });

    $('[data-add-plan]').addEventListener('click', async () => {
      const res = await planDialog({ recipe, servings });
      if (!res) return;
      Plan.add(res.date, { slug: res.slug, title: res.title, servings: res.servings, meal: res.meal });
      toast(`В плане: ${fmtDay(parseIso(res.date))}, ${res.meal.toLowerCase()}`);
    });

    let chips = 0;
    $$('.recipe-body > ol > li').forEach((li, i) => {
      li.id = `step-${i + 1}`;
      li.dataset.step = i + 1;
      chips += linkifyTimers(li, { slug: recipe.slug, step: i + 1 });
      li.addEventListener('click', e => { if (!e.target.closest('a, button')) li.classList.toggle('done'); });
    });
    const timerHint = $('[data-timer-hint]');
    if (timerHint) timerHint.hidden = !chips;
    const body = $('.recipe-body');
    if (body) {
      body.addEventListener('click', e => {
        const chip = e.target.closest('[data-timer]');
        if (!chip) return;
        const id = chip.dataset.timer;
        const t = Timers.all().find(x => x.id === id);
        if (!t) {
          Timer.start({
            id, seconds: Number(chip.dataset.seconds), label: chip.dataset.label,
            step: Number(chip.closest('li').dataset.step), recipe: recipe.title, url: recipe.url,
          });
        } else if (t.done) Timers.remove(id);
        else Timer.toggle(id);
      });
    }
    timerTick();

    const wl = $('[data-wakelock]');
    if (wl && 'wakeLock' in navigator) {
      wl.hidden = false;
      const box = $('input', wl);
      let lock = null;
      const acquire = async () => {
        try {
          lock = await navigator.wakeLock.request('screen');
        } catch (e) {
          box.checked = false;
        }
      };
      box.addEventListener('change', () => {
        if (box.checked) acquire();
        else if (lock) { lock.release(); lock = null; }
      });
      document.addEventListener('visibilitychange', () => {
        if (box.checked && document.visibilityState === 'visible') acquire();
      });
    }

    render();
  }

  // ---------------------------------------------------------------- план
  function pagePlan() {
    let start = weekStart(today());
    const imported = takeImport();
    // неделя рисуется сразу из localStorage, ссылки на рецепты появляются после загрузки индекса
    let recipes = [];
    let bySlug = {};
    let loaded = false;
    const ready = getRecipes().then(list => {
      recipes = list;
      bySlug = Object.fromEntries(list.map(r => [r.slug, r]));
      loaded = true;
      render();
      return list;
    });

    if (imported && imported.plan && typeof imported.plan === 'object') {
      const incoming = [];
      for (const [date, list] of Object.entries(imported.plan)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(list)) continue;
        for (const e of list) if (e && e.slug) incoming.push([date, e]);
      }
      if (incoming.length && window.confirm(`Добавить в план ${incoming.length} ${plural(incoming.length, 'блюдо', 'блюда', 'блюд')} из ссылки?`)) {
        const plan = Plan.all();
        for (const [date, e] of incoming) {
          const day = plan[date] = plan[date] || [];
          const meal = MEALS.includes(e.meal) ? e.meal : 'Обед';
          if (day.some(x => x.slug === e.slug && x.meal === meal)) continue;
          day.push({ id: uid(), slug: String(e.slug), title: String(e.title || e.slug), servings: Math.min(99, Math.max(1, parseInt(e.servings, 10) || 1)), meal });
        }
        Plan.set(plan);
        start = weekStart(parseIso(incoming.map(x => x[0]).sort()[0]));
        toast('План добавлен');
      }
    }

    const weekDates = () => Array.from({ length: 7 }, (_, i) => addDays(start, i));

    function render() {
      const plan = Plan.all();
      const end = addDays(start, 6);
      $('#week-title').textContent = start.getMonth() === end.getMonth()
        ? `${start.getDate()}–${end.getDate()} ${MONTHS[end.getMonth()]}`
        : `${start.getDate()} ${MONTHS[start.getMonth()]} – ${end.getDate()} ${MONTHS[end.getMonth()]}`;
      $('#this-week').hidden = isoDate(start) === isoDate(weekStart(today()));
      const t = isoDate(today());

      $('#week').replaceChildren(...weekDates().map((d, i) => {
        const key = isoDate(d);
        const entries = (plan[key] || []).slice().sort(byMeal);
        return el('li', { class: 'day' + (key === t ? ' today' : '') + (key < t ? ' past' : '') },
          el('div', { class: 'day-head' },
            el('span', { class: 'day-name', text: DAYS_FULL[i] }),
            el('span', { class: 'label', text: `${d.getDate()} ${MONTHS[d.getMonth()]}${key === t ? ' · сегодня' : ''}` })),
          entries.length
            ? el('ul', { class: 'day-list' }, entries.map(e => {
              const r = bySlug[e.slug];
              return el('li', {},
                el('div', { class: 'entry-main' },
                  el('span', { class: 'meal', text: e.meal }),
                  r ? el('a', { href: `${r.url}?s=${e.servings}`, text: r.title })
                    : el('span', { class: loaded ? 'missing' : null, title: loaded ? 'Рецепт не найден' : null, text: e.title }),
                  el('span', { class: 'muted', text: `${e.servings} порц.` })),
                el('button', {
                  type: 'button', class: 'icon-btn', 'aria-label': `Убрать «${e.title}»`,
                  onclick: () => { Plan.remove(key, e.id); render(); },
                }, '×'));
            }))
            : el('p', { class: 'day-empty', text: 'Ничего не запланировано' }),
          el('button', {
            type: 'button', class: 'btn quiet small', 'aria-label': `Добавить блюдо: ${DAYS_FULL[i].toLowerCase()}, ${d.getDate()} ${MONTHS[d.getMonth()]}`,
            onclick: async () => {
              await ready;
              if (!recipes.length) return toast('Сначала добавь рецепты');
              const res = await planDialog({ recipes, date: d });
              if (!res) return;
              Plan.add(key, { slug: res.slug, title: res.title, servings: res.servings, meal: res.meal });
              render();
            },
          }, 'Добавить'));
      }));
    }

    $('#prev').addEventListener('click', () => { start = addDays(start, -7); render(); });
    $('#next').addEventListener('click', () => { start = addDays(start, 7); render(); });
    $('#this-week').addEventListener('click', () => { start = weekStart(today()); render(); });

    $('#week-shop').addEventListener('click', async () => {
      await ready;
      const plan = Plan.all();
      const list = [];
      let dishes = 0;
      let missing = 0;
      for (const d of weekDates()) {
        for (const e of plan[isoDate(d)] || []) {
          const r = bySlug[e.slug];
          if (!r) { missing++; continue; }
          dishes++;
          list.push(...shopItemsFor(r, e.servings));
        }
      }
      if (!dishes) return toast('На этой неделе ничего не запланировано');
      if (Shop.all().some(x => !x.done) && !window.confirm('В списке покупок уже что-то есть. Добавить продукты на неделю к нему?')) return;
      const n = Shop.add(list);
      toast(`В покупки: ${n} ${plural(n, 'позиция', 'позиции', 'позиций')}` + (missing ? `, не найдено рецептов: ${missing}` : ''));
    });

    $('#week-share').addEventListener('click', () => {
      const plan = Plan.all();
      const out = {};
      const lines = [];
      for (const d of weekDates()) {
        const key = isoDate(d);
        const entries = (plan[key] || []).slice().sort(byMeal);
        if (!entries.length) continue;
        out[key] = entries.map(e => ({ slug: e.slug, title: e.title, servings: e.servings, meal: e.meal }));
        lines.push(`${fmtDay(d)}: ${entries.map(e => `${e.meal.toLowerCase()} — ${e.title} (${e.servings} порц.)`).join('; ')}`);
      }
      if (!lines.length) return toast('Неделя пустая');
      share({
        title: 'План на неделю',
        text: `План на неделю:\n${lines.join('\n')}\n\nОткрыть и добавить к себе:`,
        url: `${location.origin}${location.pathname}#import=${enc({ plan: out })}`,
      });
    });

    $('#week-clear').addEventListener('click', () => {
      if (!window.confirm('Очистить план на эту неделю?')) return;
      const plan = Plan.all();
      for (const d of weekDates()) delete plan[isoDate(d)];
      Plan.set(plan);
      render();
    });

    window.addEventListener('storage', e => { if (e.key === KEYS.plan) render(); });
    render();
  }

  // ---------------------------------------------------------------- покупки
  function pageShop() {
    const imported = takeImport();
    if (imported && Array.isArray(imported.items) && imported.items.length) {
      const n = imported.items.length;
      if (window.confirm(`Добавить в список ${n} ${plural(n, 'позицию', 'позиции', 'позиций')} из ссылки?`)) {
        Shop.add(imported.items.filter(x => x && typeof x === 'object').map(x => ({
          name: String(x.name || ''), qty: x.qty, unit: String(x.unit || ''), from: Array.isArray(x.from) ? x.from.map(String) : [],
        })));
      }
    }

    function update(id, fn) {
      const items = Shop.all();
      const it = items.find(x => x.id === id);
      if (it) fn(it);
      Shop.set(items);
      render();
    }

    function row(item) {
      const id = `item-${item.id}`;
      const amount = fmtAmount(item.qty, item.unit);
      return el('li', { class: 'shop-item' + (item.done ? ' done' : '') },
        el('input', { type: 'checkbox', class: 'check', id, checked: !!item.done, onchange: () => update(item.id, x => { x.done = !x.done; }) }),
        el('label', { for: id },
          el('span', { class: 'shop-name', text: item.name }),
          amount && el('span', { class: 'shop-qty', text: amount }),
          item.from && item.from.length ? el('small', { text: item.from.join(', ') }) : null),
        el('button', {
          type: 'button', class: 'icon-btn', 'aria-label': `Удалить «${item.name}»`,
          onclick: () => { Shop.set(Shop.all().filter(x => x.id !== item.id)); render(); },
        }, '×'));
    }

    function render() {
      const items = Shop.all();
      const todo = items.filter(x => !x.done);
      const done = items.filter(x => x.done);
      $('#shop-list').replaceChildren(...todo.map(row));
      $('#shop-done').replaceChildren(...done.map(row));
      $('#shop-done-wrap').hidden = !done.length;
      $('#shop-empty').hidden = items.length > 0;
      $('#shop-actions').hidden = !items.length;
      $('#shop-count').textContent = todo.length ? `осталось ${todo.length}` : items.length ? 'всё куплено' : '';
    }

    $('#shop-add').addEventListener('submit', e => {
      e.preventDefault();
      const input = $('#shop-input');
      const p = parseIngredient(input.value);
      if (!p || !p.name) return;
      Shop.add([{ name: p.note && p.note !== 'по вкусу' ? `${p.name} (${p.note})` : p.name, qty: p.qty, unit: p.unit }]);
      input.value = '';
      render();
      input.focus();
    });

    const asText = () => Shop.all().filter(x => !x.done).map(x => {
      const a = fmtAmount(x.qty, x.unit);
      return `• ${x.name}${a ? ` — ${a}` : ''}`;
    }).join('\n');

    $('#shop-share').addEventListener('click', () => {
      const text = asText();
      if (!text) return toast('Всё уже куплено');
      share({ title: 'Список покупок', text: `Список покупок:\n${text}` });
    });
    $('#shop-link').addEventListener('click', () => {
      const items = Shop.all().filter(x => !x.done).map(x => ({ name: x.name, qty: x.qty, unit: x.unit, from: x.from }));
      if (!items.length) return toast('Всё уже куплено');
      share({ title: 'Список покупок', url: `${location.origin}${location.pathname}#import=${enc({ items })}` });
    });
    $('#shop-clear-done').addEventListener('click', () => { Shop.set(Shop.all().filter(x => !x.done)); render(); });
    $('#shop-clear').addEventListener('click', () => {
      if (window.confirm('Очистить весь список покупок?')) { Shop.set([]); render(); }
    });

    window.addEventListener('storage', e => { if (e.key === KEYS.shop) render(); });
    render();
  }

  // ---------------------------------------------------------------- разбор строк ингредиентов
  const UNIT_RULES = [
    [/^(кг|килограмм\S*)(?=[\s.,]|$)\.?/i, 'кг'],
    [/^(г|гр|грамм\S*)(?=[\s.,]|$)\.?/i, 'г'],
    [/^(мл|миллилитр\S*)(?=[\s.,]|$)\.?/i, 'мл'],
    [/^(л|литр\S*)(?=[\s.,]|$)\.?/i, 'л'],
    [/^(шт|штук\S*|штуки)(?=[\s.,]|$)\.?/i, 'шт'],
    [/^(ст\.?\s?л|столов\S*\s+лож\S*)(?=[\s.,]|$)\.?/i, 'ст. л.'],
    [/^(ч\.?\s?л|чайн\S*\s+лож\S*)(?=[\s.,]|$)\.?/i, 'ч. л.'],
    [/^(стакан\S*|стак)(?=[\s.,]|$)\.?/i, 'стак.'],
    [/^(зубч\S*|зуб)(?=[\s.,]|$)\.?/i, 'зуб.'],
    [/^(пуч\S*)(?=[\s.,]|$)\.?/i, 'пучок'],
    [/^(щепот\S*)(?=[\s.,]|$)\.?/i, 'щепотка'],
    [/^(банк\S*)(?=[\s.,]|$)\.?/i, 'банка'],
    [/^(упаков\S*|уп)(?=[\s.,]|$)\.?/i, 'уп.'],
  ];
  const NUM = '(\\d*\\s?[½¼¾⅓⅔]|\\d+(?:[.,]\\d+)?(?:\\s*\\/\\s*\\d+)?)';
  const AMOUNT_RE = new RegExp(`^${NUM}(?:\\s*[-–—]\\s*${NUM})?\\s*`);
  const VULGAR = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3 };
  const PANTRY_RE = /^(вода|соль|сахар|перец$|перец (черн|молот|душист|горош)|черный перец|лавров)/;

  function parseNum(s) {
    s = s.replace(/\s+/g, '');
    const v = s.match(/^(\d*)([½¼¾⅓⅔])$/);
    if (v) return (Number(v[1]) || 0) + VULGAR[v[2]];
    if (s.includes('/')) {
      const [a, b] = s.split('/').map(Number);
      return b ? a / b : NaN;
    }
    return Number(s.replace(',', '.'));
  }
  function matchUnit(s) {
    for (const [re, unit] of UNIT_RULES) {
      const m = s.match(re);
      if (m) return { unit, rest: s.slice(m[0].length).trim() };
    }
    return null;
  }
  function readAmount(s) {
    const m = s.match(AMOUNT_RE);
    if (!m) return null;
    const qty = parseNum(m[1]);
    if (!isFinite(qty)) return null;
    let rest = s.slice(m[0].length).trim();
    let unit = '';
    const u = matchUnit(rest);
    if (u) { unit = u.unit; rest = u.rest; }
    return { qty: round2(qty), unit, rest, range: m[2] ? `${m[1]}–${m[2]}` : '' };
  }
  const joinNote = (...parts) => parts.filter(Boolean).join(', ');

  function parseIngredient(line) {
    let s = String(line || '').trim().replace(/(\d)\s*[-–—]\s*(\d)/g, '$1–$2');
    if (!s) return null;
    if (s.startsWith('#')) {
      const section = s.replace(/^#+\s*/, '').trim();
      return section ? { section } : null;
    }
    let name = s;
    let note = '';
    let qty = null;
    let unit = '';
    const sep = s.match(/\s+[—–-]\s+|:\s+/);
    if (sep) {
      name = s.slice(0, sep.index).trim();
      note = s.slice(sep.index + sep[0].length).trim();
    }
    const lead = readAmount(name);
    if (lead && lead.rest) {
      qty = lead.qty; unit = lead.unit; name = lead.rest;
      if (lead.range) note = joinNote(`${lead.range}${unit ? ' ' + unit : ''}`, note);
    } else if (note) {
      const after = readAmount(note);
      if (after) {
        qty = after.qty; unit = after.unit; note = after.rest.replace(/^[,;(]\s*|\)$/g, '');
        if (after.range) note = joinNote(`${after.range}${unit ? ' ' + unit : ''}`, note);
      }
    }
    if (qty == null) {
      const tail = name.match(/\s(\d+(?:[.,]\d+)?)\s*([^\d\s][^\d]*)?$/);
      if (tail) {
        const u = tail[2] ? matchUnit(tail[2]) : null;
        if (!tail[2] || (u && !u.rest)) {
          qty = round2(parseNum(tail[1]));
          unit = u ? u.unit : '';
          name = name.slice(0, tail.index).trim();
        }
      }
    }
    if (/по вкусу/i.test(name)) {
      name = name.replace(/[,\s]*по вкусу/i, '').trim();
      note = joinNote(note, 'по вкусу');
    }
    name = cap(name.replace(/[,;:]\s*$/, '').trim());
    if (!name) return null;
    return { name, qty, unit, note, pantry: PANTRY_RE.test(norm(name)) };
  }

  // ---------------------------------------------------------------- новый рецепт
  const TRANSLIT = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
    щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  const slugify = s => norm(s).split('').map(c => (c in TRANSLIT ? TRANSLIT[c] : c)).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  const yq = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const FIELDS = ['title', 'servings', 'time', 'description', 'tags', 'ingredients', 'steps', 'notes', 'source', 'source_name', 'slug'];

  function toMarkdown(d, ings) {
    const L = ['---', `title: ${yq(d.title.trim() || 'Без названия')}`];
    if (d.description.trim()) L.push(`description: ${yq(d.description.trim())}`);
    L.push(`servings: ${Math.min(99, Math.max(1, parseInt(d.servings, 10) || 1))}`);
    const time = parseInt(d.time, 10);
    if (time > 0) L.push(`time: ${time}`);
    const tags = d.tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    if (tags.length) L.push(`tags: [${tags.map(yq).join(', ')}]`);
    if (d.source.trim()) L.push(`source: ${yq(d.source.trim())}`);
    if (d.source_name.trim()) L.push(`source_name: ${yq(d.source_name.trim())}`);
    if (!ings.length) L.push('ingredients: []');
    else {
      L.push('ingredients:');
      for (const i of ings) {
        if (i.section) { L.push(`  - section: ${yq(i.section)}`); continue; }
        L.push(`  - name: ${yq(i.name)}`);
        if (i.qty != null) L.push(`    qty: ${i.qty}`);
        if (i.unit) L.push(`    unit: ${yq(i.unit)}`);
        if (i.note) L.push(`    note: ${yq(i.note)}`);
        if (i.pantry) L.push('    pantry: true');
      }
    }
    L.push('---', '');
    const steps = d.steps.split('\n').map(s => s.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean);
    steps.forEach((s, i) => L.push(`${i + 1}. ${s}`));
    if (d.notes.trim()) L.push('', '## Заметки', '', d.notes.trim());
    return L.join('\n') + '\n';
  }

  function pageAdd() {
    const form = $('#add-form');
    const out = $('#md-out');
    const preview = $('#ing-preview');
    const warn = $('#slug-warn');
    const F = name => form.elements.namedItem(name);
    let existing = new Set();
    getRecipes().then(list => { existing = new Set(list.map(r => r.slug)); update(); });

    const draft = load(KEYS.draft, null);
    if (draft) for (const n of FIELDS) if (draft[n] != null && F(n)) F(n).value = draft[n];
    let slugTouched = !!(draft && draft.slug && draft.slug !== slugify(draft.title || ''));

    F('slug').addEventListener('input', () => { slugTouched = F('slug').value.trim() !== ''; });
    F('title').addEventListener('input', () => { if (!slugTouched) F('slug').value = slugify(F('title').value); });

    function collect() {
      const d = {};
      for (const n of FIELDS) d[n] = F(n).value;
      return d;
    }
    function update() {
      const d = collect();
      localStorage.setItem(KEYS.draft, JSON.stringify(d));
      const ings = d.ingredients.split('\n').map(parseIngredient).filter(Boolean);
      $('#ing-hint').hidden = !ings.length;
      preview.replaceChildren(...ings.map(i => (i.section
        ? el('li', { class: 'ing-section', text: i.section })
        : el('li', {},
          el('b', { text: fmtAmount(i.qty, i.unit) || '—' }), ' ', i.name,
          i.note && el('span', { class: 'muted', text: ` (${i.note})` }),
          i.pantry && el('span', { class: 'tag', text: 'есть дома' })))));
      out.value = toMarkdown(d, ings);
      warn.hidden = !existing.has(d.slug.trim());
    }
    form.addEventListener('input', update);
    form.addEventListener('submit', e => e.preventDefault());

    const slugNow = () => F('slug').value.trim() || slugify(F('title').value) || 'recipe';
    const valid = () => {
      if (!F('title').value.trim()) { F('title').focus(); toast('Нужно название'); return false; }
      if (!F('slug').value.trim()) F('slug').value = slugNow();
      if (!form.reportValidity()) return false;
      if (existing.has(F('slug').value.trim())) { F('slug').focus(); toast('Такой адрес уже занят'); return false; }
      return true;
    };

    $('#md-github').addEventListener('click', async () => {
      update();
      if (!valid()) return;
      const file = encodeURIComponent(`${slugNow()}.md`);
      const baseUrl = `https://github.com/${SITE.repo}/new/${SITE.branch}/_recipes?filename=${file}`;
      const full = `${baseUrl}&value=${encodeURIComponent(out.value)}`;
      if (full.length < 7500) {
        window.open(full, '_blank', 'noopener');
        return;
      }
      // слишком длинная ссылка: кладём текст в буфер и открываем пустой файл в этой вкладке
      // (черновик остаётся в localStorage, а попап после await браузеры часто блокируют)
      try {
        await navigator.clipboard.writeText(out.value);
      } catch (e) {
        out.select();
        toast('Скопируй текст файла вручную, потом нажми кнопку ещё раз');
        return;
      }
      if (window.confirm('Рецепт длинный, текст скопирован в буфер. Открыть GitHub и вставить его в редактор?')) {
        location.href = baseUrl;
      }
    });
    $('#md-copy').addEventListener('click', async () => {
      update();
      try {
        await navigator.clipboard.writeText(out.value);
        toast('Скопировано');
      } catch (e) {
        out.select();
        toast('Выдели и скопируй текст вручную');
      }
    });
    $('#md-download').addEventListener('click', () => {
      update();
      const a = el('a', { href: URL.createObjectURL(new Blob([out.value], { type: 'text/markdown' })), download: `${slugNow()}.md` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#md-reset').addEventListener('click', () => {
      if (!window.confirm('Очистить форму и черновик?')) return;
      form.reset();
      localStorage.removeItem(KEYS.draft);
      slugTouched = false;
      update();
    });
    update();
  }

  // ---------------------------------------------------------------- таймеры
  // Время в тексте шага («варите 20–30 минут») становится кнопкой-таймером; у диапазона берётся нижняя граница.
  // Таймер хранится как момент окончания, поэтому переживает перезагрузку и переходы между страницами.
  const DUR_RE = new RegExp(
    '(^|[^0-9a-zа-яё])(' +
      '(\\d+)\\s*(?:часов|часа|час|ч)\\s*(\\d+)\\s*(?:минуты|минуту|минут|мин)' +
      // «ч. л.» это чайная ложка, поэтому «ч» перед «л» не считается часом
      '|(\\d+(?:[.,]\\d+)?)(?:\\s*[–—-]\\s*\\d+(?:[.,]\\d+)?)?\\s*(часов|часа|час|ч(?!\\.?\\s*л)|минуты|минуту|минут|мин|секунды|секунду|секунд|сек)' +
      '|полчаса|полтора\\s+часа' +
    ')(?![0-9a-zа-яё])', 'gi');

  function durationOf(m) {
    const whole = m[2].toLowerCase();
    if (whole.startsWith('полчаса')) return 1800;
    if (whole.startsWith('полтора')) return 5400;
    if (m[3]) return Number(m[3]) * 3600 + Number(m[4]) * 60;
    const n = parseFloat(m[5].replace(',', '.'));
    const u = m[6].toLowerCase();
    return Math.round(n * (u.startsWith('ч') ? 3600 : u.startsWith('с') ? 1 : 60));
  }

  function linkifyTimers(root, ctx) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let n = 0;
    for (const node of nodes) {
      if (node.parentElement && node.parentElement.closest('a, button')) continue;
      const text = node.nodeValue;
      const frag = document.createDocumentFragment();
      let last = 0;
      let m;
      DUR_RE.lastIndex = 0;
      while ((m = DUR_RE.exec(text))) {
        const at = m.index + m[1].length;
        const raw = m[2];
        const secs = durationOf(m);
        // «за 5 минут до готовности» обозначает момент приготовления, такой интервал пропускаем
        if (/(^|\s)за\s*$/i.test(text.slice(0, at)) || !(secs >= 5 && secs <= 86400)) continue;
        frag.append(text.slice(last, at), el('button', {
          type: 'button', class: 'timer-chip', 'data-timer': `${ctx.slug}#${ctx.step}.${n}`,
          'data-seconds': secs, 'data-label': raw, 'aria-label': `Запустить таймер: ${raw}`,
        }, el('span', { class: 'tc-label', text: raw }), el('span', { class: 'tc-left' })));
        n++;
        last = at + raw.length;
      }
      if (!last) continue;
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
    return n;
  }

  const Timers = {
    all: () => load(KEYS.timers, []).filter(t => t && t.id),
    set: list => localStorage.setItem(KEYS.timers, JSON.stringify(list)),
    update(id, fn) {
      const list = Timers.all();
      const t = list.find(x => x.id === id);
      if (t) fn(t);
      Timers.set(list);
      timerTick();
    },
    remove(id) {
      Timers.set(Timers.all().filter(t => t.id !== id));
      timerTick();
    },
  };
  const leftOf = (t, now) => (t.endsAt != null ? Math.ceil((t.endsAt - now) / 1000) : t.left);
  function fmtClock(s) {
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  }

  const baseTitle = document.title;
  let tickHandle = null;
  let ringHandle = null;
  let audioCtx = null;
  let wakeLock = null;
  let wakePending = false;
  let askedNotify = false;
  let dock = null;
  const dockRows = new Map();

  function unlockAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {
      audioCtx = null;
    }
  }
  function beep() {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const t0 = audioCtx.currentTime + 0.02;
    [0, 0.22, 0.44].forEach(off => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t0 + off);
      gain.gain.exponentialRampToValueAtTime(0.35, t0 + off + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.16);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t0 + off);
      osc.stop(t0 + off + 0.18);
    });
  }
  function askNotify() {
    if (askedNotify || !('Notification' in window) || Notification.permission !== 'default') return;
    askedNotify = true;
    try {
      Notification.requestPermission();
    } catch (e) {
      // старые браузеры без промиса
    }
  }
  function stopRinging() {
    clearInterval(ringHandle);
    ringHandle = null;
    document.title = baseTitle;
  }
  function alarm(fired) {
    const first = fired[0];
    toast(`Готово: шаг ${first.step}, ${first.label}`);
    document.title = `Готово · ${baseTitle}`;
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      for (const t of fired) {
        try {
          new Notification(`Таймер: шаг ${t.step}`, { body: `${t.recipe}: ${t.label}`, tag: t.id });
        } catch (e) {
          // Chrome на Android показывает уведомления только через service worker
        }
      }
    }
    const ids = new Set(fired.map(t => t.id));
    let rounds = 0;
    clearInterval(ringHandle);
    const ring = () => {
      const still = Timers.all().some(t => t.done && ids.has(t.id));
      if (!still || rounds++ >= 10) { stopRinging(); return; }
      beep();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    };
    ring();
    ringHandle = setInterval(ring, 2000);
  }
  async function holdScreen(on) {
    if (!('wakeLock' in navigator)) return;
    if (on && !wakeLock && !wakePending && document.visibilityState === 'visible') {
      wakePending = true;
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (e) {
        wakeLock = null;
      }
      wakePending = false;
    } else if (!on && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      lock.release().catch(() => {});
    }
  }

  const Timer = {
    start({ id, seconds, label, step, recipe, url }) {
      unlockAudio();
      askNotify();
      const list = Timers.all().filter(t => t.id !== id);
      list.push({ id, label, step, recipe, url, total: seconds, endsAt: Date.now() + seconds * 1000, left: null, done: false });
      Timers.set(list);
      timerTick();
    },
    toggle(id) {
      unlockAudio();
      Timers.update(id, t => {
        if (t.done) return;
        if (t.endsAt != null) {
          t.left = Math.max(1, leftOf(t, Date.now()));
          t.endsAt = null;
        } else {
          t.endsAt = Date.now() + t.left * 1000;
          t.left = null;
        }
      });
    },
    addMinute(id) {
      unlockAudio();
      Timers.update(id, t => {
        if (t.done) {
          t.done = false;
          t.doneAt = null;
          t.endsAt = Date.now() + 60000;
          t.left = null;
        } else if (t.endsAt != null) t.endsAt += 60000;
        else t.left += 60;
      });
    },
  };

  function renderChips(list, now) {
    const byId = new Map(list.map(t => [t.id, t]));
    for (const chip of $$('[data-timer]')) {
      const t = byId.get(chip.dataset.timer);
      const state = !t ? '' : t.done ? 'done' : t.endsAt == null ? 'paused' : 'running';
      chip.classList.toggle('running', state === 'running');
      chip.classList.toggle('paused', state === 'paused');
      chip.classList.toggle('done', state === 'done');
      const left = !t ? '' : t.done ? 'готово' : fmtClock(leftOf(t, now));
      const span = $('.tc-left', chip);
      if (span.textContent !== left) span.textContent = left;
      chip.setAttribute('aria-label', !t ? `Запустить таймер: ${chip.dataset.label}`
        : t.done ? 'Таймер сработал, выключить'
          : state === 'paused' ? `Пауза, осталось ${left}, продолжить` : `Осталось ${left}, поставить на паузу`);
    }
  }

  function renderDock(list, now) {
    if (!dock) {
      if (!list.length) return;
      dock = el('section', { class: 'timer-dock', 'aria-label': 'Таймеры' });
      document.body.append(dock);
    }
    const sorted = list.slice().sort((a, b) => (Number(!!b.done) - Number(!!a.done)) || (leftOf(a, now) - leftOf(b, now)));
    const seen = new Set();
    sorted.forEach((t, i) => {
      seen.add(t.id);
      let row = dockRows.get(t.id);
      if (!row) {
        row = el('div', { class: 'td-row' },
          el('a', { class: 'td-what', href: `${t.url}#step-${t.step}`, text: `Шаг ${t.step} · ${t.recipe}` }),
          el('span', { class: 'td-time' }),
          el('button', { type: 'button', class: 'td-plus', 'aria-label': 'Добавить минуту', onclick: () => Timer.addMinute(t.id) }, '+1'),
          el('button', { type: 'button', class: 'td-toggle', onclick: () => Timer.toggle(t.id) }),
          el('button', { type: 'button', class: 'td-stop', onclick: () => Timers.remove(t.id) }));
        dockRows.set(t.id, row);
      }
      const state = t.done ? 'done' : t.endsAt == null ? 'paused' : 'running';
      if (row.className !== `td-row ${state}`) row.className = `td-row ${state}`;
      const time = t.done ? `+${fmtClock((now - (t.doneAt || now)) / 1000)}` : fmtClock(leftOf(t, now));
      const timeEl = $('.td-time', row);
      if (timeEl.textContent !== time) timeEl.textContent = time;
      const tog = $('.td-toggle', row);
      tog.hidden = !!t.done;
      tog.textContent = state === 'paused' ? 'пуск' : 'пауза';
      const stop = $('.td-stop', row);
      stop.textContent = t.done ? 'стоп' : '×';
      stop.setAttribute('aria-label', t.done ? 'Выключить сигнал' : 'Убрать таймер');
      if (dock.children[i] !== row) dock.insertBefore(row, dock.children[i] || null);
    });
    for (const [id, row] of dockRows) {
      if (!seen.has(id)) { row.remove(); dockRows.delete(id); }
    }
    document.body.classList.toggle('has-timers', list.length > 0);
    document.body.style.setProperty('--dock-h', `${list.length ? dock.offsetHeight : 0}px`);
  }

  function timerTick() {
    const now = Date.now();
    let list = Timers.all();
    const fired = [];
    let changed = false;
    for (const t of list) {
      if (!t.done && t.endsAt != null && t.endsAt <= now) {
        t.done = true;
        t.doneAt = t.endsAt;
        changed = true;
        if (now - t.endsAt < 10 * 60 * 1000) fired.push(t);
      }
    }
    const kept = list.filter(t => !(t.done && now - (t.doneAt || now) > 6 * 3600 * 1000));
    if (kept.length !== list.length) { list = kept; changed = true; }
    if (changed) Timers.set(list);

    renderChips(list, now);
    renderDock(list, now);
    if (fired.length) alarm(fired);
    else if (ringHandle && !list.some(t => t.done)) stopRinging();

    holdScreen(list.some(t => !t.done && t.endsAt != null));
    if (list.length && !tickHandle) tickHandle = setInterval(timerTick, 500);
    if (!list.length && tickHandle) { clearInterval(tickHandle); tickHandle = null; }
  }

  // ---------------------------------------------------------------- старт
  const PAGES = { home: pageHome, recipe: pageRecipe, plan: pagePlan, shop: pageShop, add: pageAdd };
  updateBadge();
  timerTick();
  window.addEventListener('storage', e => {
    if (e.key === KEYS.shop) updateBadge();
    if (e.key === KEYS.timers) timerTick();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) timerTick(); });
  // звук после перезагрузки страницы разблокируется первым касанием
  document.addEventListener('pointerdown', () => { if (Timers.all().length) unlockAudio(); }, { passive: true });
  const start = PAGES[document.body.dataset.page];
  if (start) {
    Promise.resolve().then(start).catch(err => {
      console.error(err);
      toast(`Ошибка: ${err.message}`);
    });
  }
})();
