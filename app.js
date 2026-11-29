(() => {
  'use strict';

  const tree = globalThis.OutlineTree;
  const $ = (id) => document.getElementById(id);
  const editor = $('outline-list');
  const menu = $('node-menu');
  const storageKey = 'zhixu-outline-v1';
  const colors = {
    green: ['松绿', '#356950'], orange: ['陶橙', '#a24c2e'],
    blue: ['雾蓝', '#3f6387'], purple: ['暮紫', '#765486'],
  };
  const fields = ['title', 'body', 'notes'];
  const makeId = () => globalThis.crypto?.randomUUID?.() || `node-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const node = (values = {}) => ({
    id: makeId(), parentId: null, title: '', body: '', notes: '',
    color: '', done: false, image: '', showNotes: false, ...values,
  });
  const sample = () => ({
    title: '一个想法的生长', collapsed: [],
    rows: [
      node({ id: 'start', title: '梳理核心想法', body: '先确定一个值得深入的问题，再把零散的想法归拢起来。' }),
      node({ id: 'collect', title: '收集线索', body: '把灵感、观察和资料记下来。' }),
      node({ id: 'examples', parentId: 'collect', title: '记录具体案例', body: '保留能帮助回忆的细节。' }),
      node({ id: 'sources', parentId: 'examples', title: '标注来源' }),
      node({ id: 'connect', title: '建立联系', body: '找出想法之间的共同点。' }),
      node({ id: 'action', title: '列出下一步', body: '从今天能完成的一件事开始。' }),
      node({ id: 'review', title: '回顾并调整', body: '删掉重复的内容，补上遗漏的问题。' }),
    ],
  });

  function readDocument(data) {
    if (typeof data?.title !== 'string' || !Array.isArray(data.rows)) throw new Error('Invalid outline');
    const ancestors = new Set();
    const path = [];
    const seen = new Set();
    const rows = data.rows.map((item) => {
      if (typeof item?.id !== 'string' || !item.id || seen.has(item.id)) throw new Error('Invalid node');
      const parentId = item.parentId ?? null;
      if (parentId !== null && !ancestors.has(parentId)) throw new Error('Invalid hierarchy');
      while (path.length && path.at(-1) !== parentId) ancestors.delete(path.pop());
      seen.add(item.id);
      ancestors.add(item.id);
      path.push(item.id);
      const row = node({ id: item.id, parentId });
      for (const field of fields) row[field] = typeof item[field] === 'string' ? item[field] : '';
      row.color = Object.hasOwn(colors, item.color) ? item.color : '';
      row.done = Boolean(item.done);
      row.showNotes = Boolean(item.showNotes);
      row.image = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z\d+/=]+$/i.test(item.image) ? item.image : '';
      return row;
    });
    return { title: data.title, rows, collapsed: Array.isArray(data.collapsed) ? data.collapsed.filter((id) => seen.has(id)) : [] };
  }

  let state = sample();
  let versions = [];
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (stored) {
      state = readDocument(stored.current);
      versions = (stored.versions || []).slice(0, 12).flatMap((version) => {
        try { return [{ at: version.at, state: readDocument(version.state) }]; }
        catch { return []; }
      });
    }
  } catch { /* A fresh outline is still usable if browser storage is unavailable. */ }

  let selected = new Set();
  let anchor = null;
  let focusId = null;
  let view = 'outline';
  let menuId = null;
  let savedMenuRange = null;
  let imageId = null;
  let writing = null;
  let saveTimer;
  let drag = null;
  const undo = [];
  const redo = [];
  const rowElements = new Map();
  let rendered = [];

  const $row = (id) => rowElements.get(id);
  const rowById = (id) => state.rows.find((row) => row.id === id);
  const ids = () => [...selected];
  const make = (tag, className, value) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  };
  function button(className, title, text) {
    const element = make('button', className, text);
    element.type = 'button';
    element.title = title;
    element.setAttribute('aria-label', title);
    element.contentEditable = 'false';
    return element;
  }

  function message(text) { $('status').textContent = text; }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    try {
      let candidates = versions;
      for (;;) {
        try {
          localStorage.setItem(storageKey, JSON.stringify({ current: state, versions: candidates }));
          versions = candidates;
          break;
        } catch (error) {
          if (error.name !== 'QuotaExceededError' || !candidates.length) throw error;
          candidates = candidates.slice(0, -1);
        }
      }
      if ($('status').textContent === '正在编辑 · 自动保存') message('已保存到此浏览器');
      return true;
    } catch {
      message('浏览器未能保存 · 可导出备份');
      return false;
    }
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 400);
  }

  function remember(previous) {
    undo.push(previous);
    if (undo.length > 60) undo.shift();
    redo.length = 0;
    versions = [{ at: Date.now(), state: previous }, ...versions].slice(0, 12);
  }

  function finishWriting() { writing = null; }

  function change(next, text, restore = null) {
    if (next === state) return false;
    finishWriting();
    remember(state);
    state = next;
    render(restore);
    message(text);
    persist();
    return true;
  }

  function write(key, next) {
    const now = Date.now();
    if (!writing || writing.key !== key || now - writing.at > 1200) remember(state);
    writing = { key, at: now };
    state = next;
    scheduleSave();
    refreshControls();
  }

  function travel(from, to, text) {
    if (!from.length) return;
    finishWriting();
    const restore = captureRange();
    to.push(state);
    state = from.pop();
    closeMenu();
    if (document.activeElement === $('doc-title')) setText($('doc-title'), state.title);
    render(restore);
    message(text);
    persist();
  }

  function withRow(id, patch) {
    return { ...state, rows: state.rows.map((row) => row.id === id ? { ...row, ...patch } : row) };
  }

  function editorField(row, name, placeholder) {
    const element = make('div', `node-${name}`);
    element.dataset.field = name;
    element.dataset.placeholder = placeholder;
    element.setAttribute('aria-label', placeholder);
    setText(element, row[name]);
    return element;
  }

  function setText(element, value) {
    element.replaceChildren();
    element.classList.toggle('is-empty', !value);
    element.append(value ? document.createTextNode(value) : make('br'));
    if (value.endsWith('\n')) element.append(make('br'));
  }

  function createRow({ row, depth, hasChildren }, collapsed) {
    const element = make('div', 'node-row');
    element.dataset.id = row.id;
    element.dataset.depth = depth;
    element.tabIndex = -1;
    element.setAttribute('role', 'treeitem');
    element.setAttribute('aria-level', depth + 1);
    element.style.setProperty('--depth', depth);
    if (row.color) element.style.setProperty('--node-color', colors[row.color][1]);
    if (row.done) element.classList.add('is-done');
    if (hasChildren) element.setAttribute('aria-expanded', String(!collapsed));

    const gutter = make('div', 'node-gutter');
    gutter.contentEditable = 'false';
    const guides = make('span', 'node-guides');
    guides.setAttribute('aria-hidden', 'true');
    for (let level = 0; level < depth; level++) {
      const guide = make('i');
      guide.style.setProperty('--guide', level);
      guides.append(guide);
    }
    element.append(guides);
    const marker = hasChildren
      ? button('node-toggle', collapsed ? '展开子节点' : '折叠子节点', collapsed ? '▸' : '▾')
      : make('span', 'node-toggle node-leaf', '·');
    if (!hasChildren) marker.setAttribute('aria-hidden', 'true');
    if (hasChildren) marker.dataset.action = 'toggle';
    gutter.append(marker);
    const grip = button('node-handle', '节点操作菜单 · 拖拽移动 · Shift 单击多选', '⠿');
    grip.draggable = true;
    grip.dataset.action = 'menu';
    grip.setAttribute('aria-haspopup', 'menu');
    grip.setAttribute('aria-expanded', 'false');
    gutter.append(grip);
    element.append(gutter);

    const content = make('div', 'node-content');
    content.append(editorField(row, 'title', '输入标题'), editorField(row, 'body', '输入正文'));
    if (row.showNotes || row.notes) content.append(editorField(row, 'notes', '输入描述'));
    if (row.image) {
      const figure = make('figure', 'node-image');
      figure.contentEditable = 'false';
      const image = make('img');
      image.src = row.image;
      image.alt = row.title ? `${row.title}的图片` : '节点图片';
      image.loading = 'lazy';
      figure.append(image);
      content.append(figure);
    }
    element.append(content);
    return element;
  }

  function visibleItems() {
    if (!focusId) return tree.visibleRows(state.rows, new Set(state.collapsed));
    const root = rowById(focusId);
    const children = tree.visibleRows(state.rows, new Set(state.collapsed), focusId);
    if (state.collapsed.includes(focusId)) return [{ row: root, depth: 0, hasChildren: Boolean(children.length) }];
    return [{ row: root, depth: 0, hasChildren: Boolean(children.length) }, ...children.map((entry) => ({ ...entry, depth: entry.depth + 1 }))];
  }

  function render(restore = null) {
    if (focusId && !rowById(focusId)) focusId = null;
    const title = state.title || '未命名大纲';
    if (document.activeElement !== $('doc-title')) setText($('doc-title'), state.title);
    $('sidebar-doc-label').textContent = title;
    const breadcrumb = $('breadcrumb');
    breadcrumb.hidden = !focusId;
    if (focusId) breadcrumb.replaceChildren(button('', '返回完整大纲', `← 返回完整大纲 · ${rowById(focusId).title || '未命名节点'}`));
    rendered = visibleItems();
    selected = new Set(rendered.map(({ row }) => row.id).filter((id) => selected.has(id)));
    rowElements.clear();
    const fragment = document.createDocumentFragment();
    const collapsed = new Set(state.collapsed);
    for (const entry of rendered) {
      const element = createRow(entry, collapsed.has(entry.row.id));
      rowElements.set(entry.row.id, element);
      fragment.append(element);
    }
    editor.replaceChildren(fragment);
    $('outline').hidden = view !== 'outline';
    $('map').hidden = view !== 'map';
    $('outline-tab').setAttribute('aria-selected', String(view === 'outline'));
    $('map-tab').setAttribute('aria-selected', String(view === 'map'));
    if (view === 'map') renderMap();
    refreshControls();
    if (restore && view === 'outline') restoreRange(restore);
  }

  function refreshControls() {
    for (const [id, element] of rowElements) {
      element.classList.toggle('is-selected', selected.has(id));
      element.setAttribute('aria-selected', String(selected.has(id)));
    }
    $('undo').disabled = !undo.length;
    $('redo').disabled = !redo.length;
    const range = document.activeElement === editor ? captureRange() : null;
    const count = range && !range.collapsed ? selectionRows(range).length : selected.size;
    $('selection-count').textContent = count ? `已选 ${count} 项` : `${state.rows.length} 个节点`;
    for (const id of ['indent', 'outdent', 'delete-selection']) $(id).disabled = count === 0 || view !== 'outline';
  }

  function select(id, mode = 'single') {
    if (!id) {
      selected.clear();
      anchor = null;
    } else if (mode === 'range' && $row(anchor)) {
      const publicIds = rendered.map(({ row }) => row.id);
      const ends = [publicIds.indexOf(anchor), publicIds.indexOf(id)].sort((a, b) => a - b);
      selected = new Set(publicIds.slice(ends[0], ends[1] + 1));
    } else if (mode === 'toggle') {
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      anchor = id;
    } else {
      selected = new Set([id]);
      anchor = id;
    }
    refreshControls();
  }

  const fieldIn = (element) => (element?.nodeType === 1 ? element : element?.parentElement)?.closest('[data-field]');
  const elementFor = ({ id, field }) => $row(id)?.querySelector(`[data-field="${field}"]`);
  const point = (element, offset) => ({ id: element.closest('.node-row').dataset.id, field: element.dataset.field, offset });

  function endpoint(container, offset, forward) {
    const field = fieldIn(container);
    if (field && editor.contains(field)) {
      const range = document.createRange();
      range.selectNodeContents(field);
      range.setEnd(container, offset);
      return point(field, range.toString().length);
    }
    if (container !== editor && !editor.contains(container)) return null;
    const marker = document.createRange();
    marker.setStart(container, offset);
    marker.collapse(true);
    const elements = [...editor.querySelectorAll('[data-field]')];
    for (const candidate of forward ? elements : elements.reverse()) {
      const edge = document.createRange();
      edge.selectNodeContents(candidate);
      edge.collapse(forward);
      const order = edge.compareBoundaryPoints(Range.START_TO_START, marker);
      if (forward ? order >= 0 : order <= 0) return point(candidate, forward ? 0 : candidate.textContent.length);
    }
    return null;
  }

  function captureRange() {
    const selection = getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
    const start = endpoint(range.startContainer, range.startOffset, true);
    const end = range.collapsed ? start : endpoint(range.endContainer, range.endOffset, false);
    return start && end ? { start, end, collapsed: range.collapsed } : null;
  }

  function restoreRange(saved) {
    const first = elementFor(saved.start);
    const last = elementFor(saved.end);
    if (!first || !last) return;
    editor.focus({ preventScroll: true });
    const range = document.createRange();
    const place = (method, element, offset) => {
      if (element.lastChild?.nodeName === 'BR' && element.firstChild !== element.lastChild && offset === element.textContent.length) range[method](element, 1);
      else if (element.firstChild?.nodeType === Node.TEXT_NODE) range[method](element.firstChild, Math.min(offset, element.textContent.length));
      else range[method](element, 0);
    };
    place('setStart', first, saved.start.offset);
    place('setEnd', last, saved.end.offset);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function caret(id, field, offset = 0) {
    const position = { id, field, offset };
    return { start: position, end: position, collapsed: true };
  }

  function across(range) {
    return range && !range.collapsed && (range.start.id !== range.end.id || range.start.field !== range.end.field);
  }

  function selectionRows(range = captureRange()) {
    if (!range || range.collapsed) return ids();
    const all = rendered.map(({ row }) => row.id);
    const from = all.indexOf(range.start.id);
    const to = all.indexOf(range.end.id);
    return from < 0 || to < from ? ids() : all.slice(from, to + 1);
  }

  function changeLevel(direction, range = captureRange()) {
    const chosen = selectionRows(range).filter((id) => id !== focusId);
    if (!chosen.length) return;
    const rows = direction === 1 ? tree.indentRows(state.rows, chosen) : tree.outdentRows(state.rows, chosen, focusId);
    if (rows === state.rows) {
      message(direction === 1 ? '前面没有可作为父节点的同级节点' : '当前节点已在可提升的最高层级');
      return;
    }
    const parentById = tree.indexTree(rows).byId;
    const parents = new Set(chosen.map((id) => parentById.get(id)?.parentId));
    selected = new Set(chosen);
    change({ ...state, rows, collapsed: state.collapsed.filter((id) => !parents.has(id)) }, direction === 1 ? '已缩进' : '已提升一级', range);
    if (!range) $row(chosen.at(-1))?.querySelector('.node-handle').focus({ preventScroll: true });
  }

  function toggle(id) {
    const set = new Set(state.collapsed);
    const wasCollapsed = set.delete(id);
    if (!wasCollapsed) set.add(id);
    finishWriting();
    state = { ...state, collapsed: [...set] };
    render();
    $row(id)?.querySelector('.node-toggle').focus({ preventScroll: true });
    message(wasCollapsed ? '已展开子节点' : '已折叠子节点');
    persist();
  }

  function collapseAll(collapsed) {
    const values = collapsed ? [...tree.indexTree(state.rows).children.keys()].filter(Boolean) : [];
    state = { ...state, collapsed: values };
    render();
    message(collapsed ? '已全部折叠' : '已全部展开');
    persist();
  }

  function addSibling(range, useLast = false) {
    if (range && !range.collapsed) {
      if (across(range)) replaceAcross(range, '', true);
      else replaceSingle(range, '', true);
      return;
    }
    const current = rowById(range?.start.id ?? (useLast ? null : ids().at(-1)));
    const focusRoot = current?.id === focusId && Boolean(focusId);
    const parentId = focusRoot ? focusId : current ? current.parentId : focusId;
    const next = node({ parentId });
    const rows = tree.insertRow(state.rows, next, focusRoot ? null : current?.id);
    selected = new Set([next.id]);
    anchor = next.id;
    view = 'outline';
    const startField = range?.start.field === 'body' ? 'body' : 'title';
    change({ ...state, rows, collapsed: state.collapsed.filter((id) => id !== parentId) }, '已添加同级节点', caret(next.id, startField));
    $row(next.id)?.scrollIntoView({ block: 'nearest' });
  }

  function removeNodes(chosen = ids()) {
    const rows = tree.removeRows(state.rows, chosen);
    if (rows === state.rows) return;
    const previouslyVisible = rendered.map(({ row }) => row.id);
    const removedIndex = previouslyVisible.findIndex((id) => chosen.includes(id));
    const survivors = new Set(rows.map((row) => row.id));
    const nearest = previouslyVisible.slice(removedIndex).find((id) => survivors.has(id)) ?? previouslyVisible.slice(0, removedIndex).findLast((id) => survivors.has(id));
    selected = new Set(nearest ? [nearest] : []);
    anchor = nearest;
    change({ ...state, rows, collapsed: state.collapsed.filter((id) => survivors.has(id)) }, `已删除 ${state.rows.length - rows.length} 个节点`);
    if (nearest) $row(nearest)?.querySelector('.node-handle').focus({ preventScroll: true });
    else $('add-node').focus();
  }

  function replaceSingle(range, inserted, newLine = false) {
    const { start, end } = range;
    const row = rowById(start.id);
    const source = row[start.field];
    let next = withRow(start.id, { [start.field]: source.slice(0, start.offset) + inserted + source.slice(end.offset) });
    if (newLine) {
      const peer = node({ parentId: row.id === focusId ? focusId : row.parentId });
      next = { ...next, rows: tree.insertRow(next.rows, peer, row.id === focusId ? null : row.id), collapsed: next.collapsed.filter((id) => id !== peer.parentId) };
      selected = new Set([peer.id]);
      anchor = peer.id;
      change(next, '已添加同级节点', caret(peer.id, start.field === 'body' ? 'body' : 'title'));
    } else {
      change(next, '已更新文字', caret(start.id, start.field, start.offset + inserted.length));
    }
  }

  function replaceAcross(range, inserted, newLine = false) {
    const { start, end } = range;
    const chosen = selectionRows(range);
    const removed = new Set(chosen.slice(1, -1));
    const original = tree.indexTree(state.rows).byId;
    const fieldsInRange = [...editor.querySelectorAll('[data-field]')];
    const firstIndex = fieldsInRange.indexOf(elementFor(start));
    const lastIndex = fieldsInRange.indexOf(elementFor(end));
    const patches = new Map();
    for (let index = firstIndex; index <= lastIndex; index++) {
      const field = fieldsInRange[index];
      const fieldId = field.closest('.node-row').dataset.id;
      if (removed.has(fieldId)) continue;
      const name = field.dataset.field;
      const value = original.get(fieldId)[name];
      const patch = patches.get(fieldId) || {};
      patch[name] = index === firstIndex ? value.slice(0, start.offset) + inserted : index === lastIndex ? value.slice(end.offset) : '';
      patches.set(fieldId, patch);
    }
    let rows = state.rows.filter((row) => !removed.has(row.id)).map((row) => {
      let parentId = row.parentId;
      while (removed.has(parentId)) parentId = original.get(parentId).parentId;
      return patches.has(row.id) || parentId !== row.parentId ? { ...row, ...patches.get(row.id), parentId } : row;
    });
    let restore = caret(start.id, start.field, start.offset + inserted.length);
    if (newLine) {
      const host = original.get(start.id);
      const peer = node({ parentId: host.id === focusId ? focusId : host.parentId });
      rows = tree.insertRow(rows, peer, host.id === focusId ? null : host.id);
      restore = caret(peer.id, start.field === 'body' ? 'body' : 'title');
    }
    selected = new Set([restore.start.id]);
    anchor = restore.start.id;
    change({ ...state, rows, collapsed: state.collapsed.filter((id) => !removed.has(id)) }, newLine ? '已添加同级节点' : '已更新选中文字', restore);
  }

  function splitText(range) {
    if (!range || range.collapsed || across(range)) return;
    const { start, end } = range;
    const row = rowById(start.id);
    const source = row[start.field];
    const left = source.slice(0, start.offset);
    const middle = source.slice(start.offset, end.offset);
    const right = source.slice(end.offset);
    if (!middle.trim()) return;
    const group = tree.indexTree(state.rows).children.get(row.id) || [];
    if (row.id === focusId || group.length) {
      message('可以从没有子节点的段落中拆出文字');
      return;
    }
    const field = start.field === 'title' ? 'title' : 'body';
    const extracted = node({ parentId: row.parentId, [field]: middle });
    let rows = tree.insertRow(withRow(row.id, { [start.field]: left }).rows, extracted, row.id);
    if (right) rows = tree.insertRow(rows, node({ parentId: row.parentId, [field]: right }), extracted.id);
    selected = new Set([extracted.id]);
    anchor = extracted.id;
    change({ ...state, rows }, '已拆出同级节点', caret(extracted.id, field, middle.length));
  }

  function setView(next, restore = null) {
    finishWriting();
    closeMenu();
    view = next;
    render(restore);
  }

  function renderMap() {
    const list = make('ul', 'map-tree');
    const center = make('li');
    center.append(make('div', 'map-card map-root', state.title || '未命名大纲'));
    const groups = tree.indexTree(state.rows).children;
    const collapsed = new Set(state.collapsed);
    const stack = [{ container: center, group: focusId ? [rowById(focusId)] : groups.get(null) }];
    while (stack.length) {
      const { container, group } = stack.pop();
      if (!group?.length) continue;
      const descendants = make('ul', 'map-descendants');
      for (const row of group) {
        const item = make('li');
        const card = button('map-node map-card', `在大纲中编辑 ${row.title || row.body || '未命名节点'}`);
        card.dataset.id = row.id;
        if (row.done) card.classList.add('is-done');
        if (row.color) card.style.setProperty('--node-color', colors[row.color][1]);
        card.append(make('span', 'map-node-title', row.title || '未命名节点'));
        if (row.body) card.append(make('small', 'map-body', row.body));
        const children = groups.get(row.id);
        if (collapsed.has(row.id) && children?.length) card.append(make('small', 'map-body', `已折叠 ${children.length} 个子节点`));
        else stack.push({ container: item, group: children });
        item.append(card);
        descendants.append(item);
      }
      container.append(descendants);
    }
    list.append(center);
    $('map').replaceChildren(list);
  }

  function enterNode(id, fromLink = false) {
    if (!rowById(id)) return;
    focusId = id;
    selected = new Set([id]);
    anchor = id;
    setView('outline', caret(id, 'title'));
    $row(id)?.scrollIntoView({ block: 'nearest' });
    if (fromLink) message('已定位到链接中的节点');
  }

  function closeMenu() {
    $row(menuId)?.querySelector('.node-handle').setAttribute('aria-expanded', 'false');
    menuId = null;
    menu.hidden = true;
  }

  function openMenu(id, grip) {
    if (menuId === id) { closeMenu(); return; }
    closeMenu();
    const row = rowById(id);
    menuId = id;
    grip.setAttribute('aria-expanded', 'true');
    menu.setAttribute('role', 'menu');
    menu.replaceChildren();
    const action = (label, command, extra = '') => {
      const element = button(`menu-item ${extra}`, label, label);
      element.setAttribute('role', 'menuitem');
      element.addEventListener('click', () => {
        closeMenu();
        command();
        if (document.activeElement === document.body) $row(id)?.querySelector('.node-handle')?.focus({ preventScroll: true });
      });
      menu.append(element);
    };
    action('进入当前节点', () => enterNode(id));
    action(row.done ? '取消完成' : '标为完成', () => change(withRow(id, { done: !row.done }), row.done ? '已取消完成' : '已标为完成'));
    action('编辑描述', () => {
      const position = caret(id, 'notes', row.notes.length);
      if (row.showNotes || row.notes) restoreRange(position);
      else change(withRow(id, { showNotes: true }), '可编辑节点描述', position);
    });
    action('复制节点链接', () => copyLink(id));
    action(row.image ? '替换图片' : '添加图片', () => {
      imageId = id;
      $('image-input').click();
    });
    if (row.image) action('移除图片', () => change(withRow(id, { image: '' }), '已移除图片'));
    if (savedMenuRange?.start.id === id && !savedMenuRange.collapsed && !across(savedMenuRange)) {
      action('将选中文字拆为节点', () => splitText(savedMenuRange));
    }
    menu.append(make('div', 'menu-separator'));
    const palette = make('div', 'menu-colors');
    palette.append(make('span', 'menu-color-label', '节点颜色'));
    for (const [key, [label, value]] of Object.entries({ '': ['默认', '#737970'], ...colors })) {
      const swatch = button('menu-color', label, key === row.color ? '✓' : '');
      swatch.style.setProperty('--swatch', value);
      swatch.setAttribute('role', 'menuitemradio');
      swatch.setAttribute('aria-checked', String(key === row.color));
      swatch.addEventListener('click', () => {
        closeMenu();
        if (key !== row.color) change(withRow(id, { color: key }), '已更新节点颜色');
        $row(id)?.querySelector('.node-handle')?.focus({ preventScroll: true });
      });
      palette.append(swatch);
    }
    menu.append(palette, make('div', 'menu-separator'));
    action('删除节点及子树', () => removeNodes([id]), 'menu-danger');
    menu.hidden = false;
    const bounds = grip.getBoundingClientRect();
    menu.style.left = `${Math.max(10, Math.min(bounds.right + 8, innerWidth - menu.offsetWidth - 12))}px`;
    menu.style.top = `${Math.max(10, Math.min(bounds.top, innerHeight - menu.offsetHeight - 12))}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }

  async function copyLink(id) {
    const url = new URL(location.href);
    url.hash = `node=${encodeURIComponent(id)}`;
    try {
      await navigator.clipboard.writeText(url.href);
      message('已复制链接 · 在保存此大纲的浏览器内定位节点');
    } catch {
      window.prompt('复制此节点链接', url.href);
    }
  }

  function followLink() {
    if (!location.hash.startsWith('#node=')) return;
    let id;
    try { id = decodeURIComponent(location.hash.slice(6)); }
    catch { return; }
    if (rowById(id)) enterNode(id, true);
    else message('此浏览器中的大纲没有该节点');
  }

  function dragPosition(event, element) {
    const box = element.getBoundingClientRect();
    const vertical = (event.clientY - box.top) / box.height;
    if (vertical < 0.28) return 'before';
    if (vertical > 0.72) return 'after';
    return 'inside';
  }

  function clearDrop() {
    if (drag?.element) drag.element.classList.remove('drop-before', 'drop-after', 'drop-inside');
    if (drag) drag.element = null;
  }

  function clearDrag() {
    clearDrop();
    drag = null;
    editor.classList.remove('is-dragging');
  }

  editor.addEventListener('dragstart', (event) => {
    const grip = event.target.closest('.node-handle');
    if (!grip) { event.preventDefault(); return; }
    const id = grip.closest('.node-row').dataset.id;
    if (id === focusId) { event.preventDefault(); return; }
    closeMenu();
    if (!selected.has(id)) select(id);
    const roots = tree.rootSelection(state.rows, ids().filter((selectedId) => selectedId !== focusId));
    const subtree = new Set(roots.flatMap((rootId) => tree.subtreeRows(state.rows, rootId).map((row) => row.id)));
    drag = { roots, subtree, element: null };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', rowById(id).title || '节点');
    editor.classList.add('is-dragging');
  });

  editor.addEventListener('dragover', (event) => {
    if (!drag) return;
    const row = event.target.closest('.node-row');
    const position = row && dragPosition(event, row);
    clearDrop();
    if (!row || drag.subtree.has(row.dataset.id) || (row.dataset.id === focusId && position !== 'inside')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    drag.element = row;
    drag.position = position;
    row.classList.add(`drop-${position}`);
  });

  editor.addEventListener('drop', (event) => {
    if (!drag) return;
    event.preventDefault();
    const { roots, element, position } = drag;
    const target = event.target.closest('.node-row');
    clearDrag();
    if (!element || target !== element) return;
    const targetId = target.dataset.id;
    const rows = tree.moveRows(state.rows, roots, targetId, position);
    if (rows !== state.rows) {
      change({ ...state, rows, collapsed: state.collapsed.filter((id) => position !== 'inside' || id !== targetId) }, '已移动节点及其子树');
      $row(roots[0])?.querySelector('.node-handle').focus({ preventScroll: true });
    }
  });
  document.addEventListener('dragend', clearDrag);

  editor.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.node-handle')) savedMenuRange = captureRange();
  });

  editor.addEventListener('click', (event) => {
    const element = event.target.closest('.node-row');
    if (!element) return;
    const id = element.dataset.id;
    const control = event.target.closest('[data-action]');
    if (control?.dataset.action === 'toggle') { toggle(id); return; }
    if (control?.dataset.action === 'menu') {
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        closeMenu();
        getSelection()?.removeAllRanges();
        select(id, event.shiftKey ? 'range' : 'toggle');
        return;
      }
      if (!selected.has(id) || selected.size < 2) select(id);
      openMenu(id, control);
      return;
    }
    const range = captureRange();
    if (!range || range.collapsed) select(id);
  });

  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !event.target.closest('.node-handle')) closeMenu();
  });
  window.addEventListener('resize', closeMenu);
  window.addEventListener('scroll', closeMenu, true);

  editor.addEventListener('beforeinput', (event) => {
    const range = captureRange();
    if (!event.cancelable) return;
    const { inputType } = event;
    if (!range) {
      event.preventDefault();
      if (!rendered.length && (inputType === 'insertText' || inputType === 'insertParagraph')) addInitialText(event.data || '');
      return;
    }
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      event.preventDefault();
      if (inputType === 'historyUndo') travel(undo, redo, '已撤销');
      else travel(redo, undo, '已重做');
      return;
    }
    if (inputType.startsWith('format')) { event.preventDefault(); return; }
    if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      event.preventDefault();
      addSibling(range);
      return;
    }
    if (across(range) && (inputType.startsWith('delete') || inputType.startsWith('insert'))) {
      event.preventDefault();
      replaceAcross(range, event.data || '');
      return;
    }
    if (range.collapsed && inputType.startsWith('delete')) {
      const text = rowById(range.start.id)[range.start.field];
      if ((inputType.endsWith('Backward') && range.start.offset === 0) ||
          (inputType.endsWith('Forward') && range.start.offset === text.length)) event.preventDefault();
    }
  });

  editor.addEventListener('input', () => {
    const range = captureRange();
    if (!range) return;
    const { id, field } = range.start;
    const element = elementFor(range.start);
    const value = element.textContent;
    element.classList.toggle('is-empty', !value);
    if (rowById(id)[field] === value) return;
    write(`${id}:${field}`, withRow(id, { [field]: value }));
    select(id);
    message('正在编辑 · 自动保存');
  });

  function copyRange(range, clipboard) {
    const elements = [...editor.querySelectorAll('[data-field]')];
    const first = elements.indexOf(elementFor(range.start));
    const last = elements.indexOf(elementFor(range.end));
    const text = elements.slice(first, last + 1).map((element, index, included) => {
      const start = index === 0 ? range.start.offset : 0;
      const end = index === included.length - 1 ? range.end.offset : element.textContent.length;
      return element.textContent.slice(start, end);
    }).join('\n');
    clipboard.setData('text/plain', text);
  }

  for (const type of ['copy', 'cut']) editor.addEventListener(type, (event) => {
    const range = captureRange();
    if (!range || range.collapsed || !event.clipboardData) return;
    event.preventDefault();
    copyRange(range, event.clipboardData);
    if (type !== 'cut') return;
    if (across(range)) replaceAcross(range, '');
    else replaceSingle(range, '');
  });

  editor.addEventListener('paste', (event) => {
    const range = captureRange();
    if (!event.clipboardData) return;
    event.preventDefault();
    const data = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!data) return;
    if (!range) {
      if (!rendered.length) addInitialText(data);
    } else if (across(range)) replaceAcross(range, data);
    else replaceSingle(range, data);
  });

  function addInitialText(text) {
    const first = node({ title: text });
    selected = new Set([first.id]);
    anchor = first.id;
    change({ ...state, rows: [first] }, '已添加节点', caret(first.id, 'title', text.length));
  }

  document.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (!menu.hidden) {
      if (event.key === 'Escape') {
        const grip = $row(menuId)?.querySelector('.node-handle');
        closeMenu();
        grip?.focus();
        event.preventDefault();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const buttons = [...menu.querySelectorAll('button')];
        const current = buttons.indexOf(document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        buttons[(current + step + buttons.length) % buttons.length]?.focus();
        event.preventDefault();
      } else if (event.key === 'Tab') closeMenu();
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const target = event.target;
    const inEditor = editor.contains(target);
    const isControl = Boolean(target.closest('button'));
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (command && (key === 'z' || key === 'y')) {
      event.preventDefault();
      if (key === 'y' || event.shiftKey) travel(redo, undo, '已重做');
      else travel(undo, redo, '已撤销');
      return;
    }
    if (!inEditor) return;
    const range = isControl ? null : captureRange();
    if (command && key === 'a' && !isControl) {
      const editable = [...editor.querySelectorAll('[data-field]')];
      if (editable.length) {
        event.preventDefault();
        restoreRange({ start: point(editable[0], 0), end: point(editable.at(-1), editable.at(-1).textContent.length) });
      }
      return;
    }
    if (command) return;
    const grip = target.closest('.node-handle');
    if (grip && event.shiftKey && (key === 'arrowup' || key === 'arrowdown')) {
      const currentId = grip.closest('.node-row').dataset.id;
      const index = rendered.findIndex(({ row }) => row.id === currentId);
      if (!anchor) select(currentId);
      const adjacent = rendered[index + (key === 'arrowup' ? -1 : 1)];
      if (adjacent) {
        select(adjacent.row.id, 'range');
        $row(adjacent.row.id).querySelector('.node-handle').focus();
      }
      event.preventDefault();
      return;
    }
    if (key === 'tab' && (range || (grip && selected.size))) {
      event.preventDefault();
      if (range?.collapsed && !selected.has(range.start.id)) select(range.start.id);
      changeLevel(event.shiftKey ? -1 : 1, range);
    } else if (key === 'enter' && !isControl) {
      event.preventDefault();
      if (event.altKey && range) {
        if (across(range)) replaceAcross(range, '\n');
        else replaceSingle(range, '\n');
      } else addSibling(range);
    } else if (key === 'delete' || key === 'backspace') {
      if (across(range)) { event.preventDefault(); replaceAcross(range, ''); }
      else if (isControl && selected.size) { event.preventDefault(); removeNodes(); }
    }
  });

  $('doc-title').addEventListener('beforeinput', (event) => {
    if (['insertParagraph', 'insertLineBreak'].includes(event.inputType) || event.inputType.startsWith('format')) event.preventDefault();
  });
  $('doc-title').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); $('doc-title').blur(); }
  });
  $('doc-title').addEventListener('input', () => {
    const title = $('doc-title').textContent;
    if (title === state.title) return;
    $('doc-title').classList.toggle('is-empty', !title);
    $('sidebar-doc-label').textContent = title || '未命名大纲';
    write('document-title', { ...state, title });
    if (view === 'map') renderMap();
  });
  $('doc-title').addEventListener('blur', finishWriting);
  $('doc-title').addEventListener('paste', (event) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    document.execCommand('insertText', false, event.clipboardData.getData('text/plain').replace(/\s*\r?\n\s*/g, ' '));
  });

  document.addEventListener('selectionchange', () => {
    if (document.activeElement === editor) refreshControls();
  });

  for (const id of ['indent', 'outdent', 'delete-selection']) {
    $(id).addEventListener('pointerdown', (event) => { if (captureRange()) event.preventDefault(); });
  }
  $('indent').addEventListener('click', () => changeLevel(1));
  $('outdent').addEventListener('click', () => changeLevel(-1));
  $('delete-selection').addEventListener('click', () => {
    const range = captureRange();
    if (across(range)) replaceAcross(range, '');
    else if (range && !range.collapsed) replaceSingle(range, '');
    else removeNodes();
  });
  $('undo').addEventListener('click', () => travel(undo, redo, '已撤销'));
  $('redo').addEventListener('click', () => travel(redo, undo, '已重做'));
  $('add-node').addEventListener('click', () => addSibling(null, true));
  $('collapse-all').addEventListener('click', () => collapseAll(true));
  $('expand-all').addEventListener('click', () => collapseAll(false));
  $('outline-tab').addEventListener('click', () => setView('outline'));
  $('map-tab').addEventListener('click', () => setView('map'));
  for (const id of ['sidebar-doc', 'breadcrumb']) {
    $(id).addEventListener('click', () => { focusId = null; setView('outline'); });
  }
  $('map').addEventListener('click', (event) => {
    const card = event.target.closest('.map-node');
    if (card) enterNode(card.dataset.id);
  });

  $('image-input').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    const id = imageId;
    event.target.value = '';
    if (!file || !rowById(id)) return;
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > 12 * 1024 * 1024) {
      message('请选择 12 MB 以内的 PNG、JPG、WebP、GIF 或 AVIF 图片');
      return;
    }
    try {
      const image = await createImageBitmap(file);
      const ratio = Math.min(1, 1200 / Math.max(image.width, image.height));
      const canvas = make('canvas');
      canvas.width = Math.max(1, Math.round(image.width * ratio));
      canvas.height = Math.max(1, Math.round(image.height * ratio));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      if (rowById(id)) change(withRow(id, { image: canvas.toDataURL('image/webp', 0.8) }), '已添加图片');
    } catch { message('无法读取这张图片'); }
  });

  $('help').addEventListener('click', () => $('shortcuts').showModal());
  $('close-shortcuts').addEventListener('click', () => $('shortcuts').close());

  function historyDetails(version) {
    const timestamp = new Date(version.at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
    return `${timestamp} · ${version.state.rows.length} 个节点`;
  }

  function showHistory() {
    const list = $('history-list');
    list.replaceChildren();
    if (!versions.length) list.append(make('p', 'history-empty', '编辑后，先前的版本会出现在这里。'));
    for (const version of versions) {
      const item = make('details', 'history-item');
      item.append(make('summary', '', `${version.state.title || '未命名大纲'} · ${historyDetails(version)}`));
      const preview = make('ul', 'history-preview');
      const depths = tree.indexTree(version.state.rows).depths;
      for (const row of version.state.rows) {
        const label = [row.title, row.body].filter(Boolean).join(' · ') || '未命名节点';
        const line = make('li', '', label);
        line.style.marginInlineStart = `${Math.min(depths.get(row.id), 12)}em`;
        preview.append(line);
      }
      item.append(preview);
      const restore = button('history-restore', '恢复此版本', '恢复此版本');
      restore.addEventListener('click', () => {
        $('history-dialog').close();
        focusId = null;
        selected.clear();
        change(version.state, '已恢复所选版本');
      });
      item.append(restore);
      list.append(item);
    }
    $('history-dialog').showModal();
  }

  $('history').addEventListener('click', showHistory);
  $('close-history').addEventListener('click', () => $('history-dialog').close());
  $('new-outline').addEventListener('click', () => {
    if (state.rows.length && !window.confirm('新建空白大纲？当前内容可从历史版本恢复。')) return;
    focusId = null;
    view = 'outline';
    selected.clear();
    change({ title: '未命名大纲', rows: [], collapsed: [] }, '已新建空白大纲');
    $('doc-title').focus();
  });
  $('export-outline').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    const link = make('a');
    link.href = url;
    link.download = `${(state.title || '思维大纲').replace(/[\\/:*?"<>|]/g, '_')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message('已导出大纲');
  });
  const importer = make('input');
  importer.type = 'file';
  importer.accept = '.json,application/json';
  importer.hidden = true;
  document.body.append(importer);
  $('import-outline').addEventListener('click', () => importer.click());
  importer.addEventListener('change', async () => {
    const file = importer.files[0];
    importer.value = '';
    if (!file) return;
    try {
      const restored = readDocument(JSON.parse(await file.text()));
      focusId = null;
      view = 'outline';
      selected.clear();
      change(restored, '已导入大纲');
    } catch { message('无法导入，请选择枝序导出的 JSON 大纲'); }
  });

  window.addEventListener('hashchange', followLink);
  window.addEventListener('pagehide', () => { if (saveTimer) persist(); });
  render();
  followLink();
})();
