(function () {
  'use strict';

  function indexTree(rows) {
    const byId = new Map();
    const children = new Map([[null, []]]);
    const depths = new Map();

    for (const row of rows) {
      byId.set(row.id, row);
      depths.set(row.id, (depths.get(row.parentId) ?? -1) + 1);
      if (!children.has(row.parentId)) children.set(row.parentId, []);
      children.get(row.parentId).push(row);
    }

    return { byId, children, depths };
  }

  function* walk(children, roots, collapsed = new Set()) {
    const pending = [];
    for (let index = roots.length - 1; index >= 0; index -= 1) {
      pending.push({ row: roots[index], depth: 0 });
    }

    while (pending.length) {
      const { row, depth } = pending.pop();
      const childRows = children.get(row.id) ?? [];
      yield { row, depth, hasChildren: childRows.length > 0 };

      if (collapsed.has(row.id)) continue;
      for (let index = childRows.length - 1; index >= 0; index -= 1) {
        pending.push({ row: childRows[index], depth: depth + 1 });
      }
    }
  }

  function flatten(children) {
    return Array.from(walk(children, children.get(null)), ({ row }) => row);
  }

  function visibleRows(rows, collapsed = new Set(), focusId = null) {
    const { byId, children } = indexTree(rows);
    const rootId = byId.has(focusId) ? focusId : null;
    return Array.from(walk(children, children.get(rootId) ?? [], collapsed));
  }

  function subtreeRows(rows, rootId) {
    const { byId, children } = indexTree(rows);
    const root = byId.get(rootId);
    if (!root) return [];
    return Array.from(walk(children, [root]), ({ row }) => row);
  }

  function selectionScope(rows, selectedIds) {
    const selected = new Set(selectedIds);
    const roots = [];
    const subtreeIds = new Set();

    for (const row of rows) {
      if (subtreeIds.has(row.parentId)) {
        subtreeIds.add(row.id);
      } else if (selected.has(row.id)) {
        subtreeIds.add(row.id);
        roots.push(row.id);
      }
    }

    return { roots, subtreeIds };
  }

  function rootSelection(rows, selectedIds) {
    return selectionScope(rows, selectedIds).roots;
  }

  function insertRow(rows, row, afterId = null) {
    const { byId, children } = indexTree(rows);
    const { id, parentId } = row;
    if (byId.has(id) || (parentId !== null && !byId.has(parentId))) return rows;

    const siblings = children.get(parentId) ?? [];
    const afterIndex = siblings.findIndex((sibling) => sibling.id === afterId);
    const insertIndex = afterIndex === -1 ? siblings.length : afterIndex + 1;
    siblings.splice(insertIndex, 0, row);
    children.set(parentId, siblings);
    return flatten(children);
  }

  function detachRows(children, movingRows) {
    const ids = new Set(movingRows.map((row) => row.id));
    const parentIds = new Set(movingRows.map((row) => row.parentId));
    for (const parentId of parentIds) {
      children.set(parentId, children.get(parentId).filter((row) => !ids.has(row.id)));
    }
  }

  function withParent(row, parentId) {
    return row.parentId === parentId ? row : { ...row, parentId };
  }

  function indentRows(rows, selectedIds) {
    const { byId, children } = indexTree(rows);
    const selected = new Set(rootSelection(rows, selectedIds));
    const affectedParents = new Set(Array.from(selected, (id) => byId.get(id).parentId));
    const moves = [];

    for (const parentId of affectedParents) {
      let previousSibling = null;
      for (const row of children.get(parentId)) {
        if (!selected.has(row.id)) {
          previousSibling = row;
        } else if (previousSibling) {
          moves.push({ row, parentId: previousSibling.id });
        }
      }
    }

    if (!moves.length) return rows;
    detachRows(children, moves.map(({ row }) => row));
    for (const { row, parentId } of moves) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(withParent(row, parentId));
    }
    return flatten(children);
  }

  function outdentRows(rows, selectedIds, focusId = null) {
    const { byId, children } = indexTree(rows);
    const selected = rootSelection(rows, selectedIds).map((id) => byId.get(id));
    const movingRows = selected.filter((row) => row.parentId !== null && row.parentId !== focusId);
    if (!movingRows.length) return rows;

    const rowsByParent = new Map();
    const affectedGrandparents = new Set();
    for (const row of movingRows) {
      const parent = byId.get(row.parentId);
      if (!rowsByParent.has(parent.id)) rowsByParent.set(parent.id, []);
      rowsByParent.get(parent.id).push(withParent(row, parent.parentId));
      affectedGrandparents.add(parent.parentId);
    }

    detachRows(children, movingRows);
    for (const grandparentId of affectedGrandparents) {
      const siblings = children.get(grandparentId);
      const promotedSiblings = siblings.flatMap((row) => [row, ...(rowsByParent.get(row.id) ?? [])]);
      children.set(grandparentId, promotedSiblings);
    }
    return flatten(children);
  }

  function moveRows(rows, selectedIds, targetId, position) {
    const { roots, subtreeIds } = selectionScope(rows, selectedIds);
    if (!roots.length || subtreeIds.has(targetId)) return rows;
    if (!['before', 'after', 'inside'].includes(position)) return rows;

    const { byId, children } = indexTree(rows);
    const target = byId.get(targetId);
    if (!target) return rows;

    const movingRows = roots.map((id) => byId.get(id));
    detachRows(children, movingRows);
    const parentId = position === 'inside' ? target.id : target.parentId;
    const siblings = children.get(parentId) ?? [];
    let insertIndex = siblings.length;
    if (position !== 'inside') {
      const targetIndex = siblings.findIndex((row) => row.id === target.id);
      insertIndex = position === 'after' ? targetIndex + 1 : targetIndex;
    }

    const moved = movingRows.map((row) => withParent(row, parentId));
    children.set(parentId, siblings.slice(0, insertIndex).concat(moved, siblings.slice(insertIndex)));
    const result = flatten(children);
    return result.every((row, index) => row === rows[index]) ? rows : result;
  }

  function removeRows(rows, selectedIds) {
    const { subtreeIds } = selectionScope(rows, selectedIds);
    return subtreeIds.size ? rows.filter((row) => !subtreeIds.has(row.id)) : rows;
  }

  globalThis.OutlineTree = {
    indexTree,
    visibleRows,
    subtreeRows,
    rootSelection,
    insertRow,
    indentRows,
    outdentRows,
    moveRows,
    removeRows,
  };
})();
