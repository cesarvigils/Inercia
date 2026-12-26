/*
 * En el teléfono las tablas se ven como fichas (css/admin-phone.css): cada
 * celda necesita el título de su columna. Se copia del encabezado cada vez
 * que una vista vuelve a dibujar su tabla.
 */
function label(table) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    for (const row of table.tBodies[0]?.rows || []) {
        [...row.cells].forEach((cell, i) => {
            if (cell.colSpan === 1) cell.dataset.label = heads[i] || '';
        });
    }
}

export function setupPhoneTables() {
    document.querySelectorAll('.table table').forEach((table) => {
        label(table);
        if (table.tBodies[0]) new MutationObserver(() => label(table)).observe(table.tBodies[0], { childList: true });
    });
}
