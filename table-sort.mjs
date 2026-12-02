const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });
const missing = value => value == null || value === '' || Number.isNaN(value);

function compareValues(a, b) {
  return typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(a, b);
}

export function sortTableRows(rows, read, direction, compare = compareValues) {
  const order = direction === 'descending' ? -1 : 1;
  return rows.map(row => ({ row, value: read(row) })).sort((a, b) => {
    if (missing(a.value) || missing(b.value)) return Number(missing(a.value)) - Number(missing(b.value));
    return order * compare(a.value, b.value);
  }).map(item => item.row);
}

export function nextSort(previous, column) {
  return { column, direction: previous?.column === column && previous.direction === 'ascending'
    ? 'descending' : 'ascending' };
}

export function sortHeader(title, column, sort) {
  const direction = sort?.column === column ? sort.direction : null;
  const indicator = direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕';
  return `<th scope="col" class="sortable-heading"${direction ? ` aria-sort="${direction}"` : ''}>
    <button type="button" data-sort-column="${column}">${title}<span aria-hidden="true">${indicator}</span></button></th>`;
}

// Sorting the existing rows keeps editable controls and their unsaved values intact.
export function bindTableSort(table, readers) {
  let sort;
  table.addEventListener('click', event => {
    const button = event.target.closest('thead [data-sort-column]');
    if (!button) return;
    const column = Number(button.dataset.sortColumn);
    sort = nextSort(sort, column);
    for (const header of table.querySelectorAll('thead th.sortable-heading')) {
      const selected = header.contains(button);
      if (selected) header.setAttribute('aria-sort', sort.direction);
      else header.removeAttribute('aria-sort');
      header.querySelector('span').textContent = !selected ? '↕' : sort.direction === 'ascending' ? '↑' : '↓';
    }
    for (const body of table.tBodies) {
      body.append(...sortTableRows([...body.rows], row => readers[column](row.cells[column]), sort.direction));
    }
  });
}
